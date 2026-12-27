# Mirro

Mirro is a real-time collaborative whiteboard with an AI facilitator. The app is an npm workspace: React, TypeScript, and Vite in `frontend/`; Node.js, Express, Socket.IO, TypeScript, and Mongoose in `backend/`.

## Requirements

- Node.js 20.19 or newer and npm 10 or newer
- MongoDB (required)
- Redis (optional for a single backend instance; required for multi-instance collaboration)

## Local setup

1. Install packages at the workspace root:

   ```sh
   npm install
   ```

2. Copy `frontend/.env.example` to `frontend/.env` and `backend/.env.example` to `backend/.env`. Configure `MONGODB_URI` in the backend file. Set `AUTH_JWT_SECRET` to a random value of at least 32 characters (for example, generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`).

3. Start MongoDB, then run:

   ```sh
   npm run dev
   ```

   Frontend: http://localhost:5173. API and Socket.IO: http://localhost:4000.

Never put MongoDB, Redis, SMTP, AI, or JWT secrets in frontend environment variables. Only `VITE_API_URL` and `VITE_SOCKET_URL` are used by the browser.
`EVAL_API_ENABLED` defaults to `false`; the backend example enables it for the evaluation/demo workflow. Set it to `false` in deployments that should not mint evaluation sessions or accept evaluation tokens.

## Environment variables

Backend variables are documented in `backend/.env.example`:

| Variable | Purpose |
| --- | --- |
| `PORT` | Express and Socket.IO port (default `4000`) |
| `FRONTEND_URL` | Allowed browser origin; configure the deployed frontend origin |
| `MONGODB_URI` | MongoDB connection string for application data |
| `MONGODB_TEST_URI` | Disposable test database URI; the database name must contain `test` |
| `EVAL_API_ENABLED` | Explicitly enables evaluation session creation and evaluation-token access; defaults to `false` |
| `REDIS_URL` | Optional Redis URL; set the same shared Redis for every backend instance |
| `AUTH_JWT_SECRET` | Account-session signing secret, at least 32 characters |
| `AUTH_COOKIE_NAME` | HttpOnly account-session cookie name |
| `TRUST_PROXY_HOPS` | Number of trusted reverse-proxy hops used for client IP/rate limiting (default `0`) |
| `APP_URL` | Public frontend URL used to construct password-reset links |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | SMTP settings for password-reset delivery |
| `AI_PROVIDER` | Provider adapter (`openai-compatible` is currently implemented) |
| `AI_API_KEY`, `AI_API_URL`, `AI_MODEL` | Backend-only AI provider credentials and endpoint/model |
| `AI_TIMEOUT_MS` | Provider request timeout, 1,000–180,000 ms (default `45000`) |
| `AI_WORKER_ENABLED` | Runs the MongoDB-backed AI worker in this backend process (default `true`; disable when deploying a separate worker) |

The frontend example file has only the public API and Socket.IO URLs.

## Architecture

Each board is represented by one Yjs `Y.Doc`. Its `objects` root is a `Y.Map` keyed by stable object IDs and `objectOrder` is a `Y.Array`; text and drawing points use Yjs shared types. Frontend edits are persisted locally with IndexedDB. Socket.IO exchanges Yjs state-vector deltas and incremental updates, so concurrent or offline changes merge instead of replacing a whole board. Presence (cursor, selection, identity, and color) is ephemeral and is not included in persisted document updates.

The canvas culls objects outside the current viewport for rendering; it does not remove them from Yjs or the object list. Use Pan mode and drag empty canvas space to reach off-screen objects, the mouse wheel or zoom buttons to zoom (25%–300%), and Reset to return to the origin. Object coordinates and shared edits remain in board space while the viewport changes locally.

The backend persists accepted Yjs updates before broadcasting them. MongoDB assigns board-scoped sequence numbers and stores update hashes to make repeated update persistence idempotent. A snapshot is created after each 100 updates; updates at or below its sequence watermark are compacted. Recovery applies the latest snapshot followed by later updates. Concurrent writes for one board are serialized in-process; when Redis is configured, a Redis lease coordinates the board operation across processes.

Version history records MongoDB-backed snapshots and editor metadata. Restoring a version creates new Yjs operations and broadcasts them, rather than replacing connected clients' documents. Owner, editor, commenter, and viewer roles are enforced by the board APIs and Socket.IO update handlers.

Account authentication uses bcrypt password hashes, JWTs in HttpOnly/SameSite cookies, and backend-only signing secrets. Password reset links are sent through SMTP. Evaluation tokens are a separate compatibility flow; only their hashes are stored.

## AI Facilitator

The AI provider adapter (`backend/src/services/ai/aiProvider.ts`) supports the OpenAI-compatible Chat Completions API configured through backend environment variables. Provider keys never go to the browser. The server asks for JSON-only results, validates them against operation-specific schemas, and does not execute generated code. Selected notes, prompts, or board summaries are sent to the configured provider; check that provider's data-handling terms before enabling AI for sensitive boards.

AI jobs are persisted in MongoDB. `POST /api/ai/boards/:boardId/jobs` accepts `{ "operation": "cluster|diagram|summary|facilitator|critique", "input": {} }` and returns `202` with a job ID. Poll `GET /api/ai/boards/:boardId/jobs/:jobId` for pending/processing/completed/failed/cancelled status and progress; cancel with `POST /api/ai/boards/:boardId/jobs/:jobId/cancel`. MongoDB-backed workers atomically claim jobs, retry provider/validation failures up to three attempts, and recover expired worker leases. Each API instance runs a non-blocking worker loop; multiple instances safely compete for jobs in MongoDB.

AI results are proposals; generating or summarizing never mutates the board. Editors accept a cluster or diagram in one local Yjs transaction, which follows the existing socket/persistence path and is undoable/redoable for the accepting editor. Clustering snapshots the selected notes and skips any note changed or deleted before acceptance, preserving its concurrent edits and original text. Large board summaries are processed as bounded batches. Generated diagram nodes, labels, and connectors are ordinary editable board objects. Summary action items are added as ordinary sticky notes when accepted. Board permissions are checked both when creating jobs and when accepting changes is synchronized.

The former blocking `POST /api/ai/facilitator` endpoint has been replaced by the authenticated `facilitator` job operation.

The `critique` job snapshots current board object IDs, labels, text, geometry, and connector references. The backend validates every suggested object reference and limits critique categories/output. Only owners and editors may request it. Suggestions do not change the board on generation; selecting “Add as comment” creates a normal persisted, object-attached comment through the existing comments API and selects the referenced objects. This feature has schema/integration-test coverage, but still requires a configured provider to validate model quality and live provider behavior.

## Export, templates, and voice notes

The board toolbar exports a generated SVG of persisted board objects (not a screenshot of the UI), including text, sticky notes, shapes, drawings, and connector labels. PNG uses a high-resolution canvas renderer with a maximum 8,192-pixel side; choose a white or transparent background. PDF supports portrait/landscape and fit-to-page or tiled A4 pages. Export does not write to Yjs. Very large boards are capped during raster output to keep browser memory bounded.

Seven built-in templates (Sprint Retrospective, Brainstorming, User Journey Mapping, System Design, SWOT Analysis, Product Roadmap, and Mind Mapping) are bundled and remain available without an account. They create normal editable objects via one undoable Yjs transaction. “Create board” uses the signed-in account whiteboard flow and adds the template through an authenticated, validated CRDT object API. Signed-in users can save the current board (excluding legacy comment pins) as a MongoDB-backed personal template. Custom templates are private to the account that saved them; the API is `GET/POST /api/templates`. Boards are limited to 2,000 objects, and a single saved template to 300 objects.

Voice notes use browser-provided SpeechRecognition/Web Speech when available. The feature requests microphone access only after the user starts recording. The transcript remains editable and no note is created until the user explicitly confirms; confirmed lines become ordinary sticky-note objects in one Yjs transaction. Recognition support and language quality depend on the browser and its speech service; Mirro does not send audio to its own backend.

## Comments, mentions, and notifications

Threaded comments are stored independently from legacy canvas comment objects, preserving the existing board/evaluation object API. Comments may be attached to a board object, can have replies, and are soft-deleted so the rest of a thread remains readable. Editors/owners can moderate comments; commenters can create and reply and can edit/delete only their own comments; viewers can read but cannot write. The API validates attached object IDs and only accepts mentions of current board members.

The comments drawer loads persisted threads and board members, supports replies, edits, deletion, object attachment, and `@` autocomplete. Mentions are rendered as text (not HTML). Notifications for mentions and replies are stored in MongoDB, scoped to the current board, and sent to the recipient's authenticated Socket.IO account room. Read state and unread count are persisted; board deletion cleans up its comments and notifications.

Comment APIs are `GET/POST /api/boards/:boardId/comments` (GET also returns eligible mention members), and `PATCH/DELETE /api/boards/:boardId/comments/:commentId`. Notifications use `GET /api/boards/:boardId/notifications`, `POST /api/boards/:boardId/notifications/:notificationId/read`, and `POST /api/boards/:boardId/notifications/read-all`. `comment:created`, `comment:updated`, `notification:new`, and `notification:read` are broadcast through Socket.IO.

## API highlights

- `POST /api/auth/register`, `/login`, `/logout`
- `GET /api/auth/me`
- `POST /api/auth/password/forgot`, `/api/auth/password/reset`
- `POST /api/eval/session` returns `{ "board_id", "owner_token", "editor_token", "commenter_token", "viewer_token" }`
- `GET /api/boards/:boardId/objects` returns `{ "objects": [...] }`
- `POST /api/boards/:boardId/objects` accepts a board object and returns `{ "id": "..." }`
- `PATCH` and `DELETE /api/boards/:boardId/objects/:objectId`
- `GET/POST /api/boards/:boardId/versions` and `POST /api/boards/:boardId/versions/:versionId/restore`
- `POST /api/ai/boards/:boardId/jobs`, `GET /api/ai/boards/:boardId/jobs/:jobId`, and `POST /api/ai/boards/:boardId/jobs/:jobId/cancel`
- `GET/POST /api/boards/:boardId/comments` and `PATCH/DELETE /api/boards/:boardId/comments/:commentId`
- `GET /api/boards/:boardId/notifications`
- `POST /api/boards/:boardId/notifications/:notificationId/read` and `POST /api/boards/:boardId/notifications/read-all`
- Account-owned whiteboards are available through `/api/whiteboards`.

The evaluation object endpoints and account whiteboard APIs operate on the same Yjs document. API errors use `{ "error": { "code": "...", "message": "..." } }`.

## Commands and tests

Run commands from the repository root unless a workspace is specified:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start frontend and backend |
| `npm run build` | Build both apps |
| `npm run typecheck` | Type-check both apps |
| `npm test` | Run frontend AI-plan tests, backend AI/CRDT unit tests, and opt-in integrations |
| `npm run test:integration --workspace backend` | Run MongoDB/Express/Socket.IO integration tests |
| `npm run test:ai:live --workspace backend` | Exercise clustering, diagramming, critique, and batched summaries against the configured live AI provider |
| `npm run bench --workspace backend` | Benchmark 2,000-object CRDT creation, reads, and snapshot application |

For MongoDB integration coverage, point `MONGODB_TEST_URI` at a disposable database whose name contains `test`. The integration suite exercises evaluation endpoints, real Socket.IO clients, offline/reconnect merges, snapshot/compaction, restart recovery, account/role behavior, AI job creation/status/cancellation/retries with a fake provider, threaded comment persistence, member mentions, reply notifications, read status, role enforcement, and comment/notification Socket.IO events. The test refuses unsafe database names. To run the multi-instance test, start Redis (for example `docker run --rm -p 6379:6379 redis:7-alpine`) and set backend `REDIS_URL=redis://127.0.0.1:6379`; the integration launches two independent backend processes against one disposable MongoDB database and checks CRDT/presence fanout, concurrent writes, reconnect, and restart recovery. `test:ai:live` requires backend `AI_API_KEY` and performs provider requests; without a key, those tests are explicitly skipped. Unit/fake-provider tests do not verify a live external model response.

Frontend export tests cover SVG escaping, geometry/background output, and the built-in template catalog. Backend AI schema tests cover critique categories and object-reference validation. Mongo-backed template creation and the protected account-board template loader are implemented but require `MONGODB_TEST_URI` and an authenticated integration setup for end-to-end verification. Native browser microphone permissions, real speech recognition, visual PNG/PDF output, and live AI critique quality require manual browser/provider testing.

## Production deployment

The root `compose.yaml` builds a production frontend (Nginx), API/Socket.IO backend, separate AI worker, MongoDB, and password-protected Redis. Copy the root `.env.example` to `.env`, replace all secret placeholders with independently generated values, set `PUBLIC_APP_URL` to the public HTTPS origin, and fill in the production SMTP settings. Generate URL-safe secrets with:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Use separate output for `AUTH_JWT_SECRET`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, and `REDIS_PASSWORD`. Do not commit `.env`; `.gitignore` excludes it. The frontend build receives only the public `VITE_API_URL` and `VITE_SOCKET_URL`; the Compose defaults leave both empty so API and Socket.IO use the same-origin Nginx proxy. Never put backend credentials in `VITE_*` variables.

Validate Compose configuration, build, and start:

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps
```

Expose the frontend container on `WEB_PORT` (default `8080`) behind a TLS-terminating ingress or reverse proxy. Route the public HTTPS origin to that frontend; it proxies `/api/` and `/socket.io/` to the backend and forwards WebSocket upgrade headers with long-lived timeouts. Configure `PUBLIC_APP_URL` to that exact origin. `TRUST_PROXY_HOPS=1` trusts the direct Nginx hop; when another ingress sits in front, configure Nginx `set_real_ip_from` for only that ingress's address ranges and `real_ip_header` before forwarding, rather than broadly trusting client-supplied forwarding headers. Do not expose backend, MongoDB, or Redis ports publicly. The health endpoint is `/api/health/`; it returns 503 when MongoDB or configured Redis is unavailable.

The included MongoDB is a single-node, authenticated container with a persistent volume, not a highly available production database. Its root account is used only during initialization; the backend connects with a separate `readWrite` user scoped to the Mirro database. For production resilience, use a managed MongoDB replica set and managed Redis with TLS/authentication, backups, network allowlists, and restricted database credentials; keep their URLs in the deployment secret manager. Redis is required by production startup and is shared by backend replicas for Socket.IO fanout, CRDT update delivery, collaboration locks, cursor allocation, and distributed rate limiting. The Nginx upstream uses IP affinity for Socket.IO polling; verify your ingress preserves client IPs or configure sticky sessions at the ingress when scaling backend replicas.

The API container starts with `AI_WORKER_ENABLED=false`; the separate `ai-worker` service uses the same built image and MongoDB queue with `AI_WORKER_ENABLED=true`. Scale API replicas independently; scale workers only according to provider quotas. AI remains unavailable until backend-only `AI_API_KEY` is configured. A missing key marks jobs failed with an explicit configuration error rather than retrying. Provider calls use `AI_TIMEOUT_MS`, job retries use bounded backoff, output schemas are validated, and provider error bodies are not copied into logs. The worker claims jobs atomically from MongoDB, so multiple workers may run concurrently.

Production startup requires `MONGODB_URI`, a 32-character-or-longer `AUTH_JWT_SECRET`, HTTPS `FRONTEND_URL` and `APP_URL`, a valid `REDIS_URL`, and complete `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. If an AI key is set, its endpoint must use HTTPS. Evaluation token routes remain disabled unless `EVAL_API_ENABLED=true` is explicitly set. The production cookie is HttpOnly, Secure, and SameSite=Strict; CORS permits only `FRONTEND_URL`. API rate limits for authentication, password reset, and AI job creation use Redis in production. Logs redact configured connection strings, signing/provider/mail secrets, and bearer tokens.

### Local Compose verification — 2026-12-26

| Check | Result |
|---|---|
| Docker Engine | **Blocked** — `docker info` could not open `//./pipe/dockerDesktopLinuxEngine`; the Docker Desktop Linux Engine was not running/available. |
| Compose parsing | **Passed with example configuration** — `docker compose --env-file .env.example config --quiet` succeeded with non-secret placeholder SMTP process values. This validates interpolation and Compose structure, not deployment credentials. |
| Required runtime environment | **Not configured** — no root, backend, or frontend `.env` file was present, and required deployment variables were unset in the process environment. The example contains placeholders and blank SMTP settings. |
| MongoDB/Redis credentials | **Defined separately in configuration** — Mongo root, Mongo application, and Redis credentials use separate variables; actual secrets were not supplied, so credential validity was not verified. |
| Dockerfiles | **Inspected** — both Dockerfiles and the Nginx API/WebSocket proxy configuration are present. |
| Image build | **Not completed** — `docker compose build` was attempted and failed at the same missing Docker Engine pipe. |
| Services, health, browser/API, auth, board creation, Socket.IO, restart persistence, Redis fanout, and runtime log review | **Not run** — no containers could be built or started. No local deployment success is claimed. |

To unblock the local deployment, start Docker Desktop and wait until its **Linux Engine** is running (on Windows, ensure Docker Desktop is using Linux containers/its WSL 2 engine). Verify that `docker info` returns server details. Then copy `.env.example` to `.env`, replace all secret placeholders with separate generated values, set `PUBLIC_APP_URL` and working SMTP credentials, and run the Compose validation/build/start commands above. After startup, check `docker compose ps`, `http://localhost:8080/api/health/`, frontend access, and the authentication/whiteboard/Socket.IO/restart tests. Run Redis cross-instance verification only after the Redis service is healthy and two API replicas can be started. The live AI checks additionally require a backend `AI_API_KEY`.

### Native local run verification — 2026-12-26

The application was also started without Docker using the installed Node/npm toolchain and the local MongoDB service:

| Check | Result |
|---|---|
| Vite frontend | **Passed** — HTTP 200 at `http://localhost:5174/`. Port 5173 was already occupied, so that listener was left untouched. |
| Express readiness | **Passed** — `/api/health/` returned `status=ok`, `database=connected`; Redis reported `not_configured`. |
| Browser board UI | **Passed** — the page rendered a live owner board with the toolbar and canvas; no failed network requests remained after enabling local evaluation sessions. |
| Authentication and whiteboard | **Passed** — local registration/login, `/api/auth/me`, and whiteboard creation succeeded. |
| Socket.IO and CRDT | **Passed** — authenticated WebSocket connection and board join succeeded; a REST-added object arrived over Socket.IO and was readable through the board API. |
| MongoDB restart recovery | **Passed** — after restarting the backend against the same `mirro_local` database, login and board-object reads succeeded. The disposable smoke-test board and account were removed afterward. |
| Redis, live AI, SMTP | **Unavailable/unverified** — no local Redis executable/service, AI key, or SMTP credentials were configured. |
| Docker Compose deployment | **Still blocked** — the Docker Engine pipe is unavailable; no containers or Docker images were started/built. |

The native development processes are currently running at `http://localhost:5174/` and `http://localhost:4000/`. `EVAL_API_ENABLED=true` is set only for this local run so the root board UI can create its evaluation session; do not treat that as a production recommendation. Stop those processes when finished; this native run uses a temporary in-process JWT signing secret and is not a production deployment.

## Architecture notes

See [ARCHITECTURE.md](./ARCHITECTURE.md) for deployment boundaries, request/data flows, service readiness, and collaboration/AI worker responsibilities.

## Demo flow

For a quick local walkthrough, start the app with `npm run dev`, register an account, create a board, and open the same board in a second browser context. Add and move sticky notes to see collaborative updates, then try comments, templates, exports, and the voice-note confirmation dialog. AI operations require a configured backend provider key; the demo should not be presented as a live-AI result when that key is absent.

## Deployment notes and limitations

- Configure production `MONGODB_URI`, a strong `AUTH_JWT_SECRET`, `APP_URL`, and `FRONTEND_URL`; use TLS and secure secret storage. Password reset in production requires working SMTP credentials.
- Backend startup fails if `MONGODB_URI` is missing. In production, `AUTH_JWT_SECRET` must be at least 32 characters, `FRONTEND_URL` and `APP_URL` must be HTTPS origins, `REDIS_URL` must be valid, and complete SMTP settings are required. The health endpoint returns HTTP 503 when MongoDB or configured Redis is disconnected.
- Set backend-only `AI_API_KEY`, `AI_PROVIDER`, `AI_API_URL`, and `AI_MODEL` to enable real AI results. Without a key, AI jobs fail with an explicit configuration message and are not retried. The actual provider/model must be configured and tested in the deployment environment; local schema tests use a fake provider.
- For multiple backend instances, configure the same authenticated `REDIS_URL` on all instances. Redis carries Socket.IO room events, CRDT update fanout, board-operation locks, distributed request limits, and cross-instance cursor-color reservations.
- MongoDB and Redis availability and backup/restore procedures remain operator responsibilities. The optional Redis lock has a lease; prolonged Redis outages or lease expiry while a long operation is in progress need production monitoring.
- The benchmark measures CRDT document operations in Node, not browser canvas frame rate or end-to-end network latency.
- AI jobs are stored for up to seven days. The worker can run inside the API process for development or as a separate `node backend/dist/worker.js` deployment; monitor queue age, MongoDB availability, and provider limits in production.
- Summary requests include up to 2,000 board objects and cap each object's text to 300 characters to bound provider context. Very long sticky-note text is therefore summarized from its leading excerpt.
- Automated integration tests require real MongoDB and Redis services. A passing local unit suite or benchmark is not evidence that those external-service scenarios have passed.

## Project layout

```text
frontend/src/  components, pages, hooks, state, services, and client types
backend/src/   routes, controllers, middleware, models, CRDT/auth/socket services
```
