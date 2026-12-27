// web/server/routes/standby-config-api.mjs
//
// The standby routes that write an agent's CONFIG — mounted by RegisterStandbyApiRoutes (routes/standby-api.mjs):
//
//   PUT  /api/standby/:agent/config                        the whole config (identity is CLI-only)
//   POST /api/standby/:agent/model                         the assistant page's model switch (a partial edit)
//   GET  /api/standby/:agent/schedules                     the owner's scheduled tasks, with their next times
//   POST /api/standby/:agent/schedules                     add one; PATCH /:id change it; DELETE /:id remove it
//   POST /api/standby/:agent/schedules/:id/change|delete   the same two through a GET/POST-only proxy
//
// Every write here is the owner's (the credential admission of routes/standby-http.mjs) and goes through ONE
// write path (WriteAgentConfig_): the validated config is recorded as a blob + config_changed event, agent.json
// follows atomically, and the runtime switches to it. Order: the event is appended FIRST (the log is the truth),
// then agent.json is replaced atomically; a crash in between leaves the log one step ahead of the file, never an
// unrecorded file change. The M1 loader does not replay (it reads agent.json only), so the repair is a retry: the
// same config hits `unchanged` and rewrites the file when it fell behind.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { DEFAULT_SCHEDULE_MAX_PER_DAY, DEFAULT_SCHEDULE_TIMEZONE, ValidateAgentConfig } from "../services/standby-paths.mjs";
import { WriteBlob, WriteFileAtomic_ } from "../services/standby-blobs.mjs";
import { LocalDay, NextSlot, ParseCron } from "../services/standby-cron.mjs";
import {
  AgentJsonText_,
  BotIdentityChanged_,
  OwnerExternalId_,
  RuntimeBoundChanged_,
  ScheduleFields_,
  ScheduleStateEvents_,
} from "../services/standby-views.mjs";
import {
  AgentOr404_,
  Commit_,
  HasBody,
  NowIso,
  OwnerWrite_,
  ReadJsonBody,
  RequireReader_,
  Send200,
  Send400,
  Send404,
  Send500,
  SendConfigWriteError_,
  SendJson,
} from "./standby-http.mjs";

function ReadFileOrNull_(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
}

// The configs THIS process saw through the dedicated-bot gate with the token's own answer (WeakSet: the
// runtime's config object is the key, it leaves no trace when the config is replaced).
const BOT_VERIFIED = new WeakSet();

// Whether a config is KNOWN to hold a dedicated bot: this process verified it, or it is the boot copy —
// agent.json only ever receives a config the init / PUT /config gate let through, and the loader pins
// that copy as rt.boot_config. A config that is neither (replaced by a CLI delivery the service applied,
// a hand-built runtime) is unverified until a write checks it.
function BotVerifiedConfig_(rt, config) {
  return config != null && (config === rt.boot_config || BOT_VERIFIED.has(config));
}

