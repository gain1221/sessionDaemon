// web/server/routes/standby-api.mjs
//
// The standby HTTP surface (spec 2026-11-02 §4.15, plan m1-t13): every interface of the design's table
// with its credential column, plus the wake-callback group (plan resolved detail 6). Two auth layers:
//
//   - the LOGIN GATE still runs in front (startup/http-server.mjs): while ctx.standby exists it lets the
//     /api/standby family through instead of the blanket 401 — an owner token must work from any origin,
//     and the gate would kill a remote script before the route could check its token. The gate still
//     attaches req.gate_auth; READS here consume that verdict (读接口在登录门之后).
//   - the CREDENTIAL layer (services/standby-auth.mjs, §4.9) decides owner vs reader per request: the
//     owner token (header, hash compare), the owner's login cookie (non-local, claimed, non-portal, the
//     pinned email), or a reader at most — a bare local request (which is also the relay-forwarded
//     shape) reads and nothing else.
//
// Registration is conditional: no ctx.standby → nothing is registered (standby off, 现有行为零变化; the
// loader sets ctx.standby only when the start gate passed — m1-t15). Agents are addressed by name in the
// path: credentials are per-agent (the token hash and the pinned owner email live in the agent's
// directory), so the surface could never be agent-ambiguous. `GET /api/standby` is the instance overview.
//
// ctx.standby — the contract m1-t15 wires; the tests build it from the same real pieces:
//   {
//     cfg,                                  // StandbyConfig(...) — §4.16 caps are read from here
//     agents: Map<name, {
//       name, paths, config,                // AgentPaths + the validated agent.json
//       log, projection, locks,             // the runtime the sweep/wakes/approvals share
//       approvals,                          // CreateApprovalService instance (Decide)
//       wake_tokens,                        // CreateWakeTokenGuard()
//     }>,
//   }
//
// The surface is split by what it is about — one file per family, each registering its own routes and
// keeping only the helpers it uses; this file is the entry that mounts them and holds the instance's own
// routes and the request threads:
//   routes/standby-http.mjs        the answers, the JSON body reader and the credential admission they share
//   routes/standby-config-api.mjs  PUT /config, POST /model, the scheduled tasks (reads and writes)
//   routes/standby-memory-api.mjs  the long-term memory (reads, the owner's acts, the rollback)
//   routes/standby-wake-api.mjs    /_wake/* — the coordinator's tool callbacks (the wake token)
//   this file                      the overview, the agent and its board / threads / notices / approvals
//                                  (reads), POST /requests, the thread messages, the approvals' decision,
//                                  the suggestions' answer, and creating an agent from the page
//
// The page's read models and the pure config / schedule rules live in services/standby-views.mjs; the route
// files are the HTTP layer only — admission, body parsing, and the answers.
//
// Disciplines: action-triggering requests accept application/json ONLY (§4.15); ids are minted
// server-side (standby-paths); every write appends through the agent's own log as ONE batch per act —
// the fold is the truth, the response only reports what landed. Intake caps follow §4.16: requests over
// the per-person daily cap are refused (a request cannot be half-recorded), messages over the hourly
// cap are still recorded but fire no trigger (多出的照常记录、并入下一次唤醒).

import { readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

import { SuggestionAcceptEvents } from "../services/standby-gitlab-reader.mjs";
import {
  AgentPaths,
  IsValidAgentName,
  IsValidApprovalId,
  IsValidRequestId,
  NewRequestId,
  ResolveRunnerModel,
  StandbyConfigError,
} from "../services/standby-paths.mjs";
import { ReadBlob, WriteBlob, Sha256 } from "../services/standby-blobs.mjs";
import { ReadAgentFault } from "../services/standby-loader.mjs";
import { CancelRoundEvents } from "../services/standby-intents.mjs";
import { IsAcceptedBrowserOrigin_ } from "../services/public-origin.mjs";
import { CliInit, CliResetToken, STANDBY_AGENT_EXISTS_CODE } from "../services/standby-cli.mjs";
import { IsLocalRequest, ReadOwnerTokenHash } from "../services/standby-auth.mjs";
import { DecideOwnerCookie_ } from "../services/login-gate.mjs";
import { RedactDeep } from "../services/standby-redact.mjs";
import {
  AgentState_,
  BoardRow_,
  CreateBlobReader,
  FollowUpView_,
  PlanView_,
  TERMINAL,
  ThreadEntry_,
  WorkItemView_,
} from "../services/standby-views.mjs";
import {
  AgentOr404_,
  Commit_,
  HasCredentialShape_,
  NowIso,
  OwnerWrite_,
  ReadJsonBody,
  ReadView_,
  RequireReader_,
  Send200,
  Send400,
  Send401,
  Send404,
  Send500,
  SendJson,
  CredentialFor_,
  GateOf_,
  NodeOwnerEmail_,
} from "./standby-http.mjs";
import { RegisterStandbyConfigRoutes } from "./standby-config-api.mjs";
import { RegisterStandbyMemoryRoutes } from "./standby-memory-api.mjs";
import { RegisterStandbyWakeRoutes } from "./standby-wake-api.mjs";

// ---------- creating an agent from the page (personal-assistant M1) --------------------------------------------

// Who may create an agent: a browser signed in to THIS machine — the node's OWNER's login cookie (from
// anywhere, loopback included), or this machine's own sign-in (loopback + the instance token, the login gate's
// `local` verdict). The second was added 2026-12-21: every browser on the machine already has that sign-in, and
// asking for an account login on top kept the node's own user out of the create page. What stays refused: a bare
// local request, the relay-forwarded shape (`loopback` — a browser somewhere else with no instance token), a
// cookie of an account that does not own the node, and another agent's owner token. A worker session nudged by a
// prompt injection that merely CAN curl localhost still gets nothing; one that reads the instance token can —
// the same process can read gate-secret and sign the owner's cookie, or run standby-cli init, so that was never
// what this guard defended against (§6.13; M1 review round 2, P3-7).
// The owner of a locally created agent is the node's claimed account, so that account still owns it from another
// browser; on a node nobody has claimed it is a local address (the creating browser is paired by the token that
// comes back once). Cross-origin requests are refused with the login gate's own origin rule
// (IsAcceptedBrowserOrigin_: public origin, or the normalized Host — round 2, P3-3). Portal mode runs no standby.
export const CREATE_LOGIN_REQUIRED_CODE = "STANDBY_LOGIN_REQUIRED";
function CreatorOf_(ctx, req) {
  if (ctx?.config?.portal === true) return { ok: false, status: 403, error: "portal mode has no assistant" };
  const origin = req.headers?.origin;
  if (typeof origin === "string" && origin !== "" && !IsAcceptedBrowserOrigin_(ctx, req, origin)) {
    return { ok: false, status: 403, error: "cross-origin request refused" };
  }
  const verdict = DecideOwnerCookie_(ctx, req);
  if (verdict.ok) return { ok: true, email: verdict.email };
  // The node's own relay bridge asking on behalf of a page on ANOTHER node (the node view: the page is signed in
  // there and may reach this node — the bridge's request carries the per-process internal token, 2026-12-21).
  // 本地模式（SESSIONDAE_AUTH_MODE=local + 回环 + SESSIONDAE_LOCAL_OPEN）：登录门把回环判为 "local-open"，
  // 单用户本机应用里这就是节点主人——没有飞书登录可走，创建智能伙伴必须放行；否则向导永远 403。
  const gate = GateOf_(ctx, req);
  if (gate.ok && (gate.mode === "local" || gate.mode === "local-open" || gate.mode === "internal")) {
    const host = hostname().toLowerCase().replace(/[^a-z0-9.-]/g, "") || "node";
    return { ok: true, email: NodeOwnerEmail_(ctx) ?? `local@${host}` };
  }
  // 403, never 401: a 401 here would send the whole page to the login gate; the page shows its own guidance.
  return {
    ok: false,
    status: 403,
    error: "creating an assistant needs the node owner's login in this browser (sign in from the avatar, top left)",
    code: CREATE_LOGIN_REQUIRED_CODE,
  };
}

// Wait (bounded) for the running service to attach a freshly initialized agent: each Tick attaches initialized
// dirs (standby-service AttachInitialized_). A tick already in flight began before the agent existed, so the
// loop keeps asking. EVERY round yields a real timer turn (M1 review round 2, P1-1): Tick() answers at once when
// the service is stopped or the cycle is cheap, and a loop that only awaited it spun on microtasks for the whole
// bound — the event loop starved, every terminal and request on the node froze. The answer comes back early on
// a definite outcome: attached, faulted (the attach wrote fault.json), or the service stopped.
//   → { attached: boolean, fault: {reason, at} | null }
async function WaitAttached_(sb, name, wait_ms, { round_ms = 300 } = {}) {
  const fault_of = () => {
    try { return ReadAgentFault(AgentPaths(sb.cfg, name)); } catch { return null; }
  };
  if (typeof sb.Tick !== "function") return { attached: sb.agents.has(name), fault: fault_of() };
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const t0 = Date.now();
  while (Date.now() - t0 < wait_ms) {
    if (sb.agents.has(name)) return { attached: true, fault: null };
    const fault = fault_of();
    if (fault != null) return { attached: false, fault };
    if (sb.stopped === true) break;
    const tick = Promise.resolve().then(() => sb.Tick()).catch(() => {});
    // at least one real timer turn per round; at most what is left of the bound
    await Promise.race([Promise.all([tick, sleep(round_ms)]), sleep(wait_ms - (Date.now() - t0))]);
  }
  return { attached: sb.agents.has(name), fault: fault_of() };
}

const CREATE_ATTACH_WAIT_MS = 15_000;

// ---------- 本地自动配对（桌面应用免手动令牌） ------------------------------------------------------------------

// 本地模式（默认桌面应用）下，浏览器缺少或丢失配对令牌时，不再要求用户运行 `standby-cli pair`：
// 页面调用 POST /api/standby/:agent/auto-pair，服务端签发并轮换主人令牌，把明文令牌一次性返回给
// 这个本机浏览器（页面存入 localStorage，之后照常以 x-standby-owner-token 访问）。
// 仅当：非 portal、认证模式为 local、请求来自回环地址、登录门判定为 local / local-open、且同源
// （有 Origin 时须通过登录门的同源校验）才允许；远程访问、跨站请求、relay 模式一律 403。
export const AUTO_PAIR_LOCAL_ONLY_CODE = "STANDBY_AUTO_PAIR_LOCAL_ONLY";

export function CanStandbyAutoPair_(ctx, req, deps = {}) {
  if (ctx?.config?.portal === true) return false;
  if (String(ctx?.config?.auth_mode || "").toLowerCase() !== "local") return false;
  const origin = req?.headers?.origin;
  if (typeof origin === "string" && origin !== "") {
    const origin_ok = deps.origin_ok ?? ((o) => IsAcceptedBrowserOrigin_(ctx, req, o));
    if (!origin_ok(origin)) return false;
  }
  const is_local = deps.is_local ?? IsLocalRequest(req);
  if (!is_local) return false;
  const gate = deps.gate ?? GateOf_(ctx, req);
  return gate?.ok === true && (gate.mode === "local" || gate.mode === "local-open");
}

/** 处理一次本地自动配对：轮换主人令牌 → 等投递被服务应用（Kick 立即 Tick，不等 30s 周期）→ 返回令牌。 */
export function HandleStandbyAutoPair_(ctx, sb, req, res) {
  if (!CanStandbyAutoPair_(ctx, req)) {
    SendJson(res, 403, { error: "auto-pair is only available to local requests in local mode", code: AUTO_PAIR_LOCAL_ONLY_CODE });
    return;
  }
  const rt = AgentOr404_(sb, req.params?.agent, res, req);
  if (rt == null) return;
  let token;
  try {
    const r = CliResetToken(sb.cfg, { agent: rt.name });
    token = r.token;
  } catch (e) {
    if (e instanceof StandbyConfigError) return Send400(res, e.message);
    return Send500(res, String(e?.message ?? e));
  }
  const expected_hash = Sha256(token);
  ReadView_(res, async () => {
    const deadline = Date.now() + 5000;
    while (ReadOwnerTokenHash(rt.paths) !== expected_hash && Date.now() < deadline) {
      try { await sb.Kick?.(); } catch { /* ignore */ }
      if (ReadOwnerTokenHash(rt.paths) === expected_hash) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (ReadOwnerTokenHash(rt.paths) !== expected_hash) {
      Send500(res, "auto-pair: token delivery was not applied in time");
      return;
    }
    console.log(`[standby] ${rt.name}: owner token auto-paired (local browser)`);
    Send200(res, { agent: rt.name, token });
  });
}

// The approval answer's three 409s (review 810 #30): each is a different thing for a program — the answer was
// recorded and the approval is still open (unsupported), the approval was handled already (already-*), or the
// world it was about changed and the approval is gone (stale) — so each says which it is by a fixed `code`,
// not by the wording of `error`. The text stays for a person; `reason` / `approval_status` carry the detail.
export const APPROVAL_CONFLICT_CODES = Object.freeze({
  stale: "STANDBY_APPROVAL_STALE",
  unsupported: "STANDBY_APPROVAL_UNSUPPORTED",
  already: "STANDBY_APPROVAL_ALREADY_DECIDED",
});

// ---------- route registration --------------------------------------------------------------------------------

export function RegisterStandbyApiRoutes(router, ctx) {
  const sb = ctx?.standby;
  if (sb == null) return; // standby off: nothing registered, 现有行为零变化

  const now = NowIso;
  const DayOf_ = (iso) => String(iso).slice(0, 10);
  const OwnerWrite = (req, res, handler) => OwnerWrite_(ctx, sb, req, res, handler);

  // The families of the surface, each in its own file (see the file head).
  RegisterStandbyConfigRoutes(router, ctx);
  RegisterStandbyMemoryRoutes(router, ctx);
  RegisterStandbyWakeRoutes(router, ctx);

  // ---- reads (登录门) --------------------------------------------------------------------------------------------

  router.get("/api/standby", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    try {
      const agents = [...sb.agents.values()].map((rt) => ({
        name: rt.name,
        owner_email: rt.config.owner.email,
        model: rt.config.model,
        // What the assistant's own model calls run on (§6 M1 model switch): the agent's model unless the
        // server config pins coordinator.model — then the page shows the pin and the switch only moves tasks.
        runner_model: ResolveRunnerModel(sb.cfg, rt.config),
        // Pinned = the server config names a coordinator model at all (review P3-3: comparing values said
        // "not pinned" whenever the pin happened to equal the agent's model, and a switch then changed nothing).
        runner_model_pinned: typeof sb.cfg.coordinator?.model === "string" && sb.cfg.coordinator.model.trim() !== "",
        state: AgentState_(rt, sb.cfg, Date.parse(now())),
      }));
      // Faulted agents (spec 故障): never loaded, so outside the map — surfaced from their fault.json
      // so the interface reports the fault instead of the agent just being absent.
      let names = [];
      try { names = readdirSync(sb.cfg.state_root); } catch { /* no state root: no agents at all */ }
      const faulted = [];
      for (const name of names) {
        if (!IsValidAgentName(name) || sb.agents.has(name)) continue;
        let fault = null;
        try { fault = ReadAgentFault(AgentPaths(sb.cfg, name)); } catch { fault = null; }
        if (fault != null) faulted.push({ name, state: "fault", fault });
      }
      Send200(res, { agents, ...(faulted.length > 0 ? { faulted } : {}) });
    } catch (e) {
      Send500(res, String(e?.message ?? e));
    }
  });

  router.get("/api/standby/:agent", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    try {
      Send200(res, { agent: rt.name, config: RedactDeep(rt.config), state: AgentState_(rt, sb.cfg, Date.parse(now())) });
    } catch (e) {
      Send500(res, String(e?.message ?? e));
    }
  });

  // Who this request is to the agent (personal-assistant M1, the one-click pairing): the page checks a
  // pairing link's token here before it calls itself paired, and a stale token (reset since) is told
  // apart from a good one. Read-only, no body, the same credential decision every write uses — the
  // answer is only ever about the caller's own credential (an anonymous caller gets the 401 first, like
  // the writes, so it never learns which agents exist).
  router.get("/api/standby/:agent/whoami", (req, res) => {
    if (!HasCredentialShape_(ctx, req)) {
      Send401(res);
      return;
    }
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    const cred = CredentialFor_(ctx, rt, req);
    if (!cred.ok) {
      SendJson(res, cred.status, { error: cred.error, ...(cred.code != null ? { code: cred.code } : {}) });
      return;
    }
    Send200(res, { agent: rt.name, role: cred.role, via: cred.via });
  });

  router.get("/api/standby/:agent/requests", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    try {
      const p = rt.projection.Get();
      const requests = Object.values(p.requests)
        .sort((a, b) => (a.opened_at < b.opened_at ? -1 : 1))
        .map((r) => BoardRow_(r, sb.cfg, Date.parse(now()), p, rt));
      Send200(res, { requests });
    } catch (e) {
      Send500(res, String(e?.message ?? e));
    }
  });

  router.get("/api/standby/:agent/requests/:id", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    if (!IsValidRequestId(req.params.id)) return Send400(res, "invalid request id");
    // The detail renders off the event loop, every blob once (the request's own reader).
    ReadView_(res, async () => {
      const read = CreateBlobReader(rt).read;
      const p = rt.projection.Get();
      const r = p.requests[req.params.id];
      if (r == null) return Send404(res);
      const [approvals, requirement, thread, work_items, plans] = await Promise.all([
        Promise.all(r.approvals_open
          .map((id) => p.approvals[id])
          .filter((a) => a != null && a.status === "open")
          .map(async (a) => ({
            approval_id: a.approval_id,
            kind: a.kind,
            options: a.options.map((o) => o.choice),
            binding: a.binding ?? null,
            opened_at: a.opened_at,
            ...(a.kind === "follow_up" ? { follow_up: await FollowUpView_(read, p, a) } : {}),
          }))),
        read(r.requirement, { max_bytes: 1024 * 1024 }),
        Promise.all(r.thread.map((entry) => ThreadEntry_(read, entry))),
        // M2: this request's work items, and the plans they came from (newest last)
        Promise.all((r.work_items ?? []).map((id) => WorkItemView_(read, p.work_items?.[id]))),
        Promise.all(Object.values(p.plans ?? {}).filter((pl) => pl.request_id === r.request_id).map((pl) => PlanView_(read, p, pl.plan_id))),
      ]);
      Send200(res, {
        request: {
          ...BoardRow_(r, sb.cfg, Date.parse(now()), p, rt),
          origin: r.origin,
          high_water: r.high_water,
          digest: r.digest ?? null,
          requirement,
        },
        thread,
        approvals,
        work_items: work_items.filter((x) => x != null),
        plans,
      });
    });
  });

  // The web inbox (personal-assistant design §6.3, M1): the notices delivered to the page, newest first. A
  // notice body is the outbox's structured JSON (the gitlab sender renders it to text; the page renders it
  // itself) — parsed here, the raw text kept when it is not JSON. Reader access: the inbox is what the
  // agent already told its owner, nothing to protect beyond the login gate. ?limit=1..200 (default 50); a
  // larger integer is CLAMPED to 200 (review 810 round 2: an over-cap value used to fall back to the
  // default 50 — the caller got fewer than it asked for with no marker, and paged on a wrong premise),
  // while an invalid one (not an integer, not positive) keeps the default.
  router.get("/api/standby/:agent/notices", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    try {
      const q = new URL(req.url, "http://x").searchParams;
      const n = Number(q.get("limit") ?? 50);
      const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, 200) : 50;
      // The bodies read off the event loop, each once (the same per-request reader the request detail uses).
      ReadView_(res, async () => {
        const p = rt.projection.Get();
        const delivered = Object.values(p.outbox)
          .filter((x) => x.delivered === true)
          .sort((a, b) => String(b.delivered_at ?? "").localeCompare(String(a.delivered_at ?? "")));
        const read = CreateBlobReader(rt).read;
        const notices = await Promise.all(delivered.slice(0, limit).map(async (x) => {
          const blob = await read(x.body_hash);
          let body = null;
          if (blob != null) {
            try { body = JSON.parse(blob.text); } catch { body = { text: blob.text }; }
          }
          return {
            notice_id: x.notice_id,
            request_id: x.request_id ?? null,
            kind: x.kind,
            urgency: x.urgency,
            at: x.delivered_at ?? x.scheduled_at,
            body,
          };
        }));
        Send200(res, { notices, total: delivered.length });
      });
    } catch (e) {
      Send500(res, String(e?.message ?? e));
    }
  });

  router.get("/api/standby/:agent/approvals", (req, res) => {
    if (RequireReader_(ctx, req, res) == null) return;
    const rt = AgentOr404_(sb, req.params.agent, res, req);
    if (rt == null) return;
    // A plan's items and a follow-up's message render off the event loop (one reader per request).
    ReadView_(res, async () => {
      const p = rt.projection.Get();
      const read = CreateBlobReader(rt).read;
      const approvals = await Promise.all(Object.values(p.approvals)
        .filter((a) => a.status === "open")
        .sort((a, b) => (a.opened_at < b.opened_at ? -1 : 1))
        .map(async (a) => ({
          approval_id: a.approval_id,
          kind: a.kind,
          request_id: a.request_id,
          options: a.options.map((o) => o.choice),
          binding: a.binding ?? null,
          opened_at: a.opened_at,
          ...(a.kind === "plan" ? { plan: await PlanView_(read, p, a.binding?.plan_id) } : {}),
          ...(a.kind === "follow_up" ? { follow_up: await FollowUpView_(read, p, a) } : {}),
        })));
      Send200(res, { approvals });
    });
  });

  // ---- writes (主人) ---------------------------------------------------------------------------------------------

  // M6 (design §3): the owner's answer to a suggestion — accept opens a request in the owner's name (the issue text
  // relayed, quoted), dismiss closes it. The id rides the body (it holds "/" and "#").
  router.post("/api/standby/:agent/suggestions/decide", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, (payload) => {
        try {
          const sg = rt.projection.Get().suggestions?.[payload?.suggestion_id];
          if (sg == null) return Send404(res);
          if (payload.choice !== "accept" && payload.choice !== "dismiss") return Send400(res, "choice must be accept or dismiss");
          if (sg.state !== "open") return SendJson(res, 409, { error: `the suggestion is already ${sg.state}`, request_id: sg.request_id ?? null });
          const at = now();
          if (payload.choice === "dismiss") {
            Commit_(rt, `api:suggestion:${sg.suggestion_id}:dismiss`, [{ type: "suggestion_decided", suggestion_id: sg.suggestion_id, choice: "dismiss", by: cred.email, at }]);
            return Send200(res, { ok: true, choice: "dismiss" });
          }
          const request_id = NewRequestId(new Date(Date.parse(at)));
          Commit_(rt, `api:suggestion:${sg.suggestion_id}:accept`, SuggestionAcceptEvents({ s: sg, owner_email: rt.config.owner.email, paths: rt.paths, request_id, at, read_body: (h) => ReadBlob(rt.paths, h)?.text ?? null }));
          return Send200(res, { ok: true, choice: "accept", request_id });
        } catch (e) {
          Send500(res, String(e?.message ?? e));
        }
      });
    }));

  // 本地自动配对：本机浏览器缺少/失效配对令牌时自动签发新令牌（仅本地模式回环 + 登录门 local/local-open）。
  router.post("/api/standby/:agent/auto-pair", (req, res) => HandleStandbyAutoPair_(ctx, sb, req, res));

  // Create an agent from the page (personal-assistant M1): the owner fills a name, a model, an effort and (optionally)
  // one repository; the
  // credential is a browser signed in to this machine (CreatorOf_). The SAME init the CLI runs (CliInit: once-only,
  // validated, token minted here, only its hash stored), then the running service attaches it. The owner token comes
  // back ONCE in this answer — the page keeps it as this browser's pairing.
  router.post("/api/standby", (req, res) => {
    const who = CreatorOf_(ctx, req);
    if (!who.ok) {
      SendJson(res, who.status, { error: who.error, ...(who.code != null ? { code: who.code } : {}) });
      return;
    }
    ReadJsonBody(req, res, async (payload) => {
      const name = typeof payload.name === "string" ? payload.name.trim() : "";
      if (!IsValidAgentName(name)) return Send400(res, "name must be lowercase letters, digits . _ - (at most 64, not ending in a dot)");
      const model = typeof payload.model === "string" ? payload.model.trim() : "";
      // The effort the assistant works at (2026-12-21: name, model and effort are the whole form). Optional; the
      // validator names the levels it takes.
      const effort = typeof payload.effort === "string" ? payload.effort.trim() : "";
      const repo = payload.repo != null && typeof payload.repo === "object" ? payload.repo : {};
      const config = {
        instance: randomBytes(4).toString("hex"),
        owner: { email: who.email },
        model,
        ...(effort !== "" ? { effort } : {}),
        // No repository address given: an assistant without one (it talks, remembers and runs schedules; it can
        // dispatch work only after a repository is added).
        ...(typeof repo.remote === "string" && repo.remote.trim() !== ""
          ? {
            repos: [{
              repo: typeof repo.repo === "string" ? repo.repo.trim() : repo.repo,
              remote: repo.remote.trim(),
              ...(typeof repo.ref === "string" && repo.ref.trim() !== "" ? { ref: repo.ref.trim() } : {}),
            }],
          }
          : { repos: [] }),
      };
      try {
        const r = await CliInit(sb.cfg, { agent: name, config });
        const { attached, fault } = await WaitAttached_(sb, name, sb.create_attach_wait_ms ?? CREATE_ATTACH_WAIT_MS); // (tests shorten the bound)
        console.log(`[standby] agent ${name} created from the page by ${who.email} (${r.via}${attached ? ", attached" : fault != null ? ", FAULTED" : ", attaching"})`);
        return SendJson(res, 201, { agent: name, token: r.token, attached, ...(fault != null ? { fault } : {}) });
      } catch (e) {
        if (e instanceof StandbyConfigError) {
          // The once-only refusal is answered by its code, never by the wording of the message.
          if (e.code === STANDBY_AGENT_EXISTS_CODE) return SendJson(res, 409, { error: e.message, code: e.code });
          return Send400(res, e.message);
        }
        throw e;
      }
    });
  });

  // POST /requests — 提需求, 作者必填 (§4.10). The author is the owner (the credential says so) or, with
  // on_behalf_of, a trusted requester — 算那个人的话, fenced as 转述 at assembly (§4.9).
  router.post("/api/standby/:agent/requests", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      ReadJsonBody(req, res, (payload) => {
        const title = typeof payload.title === "string" ? payload.title.trim() : "";
        if (title === "") return Send400(res, "title required");
        if (title.length > 500) return Send400(res, "title too long (at most 500 characters)");
        const text = typeof payload.text === "string" ? payload.text : "";
        if (text.trim() === "") return Send400(res, "text required");
        if (Buffer.byteLength(text, "utf8") > sb.cfg.intake.max_message_bytes) {
          return SendJson(res, 413, { error: "the text is over the single-message cap", cap: sb.cfg.intake.max_message_bytes });
        }
        if (payload.author != null && payload.author !== cred.email) {
          return Send400(res, "the author of an API request is its owner; name a trusted requester with on_behalf_of");
        }
        let author = cred.email;
        if (payload.on_behalf_of != null) {
          if (!rt.config.trusted_requesters.includes(payload.on_behalf_of)) {
            return Send400(res, "on_behalf_of must be one of the agent's trusted requesters");
          }
          author = payload.on_behalf_of;
        }
        try {
          const p = rt.projection.Get();
          const today = DayOf_(now());
          const mine_today = Object.values(p.requests)
            .filter((r) => r.author === author && DayOf_(r.opened_at) === today)
            .length;
          if (mine_today >= sb.cfg.intake.requests_per_person_per_day) {
            return SendJson(res, 429, { error: "over the per-person daily request cap", cap: sb.cfg.intake.requests_per_person_per_day });
          }

          const request_id = NewRequestId(new Date(now()));
          // The web assistant page (M1, personal-assistant design §6.3) marks its own submissions: the request
          // is the same API request, its channel is the page — notices about it land in the page's inbox.
          const channel = payload.source === "web" ? "web" : "api";
          const events = [
            {
              type: "request_opened",
              request_id,
              title,
              author,
              source: channel,
              origin: { channel, submitted_by: cred.email, ...(payload.on_behalf_of != null ? { on_behalf_of: payload.on_behalf_of } : {}) },
              requirement: WriteBlob(rt.paths, text),
              ...(payload.on_behalf_of != null ? { relayed: true } : {}), // the owner's words, the requester's name (§4.9 转述)
            },
            {
              type: "trigger_fired",
              trigger_id: `request:${request_id}`,
              request_id,
              kind: "request_new",
              note: title.slice(0, 500),
              at: now(),
            },
          ];
          Commit_(rt, `api:request:${request_id}`, events);
          return SendJson(res, 201, { request_id, state: "received" });
        } catch (e) {
          Send500(res, String(e?.message ?? e));
        }
      });
    }));

  // POST /requests/:id/messages — 在线程里说话 (回答澄清、补充) or withdraw 撤回. Over the hourly message
  // cap the words are still recorded but no trigger fires (§4.16: 多出的照常记录、并入下一次唤醒).
  router.post("/api/standby/:agent/requests/:id/messages", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      if (!IsValidRequestId(req.params.id)) return Send400(res, "invalid request id");
      ReadJsonBody(req, res, async (payload) => {
        try {
          // Existence BEFORE the lock: a lock key is a mutex that lives forever (no eviction), so taking it
          // for an unknown id mints an unreclaimable entry per ghost id — the 404 below would also
          // serialize for nothing. The check under the lock stays (the request may vanish between here
          // and the acquire) — this is the gate, that is the truth.
          if (rt.projection.Get().requests[req.params.id] == null) return Send404(res);
          const out = await rt.locks.WithRequest(req.params.id, async (request_id) => {
            const p = rt.projection.Get();
            const r = p.requests[request_id];
            if (r == null) return { status: 404, body: { error: "not found" } };
            if (TERMINAL(r.state)) return { status: 409, body: { error: `the request is ${r.state}` } };

            // 撤回: the request ends now; a live form-one task is stopped by a cancel round of its own —
            // recorded AFTER the withdrawal, on an ended request, exactly the fold's 已结束需求 + 活任务
            // shape (§4.4). One round at a time: a running round rides on as-is.
            if (payload.withdraw === true) {
              const events = [{ type: "request_withdrawn", request_id, by: cred.email }];
              // The reopen epoch scopes the batch key and the round's key: the log dedupes batch keys
              // forever, and a request reopened (via gitlab) can withdraw again — a frozen
              // `api:withdraw:<id>` key would silently drop the second withdrawal.
              const epoch = r.reopened_count ?? 0;
              if (r.current_task != null && r.cancel == null) {
                events.push(...CancelRoundEvents({
                  p,
                  r,
                  task_id: r.current_task.task_id,
                  direction: "cancelled",
                  key: `withdraw:${request_id}:${epoch}`,
                  paths: rt.paths,
                }));
              }
              Commit_(rt, `api:withdraw:${request_id}:${epoch}`, events);
              return { status: 200, body: { ok: true, state: "cancelled" } };
            }

            const text = typeof payload.text === "string" ? payload.text : "";
            if (text.trim() === "") return { status: 400, body: { error: "text required (or withdraw: true)" } };
            if (Buffer.byteLength(text, "utf8") > sb.cfg.intake.max_message_bytes) {
              return { status: 413, body: { error: "the text is over the single-message cap", cap: sb.cfg.intake.max_message_bytes } };
            }
            let author = cred.email;
            if (payload.on_behalf_of != null) {
              if (!rt.config.trusted_requesters.includes(payload.on_behalf_of)) {
                return { status: 400, body: { error: "on_behalf_of must be one of the agent's trusted requesters" } };
              }
              author = payload.on_behalf_of;
            }

            // The hourly cap is per person across every thread of this agent, over the last hour.
            const hour_ago = Date.parse(now()) - 60 * 60_000;
            const mine_recently = Object.values(p.requests)
              .flatMap((x) => x.thread)
              .filter((e) => e.kind === "person_message" && e.author === author && Date.parse(e.ts) > hour_ago)
              .length;
            const over_cap = mine_recently >= sb.cfg.intake.messages_per_person_per_hour;

            const nth = r.thread.length + 1;
            const events = [
              { type: "person_message", request_id, author, text: WriteBlob(rt.paths, text), ...(payload.on_behalf_of != null ? { relayed: true } : {}) },
            ];
            if (!over_cap) {
              events.push({
                type: "trigger_fired",
                trigger_id: `msg:${request_id}:${nth}`,
                request_id,
                kind: "person_message",
                note: text.slice(0, 120),
                at: now(),
              });
            }
            Commit_(rt, `api:message:${request_id}:${nth}`, events);
            return {
              status: 200,
              body: { ok: true, ...(over_cap ? { trigger: "deferred: over the hourly message cap" } : { trigger: "fired" }) },
            };
          });
          SendJson(res, out.status, out.body);
        } catch (e) {
          Send500(res, String(e?.message ?? e));
        }
      });
    }));

  // POST /approvals/:id — 做出选择 (读是登录门; 选择是主人). The approval service owns the decision's
  // whole discipline (binding re-verify, one batch, the outcome map) — the route only maps its outcomes
  // onto HTTP answers, nothing here re-decides anything.
  router.post("/api/standby/:agent/approvals/:id", (req, res) =>
    OwnerWrite(req, res, (rt, cred) => {
      if (!IsValidApprovalId(req.params.id)) return Send400(res, "invalid approval id");
      ReadJsonBody(req, res, async (payload) => {
        if (typeof payload.choice !== "string" || payload.choice === "") {
          return Send400(res, "choice required");
        }
        const params = payload.params != null && typeof payload.params === "object" && !Array.isArray(payload.params)
          ? payload.params
          : null;
        try {
          // confirm_memory answers on its own path (§4.10): requestless, no binding re-verify — the
          // service's Decide returns no-request for it and DecideMemory settles the entry + approval.
          let out = await rt.approvals.Decide(req.params.id, { choice: payload.choice, params, by: cred.email });
          if (out.outcome === "no-request") {
            out = rt.approvals.DecideMemory(req.params.id, { choice: payload.choice, by: cred.email });
          }
          if (out.outcome === "decided") return Send200(res, { ok: true, choice: out.choice });
          if (out.outcome === "missing") return Send404(res);
          if (out.outcome === "busy") return SendJson(res, 503, { error: "the request is busy; retry" });
          if (out.outcome === "bad-choice") {
            return SendJson(res, 400, { error: "not one of the offered choices", offered: out.offered });
          }
          if (out.outcome === "bad-params") {
            return SendJson(res, 400, { error: out.error ?? "bad params" });
          }
          // The three 409s: the same status, three different things for a program (APPROVAL_CONFLICT_CODES).
          if (out.outcome === "stale") {
            return SendJson(res, 409, { error: "the approval went stale", code: APPROVAL_CONFLICT_CODES.stale, reason: out.reason });
          }
          if (out.outcome === "unsupported") {
            // The choice is offered but has no executor yet: the ANSWER is recorded durably
            // (approval_answer_unsupported + a notice), the approval stays OPEN — the owner's answer waits
            // for readiness, and the timeout keeps the clock meanwhile.
            return SendJson(res, 409, { error: "the choice is not executable yet", code: APPROVAL_CONFLICT_CODES.unsupported, reason: out.reason, approval: "still open", answer_recorded: true });
          }
          if (String(out.outcome).startsWith("already-")) {
            const approval_status = String(out.outcome).slice("already-".length);
            return SendJson(res, 409, { error: `the approval is already ${approval_status}`, code: APPROVAL_CONFLICT_CODES.already, approval_status });
          }
          return Send400(res, `the ${payload.choice} choice is not executable for this approval`);
        } catch (e) {
          Send500(res, String(e?.message ?? e));
        }
      });
    }));
}
