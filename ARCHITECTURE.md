# Mirro architecture

## Production topology

```text
Browser
  │ HTTPS (TLS terminates at the ingress)
  ▼
Nginx frontend ── /api/*, /socket.io/* ──► Express + Socket.IO API replicas
                                                  │
                         ┌────────────────────────┴────────────────────┐
                         ▼                                             ▼
                MongoDB replica set                         Authenticated Redis
              boards, Yjs updates, jobs,                     Socket.IO adapter,
              comments, users, templates                      CRDT fanout/locks,
                                                                  rate limits
                         ▲
                         │ atomic MongoDB job claims
                    AI worker replicas ── HTTPS ──► configured AI provider
```

The Compose file is a self-hosted evaluation topology: one authenticated MongoDB node with a database-scoped application user and one password-protected Redis node on a private Compose network, with persistent volumes. It is not a substitute for production MongoDB replica-set, Redis high-availability, TLS, backup, monitoring, or secret-manager configuration.

## Request and trust boundaries

- The browser receives only public API/socket URLs. MongoDB, Redis, SMTP, AI, and JWT credentials are backend-only.
- Nginx serves the SPA and reverse-proxies API and Socket.IO paths. It forwards WebSocket upgrade headers and keeps polling connections pinned to an API instance. Public TLS belongs at the ingress; `PUBLIC_APP_URL`/`FRONTEND_URL` must match the browser-facing HTTPS origin. When an ingress is in front of Nginx, trust only its network ranges with Nginx's real-IP configuration.
- Express uses exact-origin credentialed CORS, JSON body limits, security response headers, and configured trusted proxy hops. Production startup rejects missing MongoDB/Redis, weak JWT secrets, non-HTTPS public origins, incomplete SMTP, and insecure AI provider URLs.
- Authentication uses bcrypt hashes, signed HttpOnly/Secure/SameSite cookies, and backend validation. Evaluation bearer tokens are disabled unless `EVAL_API_ENABLED=true` is explicitly supplied. Board REST and Socket.IO operations re-check board identity and role before applying changes.
- Login/registration, password-reset, and AI-job creation routes use bounded request limits. Production counters are atomically shared in Redis; development uses an in-process counter.

## Collaboration and persistence

Each board has one Yjs document. Accepted updates are role-checked, persisted to MongoDB, and then broadcast to the board room. MongoDB sequence/hash records and snapshots support ordered persistence, idempotency, compaction, and restart recovery. Redis carries Socket.IO room events and CRDT update fanout between API replicas; Redis leases coordinate board writes and cursor-color allocation. Client awareness/presence is ephemeral.

## AI jobs

The API validates authorization and creates a MongoDB job without blocking the request. Worker processes atomically claim jobs, report progress, retry transient/provider-validation failures with bounded backoff, and persist schema-validated proposals. Missing provider credentials fail jobs immediately with a clear configuration message. AI proposals do not mutate a board until an authorized editor accepts them through ordinary undoable Yjs operations. Multiple worker replicas can share the same MongoDB queue.

## Operational checks

- `GET /api/health/` is a readiness check: it returns 200 only while MongoDB and configured Redis are ready.
- API and worker logs redact configured secrets and credential-bearing service URLs; container logs rotate.
- Keep secrets in a deployment secret manager or ignored `.env`, rotate credentials independently, and restrict database/cache network access.
- Monitor API/worker restarts, MongoDB and Redis readiness, oldest pending AI job age, provider failures/429s, and backup/restore drills.
