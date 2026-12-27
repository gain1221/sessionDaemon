// web/server/routes/mock.mjs
//
// Node-side mock-page endpoint (spec docs/superpowers/specs/
// 2026-11-02-webai-mock-page-endpoint-design.md §5.1/§5.4/§5.6):
//
//   GET /mock/:token  →  read ~/.sessionDae/mock-pages/<token>.html
//                         and serve it as text/html.
//
// The agent-side MockPageTool writes those files. This route is strictly
// read-only: it never mkdirs and never cleans (LRU eviction belongs to the
// writer, spec §5.4 Y3). The only cleanup here is the once-per-startup GC of
// files whose mtime is older than 24h.

import { readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import os from "node:os";
import { join, resolve, sep } from "node:path";

const MOCK_TOKEN_RE = /^[A-Za-z0-9_-]{1,64}$/; // §5.1: reject `/`, `..`, any path chars
const MOCK_MAX_AGE_MS = 24 * 60 * 60 * 1000; // §5.4: mtime > 24h swept

export function MockPagesDir_() {
  // Must match the agent-side MockPageTool.MockPagesDir() byte-for-byte
  // (spec Y2): SESSIONDAE_WEB_HOME_DIR || $HOME/.sessionDae
  return join(process.env.SESSIONDAE_WEB_HOME_DIR || join(os.homedir(), ".sessionDae"), "mock-pages");
}

export function SweepStaleMockPages(mock_dir = MockPagesDir_(), max_age_ms = MOCK_MAX_AGE_MS) {
  // Startup scan only (§5.4). Missing dir / per-entry errors degrade to 0.
  let removed = 0;
  try {
    const now = Date.now();
    for (const name of readdirSync(mock_dir)) {
      try {
        const p = join(mock_dir, name);
        if (statSync(p).mtimeMs + max_age_ms < now) { unlinkSync(p); removed++; }
      } catch { /* per-entry best effort */ }
    }
  } catch { /* directory missing etc. */ }
  return removed;
}

export function RegisterMockRoutes(router, ctx) {
  router.get("/mock/:token", (req, res) => HandleMockPage_(ctx, req, res));
  try { SweepStaleMockPages(); } catch { /* startup GC must never break startup (§5.4) */ }
}

function HandleMockPage_(ctx, req, res) {
  const token = (req.params && req.params.token) || "";
  if (!MOCK_TOKEN_RE.test(token)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "invalid_token" }));
  }
  const base = resolve(MockPagesDir_());
  const file = resolve(join(base, `${token}.html`));
  if (!file.startsWith(base + sep)) { // §5.6 path-traversal guard (second layer behind the regex)
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "invalid_token" }));
  }
  // §5.4 Y3: read only, no mkdir — the agent-side writer creates the dir lazily.
  // Missing file and missing directory both degrade to 404 (ENOENT).
  try {
    const html = readFileSync(file, "utf8");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8", // §5.5
      "X-Content-Type-Options": "nosniff",        // §5.6 Y4
      "Referrer-Policy": "no-referrer",
    });
    return res.end(html);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      res.writeHead(404, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "not_found" }));
    }
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "mock_read_failed" }));
  }
}