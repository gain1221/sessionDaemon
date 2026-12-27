// web/server/routes/standby-wake-api.mjs
//
// The wake callbacks (只认唤醒令牌, resolved detail 6) — mounted by RegisterStandbyApiRoutes (routes/standby-api.mjs):
//
//   POST /api/standby/:agent/_wake/:wake_id/tools   the MCP list
//   POST /api/standby/:agent/_wake/:wake_id/tool    one call, answered in the shim's grammar
//
// The coordinator's tool shim (M2's standby-mcp) calls back DURING its wake with this wake's token — staged
// actions and read-tool returns, both recorded under the wake's own name (wakes/<id>/). The owner credentials
// buy nothing here and the wake token buys nothing anywhere else. An unknown wake id and a wrong token are the
// same 401 — no existence leak.

import { appendFileSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { IsValidWakeId } from "../services/standby-paths.mjs";
import { WAKE_TOKEN_HEADER } from "../services/standby-auth.mjs";
import { NextDispatchNumber } from "../services/standby-tools.mjs";
import { AgentOr404_, NowIso, ReadJsonBody, Send200, Send400, Send401, Send500 } from "./standby-http.mjs";

// The dispatch pre-issue's staged count (m2-t1): how many dispatches this wake has already staged —
// read off the wake's staged file, best-effort. A file that does not read counts zero: the commit's
// UsableDispatchNumber re-verifies the number it consumes is exactly the next seq, so a miscount can
// only produce a number that drops, never one that collides.
function StagedDispatchCount_(rt, wake_id) {
  try {
    const file = join(rt.paths.wake(wake_id), "staged-actions.jsonl");
    let n = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line);
        for (const a of Array.isArray(row.actions) ? row.actions : []) {
          if (a?.tool === "dispatch" && typeof a.dispatch_number === "string") n += 1;
        }
      } catch { /* a damaged line is not counted; the commit's re-verify is the gate */ }
    }
    return n;
  } catch {
    return 0;
  }
}

export function RegisterStandbyWakeRoutes(router, ctx) {
  const sb = ctx.standby;

  // The wake's own guard: rt + a minted token, or the 401. Every _wake route starts here — so the hardening
  // below holds for the stage route and the tool surface alike:
  //   * the wake token is the only credential here; without its header there is nothing to verify;
  //   * the id's SHAPE is agent-agnostic and checked BEFORE the lookup — a malformed id answers 400 for a
  //     known and an unknown agent alike (lookup-first made the pair an agent oracle: 400 known vs 401
  //     unknown, round-2 review);
  //   * an unknown agent answers the same 401 a wrong token does (review M5: no 404 oracle here either).
  const WakeOr401_ = (req, res) => {
    if (typeof req.headers?.[WAKE_TOKEN_HEADER] !== "string" || req.headers[WAKE_TOKEN_HEADER] === "") {
      Send401(res, "invalid wake token");
      return null;
    }
    if (!IsValidWakeId(req.params.wake_id)) {
      Send400(res, "invalid wake id");
      return null;
    }
    const rt = AgentOr404_(sb, req.params.agent, res, req, { credential: "wake" });
    if (rt == null) return null;
    if (!rt.wake_tokens.Check(req.params.wake_id, req.headers?.[WAKE_TOKEN_HEADER])) {
      Send401(res, "invalid wake token");
      return null;
    }
    return rt;
  };

  // The staged file's wake-scoped writers: one JSONL line per POST, the wake's own directory. `line`
  // is the parsed payload the route already validated. The staged tool reads/writes are the wake's own
  // material: owner-only (0700 dir, 0600 file), on an existing dir too.
  const AppendStaged_ = (rt, wake_id, line) => {
    const wake_dir = rt.paths.wake(wake_id);
    mkdirSync(wake_dir, { recursive: true, mode: 0o700 });
    try { chmodSync(wake_dir, 0o700); } catch { /* best effort on platforms without modes */ }
    appendFileSync(join(wake_dir, "staged-actions.jsonl"), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  };

  // The tool surface the shim forwards to (m2-t1). `tools` = the MCP list; `tool` = one call, answered
  // in the shim's grammar: {say} for a staged action, {view} for a read, {refusal} for a refusal —
  // and BOTH the action and the read ledger entry land in the wake's staged file in the SAME append
  // that answers the call, so a crash between the two cannot lose one half (read tool views are pure;
  // their account lines are what taint rules consume, §4.7 干净唤醒).
  router.post("/api/standby/:agent/_wake/:wake_id/tools", (req, res) => {
    const rt = WakeOr401_(req, res);
    if (rt == null) return;
    ReadJsonBody(req, res, () => {
      try {
        Send200(res, { ok: true, tools: rt.tools.List() });
      } catch (e) {
        Send500(res, String(e?.message ?? e));
      }
    });
  });

  router.post("/api/standby/:agent/_wake/:wake_id/tool", (req, res) => {
    const rt = WakeOr401_(req, res);
    if (rt == null) return;
    ReadJsonBody(req, res, (payload) => {
      if (typeof payload.name !== "string" || payload.name.length === 0) return Send400(res, "tool name required");
      try {
        // The dispatch pre-issue counts what this wake already staged (§4.7 只认服务端签发的编号):
        // the projection's seq plus the staged dispatches — numbers never repeat inside a wake.
        const staged_dispatches = StagedDispatchCount_(rt, req.params.wake_id);
        const out = rt.tools.Call({
          name: payload.name,
          arguments: payload.arguments,
          pre_issue: payload.name === "dispatch" ? () => NextDispatchNumber({ projection: rt.projection, config: rt.config, staged_dispatches }) : null,
        });
        if (out.ok !== true) return Send200(res, { refusal: out.refusal });
        if (out.staged != null) {
          AppendStaged_(rt, req.params.wake_id, { at: NowIso(), ...(out.staged.actions != null ? { actions: out.staged.actions } : {}), ...(out.staged.reads != null ? { reads: out.staged.reads } : {}) });
        }
        Send200(res, {
          ok: true,
          ...(out.say != null ? { say: out.say } : {}),
          ...(out.view != null ? { view: out.view } : {}),
        });
      } catch (e) {
        Send500(res, String(e?.message ?? e));
      }
    });
  });
}
