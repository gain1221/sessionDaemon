// web/server/routes/standby-memory-api.mjs
//
// The long-term memory over HTTP (§4.10 主人经 API 查看和改删) — mounted by RegisterStandbyApiRoutes
// (routes/standby-api.mjs):
//
//   GET   /api/standby/:agent/memory                          every entry with its state and text, the versions
//   POST  /api/standby/:agent/memory/:entry/change            {change: edit|expire|delete, text?} (the proxy's form)
//   PATCH /api/standby/:agent/memory/:entry                   the same, as a PATCH
//   DELETE /api/standby/:agent/memory/:entry                  delete
//   POST  /api/standby/:agent/memory/rollback                 {to_version} — any version can be gone back to
//
// The reads are the login gate's (any signed-in caller); the writes are the owner's (routes/standby-http.mjs).
// One memory act is ONE memory_entry_changed event, appended BEFORE anything else (the log is the truth). An
// edit writes the new text as a blob first — an orphaned blob from a crash is inert, exactly like every other
// text producer. The owner gate ran before the body is read, so the surface never processes an uncredentialed
// act.

import { randomBytes } from "node:crypto";

import { IsValidMemoryEntryId } from "../services/standby-paths.mjs";
import { ReadBlobAsync, WriteBlob } from "../services/standby-blobs.mjs";
import {
  ListMemorySnapshots,
  MEMORY_MAX_ENTRY_BYTES,
  MemoryViewState,
  OwnerMemoryChangeEvents,
  ReadMemorySnapshot,
  RollbackMemoryEvents,
  StandbyMemoryError,
} from "../services/standby-memory.mjs";
import {
  Commit_,
  NowIso,
  OwnerWrite_,
  ReadJsonBody,
  ReadView_,
  RequireReader_,
  AgentOr404_,
  Send200,
  Send400,
  Send404,
  Send500,
  SendJson,
} from "./standby-http.mjs";

