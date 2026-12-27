// web/server/routes/import.mjs
//
// External-session import API (spec 2026-11-11 §4.4).
//
//   GET  /api/import/sessions?source=claude-code|codex
//   POST /api/import/sessions  {source, id}
//
// Unified-response convention (2026-10-30 error-code spec): /api failures use
// {ok:false, code, error} so the client dispatcher can branch machine-readably.
// Client-supplied PATHS are never accepted — the service re-derives the file
// from a fresh scan; this route also strips the internal source_path field.

import { ReadJsonBodyDrain } from "../utils/json-body.mjs";

const BODY_MAX_BYTES = 64 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = new Set(["claude-code", "codex"]);
const STATUS_BY_CODE = {
  IMPORT_NOT_FOUND: 404,
  IMPORT_EXISTS: 409,
  IMPORT_DELETED: 409,
  IMPORT_IN_PROGRESS: 409,
  IMPORT_TOO_LARGE: 413,
  IMPORT_UNSUPPORTED_RENDER: 422,
  IMPORT_EMPTY: 422,
};

function SendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function PublicRow_(row) {
  const { source_path, ...rest } = row;
  return rest;
}

/**
 * Register the import family on the shared Router.
 * @param {Router} router
 * @param {object} ctx
 * @param {import("../services/session-import.mjs").SessionImportService} import_service
 */
export function RegisterImportRoutes(router, ctx, import_service) {
  router.get("/api/import/sessions", (req, res) => HandleImportList(ctx, req, res, import_service));
  router.post("/api/import/sessions", (req, res) => HandleImportOne(ctx, req, res, import_service));
}

export async function HandleImportList(ctx, req, res, import_service) {
  const query = req.query || Object.fromEntries(new URL(req.url, "http://localhost").searchParams);
  const source = query.source;
  if (!SOURCES.has(source)) {
    SendJson(res, 400, { error: "source must be claude-code or codex" });
    return;
  }
  try {
    const result = await import_service.Scan(source);
    SendJson(res, 200, {
      source: result.source,
      truncated: result.truncated === true,
      sessions: (result.sessions || []).map(PublicRow_),
    });
  } catch (err) {
    SendJson(res, 500, { error: `scan failed: ${err?.message || err}` });
  }
}

export function HandleImportOne(ctx, req, res, import_service) {
  // Shared hardened body reader: handles client aborts (req 'error'), the byte
  // cap (413) and invalid JSON (400) — same helper as the delete/feedback/
  // skills/plugin routes (utils/json-body.mjs).
  ReadJsonBodyDrain(req, res, BODY_MAX_BYTES, (body) => {
    ImportParsedBody_(ctx, res, import_service, body).catch((err) => {
      if (!res.writableEnded) {
        SendJson(res, 500, { ok: false, code: "IMPORT_FAILED", error: err?.message || String(err) });
      }
    });
  });
}

async function ImportParsedBody_(ctx, res, import_service, body) {
  if (!body || !SOURCES.has(body.source)) {
    SendJson(res, 400, { ok: false, code: "IMPORT_BAD_REQUEST", error: "source must be claude-code or codex" });
    return;
  }
  if (typeof body.id !== "string" || !UUID_RE.test(body.id)) {
    SendJson(res, 400, { ok: false, code: "IMPORT_BAD_REQUEST", error: "id must be a UUID" });
    return;
  }
  const result = await import_service.Import(body.source, body.id);
  if (result.ok) {
    SendJson(res, 200, { ok: true, session_id: result.session_id, draft: result.draft ?? "" });
    return;
  }
  const status = STATUS_BY_CODE[result.code] || 500;
  SendJson(res, status, { ok: false, code: result.code, error: result.code });
}