// The one write path of an agent config (PUT /config, POST /model, the schedule writes): the validated config
// is recorded as a blob + config_changed event, agent.json follows atomically, and the runtime switches to it.
// Answers on `res` itself. Throws StandbyConfigError / GitlabApiError for the caller's catch.
async function WriteAgentConfig_(rt, cred, validated, reason, res, { base = null, extra_events = [] } = {}) {
  const config_hash = WriteBlob(rt.paths, JSON.stringify(validated));
  // Whether the running runtime still holds the boot-time values (see RuntimeBoundChanged_) — the
  // client surfaces a restart hint; the write itself does not refuse.
  const needs_restart = RuntimeBoundChanged_(rt.boot_config ?? null, validated);
  const p = rt.projection.Get();
  if (p.config_hash === config_hash) {
    // The log already recorded exactly this config. If agent.json is behind it (the crash window, a
    // hand-edited file), the retry is what heals it — same bytes in, same bytes out.
    const text = AgentJsonText_(validated);
    if (ReadFileOrNull_(rt.paths.agent_json) !== text) {
      WriteFileAtomic_(rt.paths.agent_json, text, 0o600);
    }
    rt.config = validated; // the in-process runtime reads what was recorded
    return Send200(res, { ok: true, unchanged: true, ...(needs_restart ? { needs_restart: true } : {}) });
  }
  // The dedicated-bot gate (§4.9, m3-t4): the config names the bot token — ask it WHO it is
  // BEFORE writing anything. The bot account may never be the owner's, an approver's, or a trusted
  // requester's own account (someone could otherwise hand the service their personal token). The
  // runtime always wires the check (the loader makes it non-null), and it runs on the config being
  // WRITTEN — so a PUT that first turns the channel on is still gated; a config with no channel has
  // nothing to check and the check itself answers ok. Only hand-built test runtimes may omit it.
  //
  // A PARTIAL edit (one built from `base`: the model switch, the schedule writes) skips the network
  // round-trip when it leaves everything the gate judges — channel, owner, approvers, trusted_requesters
  // (BotIdentityChanged_) — as its ALREADY-VERIFIED base had them: the answer would be the same one, and
  // asking it made a model switch fail whenever GitLab was slow or down. An unverified base, or an edit
  // that moves one of those fields, is checked as before.
  const partial_identity_kept = base != null && !BotIdentityChanged_(base, validated) && BotVerifiedConfig_(rt, base);
  if (!partial_identity_kept && typeof rt.verify_bot === "function") {
    const v = await rt.verify_bot(validated);
    if (v != null && v.ok !== true) {
      return Send400(res, `the gitlab bot account must be dedicated, not a person of this agent's config: ${v.conflicts.join("; ")}`);
    }
    if (v != null) BOT_VERIFIED.add(validated);
  }
  if (partial_identity_kept) BOT_VERIFIED.add(validated);
  // A partial edit (POST /model) was built from `base`; if another write replaced the config while the bot
  // check above was awaiting the network, writing now would silently undo it (review P3-4). Refuse; the
  // page re-reads and retries. (PUT /config is a whole-config replace by contract — it passes no base.)
  if (base != null && rt.config !== base) {
    return SendJson(res, 409, { error: "the agent config changed meanwhile — reload and retry" });
  }
  Commit_(rt, `api:config:${config_hash.slice(0, 12)}:${Date.now().toString(36)}`, [
    {
      type: "config_changed",
      config_hash,
      by: cred.email,
      ...(reason != null ? { reason } : {}),
    },
    // Events that belong to this change (M6 review fix: a schedule's arm / pause stamped with the write's time, in
    // the same batch as the config — never a gap where the scheduler sees the new config but not its state).
    ...extra_events,
  ]);
  // 0600 + atomic (tmp + rename): agent.json holds single-user fields and must never be half-written.
  WriteFileAtomic_(rt.paths.agent_json, AgentJsonText_(validated), 0o600);
  rt.config = validated; // the in-process runtime reads what was just recorded
  return Send200(res, { ok: true, config_hash, ...(needs_restart ? { needs_restart: true } : {}) });
}