// One memory act from the owner's hands (§4.10): validate against the projection, write the blob when
// the act is an edit, then record ONE memory_entry_changed event (standby-memory's pairing rules — an
// edit carries the new content_hash, expire/delete carry none). The fold is the truth; the response
// reports the entry's state after the fold.
function ApplyMemoryChange_(rt, by, entry_id, res, payload) {
  if (!IsValidMemoryEntryId(entry_id)) return Send400(res, "invalid memory entry id");
  const p = rt.projection.Get();
  const e = p.memory.entries[entry_id];
  if (e == null) return Send404(res);
  const change = payload?.change;
  try {
    let content_hash = null;
    if (change === "edit") {
      if (e.deleted === true) {
        return SendJson(res, 409, { error: "a deleted entry cannot be edited (a rollback restores it)" });
      }
      const text = typeof payload.text === "string" ? payload.text : "";
      if (text.trim() === "") return Send400(res, "text required for an edit");
      if (Buffer.byteLength(text, "utf8") > MEMORY_MAX_ENTRY_BYTES) {
        return SendJson(res, 413, { error: "the text is over the memory entry cap", cap: MEMORY_MAX_ENTRY_BYTES });
      }
      content_hash = WriteBlob(rt.paths, text);
    }
    const events = OwnerMemoryChangeEvents({ entry_id, by, change, content_hash });
    // The batch key must be unique per REQUEST, not per millisecond: this route holds no request lock, and
    // the log dedupes batch keys forever — two same-ms edits of one entry would share the key, the second
    // batch would be dropped, and the response would still say ok:true. (Same fix as the CLI's direct path.)
    Commit_(rt, `api:memory:${entry_id}:${change}:${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, events);
    const state = MemoryViewState(rt.projection.Get().memory.entries[entry_id], Date.parse(NowIso()));
    return Send200(res, { ok: true, entry_id, change, state, ...(content_hash != null ? { content_hash } : {}) });
  } catch (err) {
    if (err instanceof StandbyMemoryError) return Send400(res, err.message);
    throw err;
  }
}

export function RegisterStandbyMemoryRoutes(router, ctx) {
  const sb = ctx.standby;
  const OwnerWrite = (req, res, handler) => OwnerWrite_(ctx, sb, req, res, handler);

  // The long-term memory READ is the projection with the text rendered (§4.10 主人经 API 查看): every
  // entry, its provenance flags folded into one `state`, and the blob's text (blobs are the agent's own
  // files — the reader gate is the bound, the login gate is the door).
  // The rendering awaits (ReadView_, MR !810 review #30's own pattern — the same fix the views took): the
  // blob texts are read off the event loop, every entry's at once, so a cold disk (up to 200 × 64 KiB) never
  // freezes every session's PTY output and every other request of this process.
  router.get("/api/standby/:agent/memory", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    ReadView_(res, async () => {
      const p = rt.projection.Get();
      const now_ms = Date.parse(NowIso());
      const listed = Object.values(p.memory.entries);
      // A DELETED entry's text is not handed out any more (review 810 round 3): the entry stays listed, with
      // its state, for the owner to see what was removed — but its words are read no more, for any reader.
      // The rollback below never needed them here: it restores from the version snapshots on disk.
      const blobs = await Promise.all(listed.map((e) => MemoryViewState(e, now_ms) !== "deleted" && typeof e.content_hash === "string"
        ? ReadBlobAsync(rt.paths, e.content_hash, { max_bytes: MEMORY_MAX_ENTRY_BYTES })
        : null));
      const entries = listed.map((e, i) => {
        const state = MemoryViewState(e, now_ms);
        const blob = blobs[i];
        return {
          entry_id: e.entry_id,
          type: e.type,
          speaker: e.speaker,
          source: e.source,
          confirmed: e.confirmed,
          added_at: e.added_at ?? null,
          last_used: e.last_used ?? null,
          state,
          text: state === "deleted" ? "" : blob == null ? null : blob.text,
        };
      });
      // M5: the versions a rollback can go back to (the snapshots on disk), for the memory page's picker.
      Send200(res, { version: p.memory.version, versions: ListMemorySnapshots(rt.paths), entries });
    });
  });

  router.post("/api/standby/:agent/memory/:entry/change", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, (payload) => {
        ApplyMemoryChange_(rt, cred.email, req.params.entry, res, payload);
      });
    }));
  router.patch("/api/standby/:agent/memory/:entry", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, (payload) => {
        ApplyMemoryChange_(rt, cred.email, req.params.entry, res, payload);
      });
    }));
  router.delete("/api/standby/:agent/memory/:entry", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ApplyMemoryChange_(rt, cred.email, req.params.entry, res, { change: "delete" });
    }));
  router.post("/api/standby/:agent/memory/rollback", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, (payload) => {
        try {
          const p = rt.projection.Get();
          const from_version = p.memory.version; // BEFORE the commit — the fold moves the pointer, the report must not
          const to_version = payload.to_version;
          if (!Number.isInteger(to_version) || to_version < 1) return Send400(res, "to_version must be a positive integer");
          if (to_version >= from_version) return Send400(res, `to_version must be below the current version ${from_version} (a rollback goes back)`);
          const snap = ReadMemorySnapshot(rt.paths, to_version);
          if (snap == null) return Send400(res, `version ${to_version} was never cut — the versions on disk are [${ListMemorySnapshots(rt.paths).join(", ")}]`);
          const plan = RollbackMemoryEvents({
            current_entries: p.memory.entries,
            snapshot_entries: snap.entries,
            from_version,
            to_version,
            by: cred.email,
          });
          // The batch key must be unique per REQUEST, not per millisecond — the same fix ApplyMemoryChange_ took
          // (above) and for the same reason: two same-ms rollbacks to one version would share the key, the second
          // batch would be dropped by the log's forever-dedupe, and the route would still answer ok:true with the
          // first rollback's counts. The random tail makes the key the request's own.
          Commit_(rt, `api:memory:rollback:${to_version}:${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, plan.events);
          Send200(res, { ok: true, from_version, to_version, restored: plan.restored, deleted: plan.deleted });
        } catch (e) {
          Send500(res, String(e?.message ?? e));
        }
      });
    }));
}
