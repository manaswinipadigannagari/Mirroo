import assert from "node:assert/strict";
import express from "express";
import test from "node:test";
import { createRateLimiter } from "./rateLimit.js";

test("rate limit rejects requests beyond the window budget", async () => {
  const app = express();
  app.post("/limited", createRateLimiter({
    id: `test-${Date.now()}`,
    limit: 1,
    windowMs: 60_000,
  }), (_request, response) => {
    response.json({ ok: true });
  });

  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The test server has no TCP address.");
    const url = `http://127.0.0.1:${address.port}/limited`;
    const first = await fetch(url, { method: "POST" });
    const second = await fetch(url, { method: "POST" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("ratelimit-limit"), "1");
    assert.equal(second.headers.get("retry-after"), "60");
    assert.deepEqual(await second.json(), {
      error: { code: "RATE_LIMITED", message: "Too many requests. Try again later." },
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