export function RegisterStandbyConfigRoutes(router, ctx) {
  const sb = ctx.standby;
  const OwnerWrite = (req, res, handler) => OwnerWrite_(ctx, sb, req, res, handler);

  // PUT /config — 改配置，记成事件. Identity is immutable over HTTP: the owner change is CLI-only (§4.9),
  // the name and the instance token are the agent's identity, and the owner is email + external_id — pinning
  // only the email would let whoever holds the owner token hand the agent to a different channel account.
  router.put("/api/standby/:agent/config", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, async (payload) => {
        if (payload.config == null || typeof payload.config !== "object") {
          return Send400(res, "config required");
        }
        const reason = typeof payload.reason === "string" && payload.reason.trim() !== ""
          ? payload.reason.trim().slice(0, 500)
          : null;
        try {
          if (payload.config.instance !== rt.config.instance) {
            return Send400(res, "the instance token never changes (re-create the agent instead)");
          }
          if (payload.config.owner?.email !== rt.config.owner.email
            || OwnerExternalId_(payload.config.owner) !== OwnerExternalId_(rt.config.owner)) {
            return Send400(res, "changing the owner is local-CLI only (standby-cli set-owner)");
          }
          const validated = ValidateAgentConfig({ ...payload.config, name: rt.name }, { agent: rt.name });
          return await WriteAgentConfig_(rt, cred, validated, reason, res);
        } catch (e) {
          return SendConfigWriteError_(res, e);
        }
      });
    }));

  // The assistant page's model switch (personal-assistant M1): the same owner-only write as PUT /config with
  // ONLY `model` (and optionally `effort`) replaced — a POST, because the cross-node proxy carries GET/POST
  // only. Takes effect on the next model call (ResolveRunnerModel reads the live config), no restart.
  router.post("/api/standby/:agent/model", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, async (payload) => {
        if (typeof payload.model !== "string" || payload.model.trim() === "") return Send400(res, "model required");
        if (payload.effort !== undefined && payload.effort !== null && typeof payload.effort !== "string") {
          return Send400(res, "effort must be a string or null");
        }
        try {
          const base = rt.config;
          const next = { ...base, model: payload.model.trim() };
          if (payload.effort === null) delete next.effort;
          else if (payload.effort !== undefined) next.effort = payload.effort;
          const validated = ValidateAgentConfig({ ...next, name: rt.name }, { agent: rt.name });
          return await WriteAgentConfig_(rt, cred, validated, "assistant page: model switch", res, { base });
        } catch (e) {
          return SendConfigWriteError_(res, e);
        }
      });
    }));

  // ---- M6 (design §2.3): the owner's scheduled tasks — read by anyone signed in, written by the owner through the
  // ONE config write path (validated, a config_changed event, agent.json follows).
  router.get("/api/standby/:agent/schedules", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    try {
      const p = rt.projection.Get();
      const tz = rt.config.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
      const now_ms = Date.parse(NowIso());
      const schedules = (rt.config.schedules ?? []).map((s) => {
        let next_at = null;
        try {
          const n = s.paused ? null : NextSlot(ParseCron(s.cron), tz, now_ms);
          next_at = n == null ? null : new Date(n).toISOString();
        } catch { /* a stale rule shows no next time */ }
        const st = p.schedules?.[s.id] ?? null;
        return { ...s, next_at, last_slot: st?.last_slot ?? null, last_fired_at: st?.last_fired_at ?? null, last_request_id: st?.last_request_id ?? null, skipped_slot: st?.skipped_slot ?? null };
      });
      // Today's count is TODAY's (review fix: yesterday's "24 / 24" stayed until the next fire).
      const today_day = LocalDay(now_ms, tz);
      const today = p.schedule_day?.day === today_day ? p.schedule_day : { day: today_day, count: 0 };
      Send200(res, { timezone: tz, repos: (rt.config.repos ?? []).map((r) => r.repo), max_per_day: rt.config.schedule_max_per_day ?? DEFAULT_SCHEDULE_MAX_PER_DAY, today, schedules });
    } catch (e) {
      Send500(res, String(e?.message ?? e));
    }
  });

  const ScheduleWrite_ = (req, res, reason, change, { body = true } = {}) =>
    OwnerWrite(req, res, (rt, cred) => {
      const run = async (payload) => {
        try {
          const base = rt.config;
          const list = change(base.schedules ?? [], payload ?? {});
          if (list == null) return Send404(res);
          const validated = ValidateAgentConfig({ ...base, name: rt.name, schedules: list }, { agent: rt.name });
          const tz = validated.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
          const extra_events = ScheduleStateEvents_(base.schedules ?? [], validated.schedules ?? [], tz, new Date(Math.floor(Date.parse(NowIso()) / 60_000) * 60_000).toISOString());
          return await WriteAgentConfig_(rt, cred, validated, reason, res, { base, extra_events });
        } catch (e) {
          return SendConfigWriteError_(res, e); // review fix: never an unanswered request
        }
      };
      // A change's fields ride the body; the delete has none. A write that carries NO body at all (no
      // Content-Length, or 0 — a POST sent empty, the DELETE's own shape through the GET/POST-only proxy) is
      // read as {}, exactly as the DELETE is (review 810 #29); a body that IS sent is application/json only,
      // like every write (§4.15).
      if (!body || !HasBody(req)) return void run({});
      ReadJsonBody(req, res, run);
    });
  router.post("/api/standby/:agent/schedules", (req, res) =>
    ScheduleWrite_(req, res, "assistant page: add a scheduled task", (list, payload) => [
      ...list,
      { id: `sc-${randomBytes(4).toString("hex")}`, paused: false, ...ScheduleFields_(payload) },
    ]));
  router.patch("/api/standby/:agent/schedules/:id", (req, res) =>
    ScheduleWrite_(req, res, `assistant page: change scheduled task ${req.params.id}`, ScheduleChange_(req)));
  const ScheduleChange_ = (req) => (list, payload) => {
    const i = list.findIndex((s) => s.id === req.params.id);
    if (i < 0) return null;
    const next = { ...list[i], ...ScheduleFields_(payload) };
    if (next.repo === undefined) delete next.repo;
    return list.map((s, k) => (k === i ? next : s));
  };
  const ScheduleDelete_ = (req) => (list) => (list.some((s) => s.id === req.params.id) ? list.filter((s) => s.id !== req.params.id) : null);
  router.delete("/api/standby/:agent/schedules/:id", (req, res) =>
    ScheduleWrite_(req, res, `assistant page: delete scheduled task ${req.params.id}`, ScheduleDelete_(req), { body: false }));
  // POST forms of the change and the delete (review fix): the cross-node proxy (/node/:id/api/*, webai) carries GET
  // and POST only — the page uses these.
  router.post("/api/standby/:agent/schedules/:id/change", (req, res) =>
    ScheduleWrite_(req, res, `assistant page: change scheduled task ${req.params.id}`, ScheduleChange_(req)));
  router.post("/api/standby/:agent/schedules/:id/delete", (req, res) =>
    ScheduleWrite_(req, res, `assistant page: delete scheduled task ${req.params.id}`, ScheduleDelete_(req)));
}
