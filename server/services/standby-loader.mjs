// web/server/services/standby-loader.mjs
//
// The start gate + per-agent assembly for the standby service (spec §4.3, plan m1-t15). Mirrors
// long-task-loader's discipline: the gate refuses → null, and nothing downstream (routes, shutdown,
// auto-update keys) sees a service. Unlike long tasks there is no native/process module graph to keep
// behind a dynamic import — every module here is first-party pure JS — so the compose pieces load
// statically and the loader's own try/catch is the boot containment: a load failure logs and answers null,
// never a boot crash.
//
// Per agent (§4.13's boot, re-folded from disk): agent.json validated, the event log opened, the
// projection folded from every segment, then the one runtime the sweep/wakes/approvals/routes share —
// executor (with the hold closure), commit, wakes (only when a coordinator is wired), reconciler,
// approvals, sweep. Production wiring (m3-t9) adds the model runners — the coordinator, the digester,
// the extractor and the consolidator — whenever the server config carries the spawn paths
// (cli_paths.sessionDae + the port), with the sweep's digest/consolidate/extract hooks driving them; the
// lessons proposer (m3-t8) needs no spawn paths — deterministic reads of form one's ledgers — so it is
// always constructed; a config without the paths (the tests' seam) keeps the pre-wiring shape.
//
// `deps` is the tests' seam (t16): {coordinator, stop_wake, build_agent}. The form-one seam is an adapter
// over ctx.long_tasks — the calls run in-process (§4.15: `sb-` keys never come in over HTTP), and the
// deliver call translates the executor's payload into the service's delivery request.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

import { AgentPaths, IsValidAgentName, ValidateAgentConfig, StandbyStartGate, NewMemoryEntryId, NewApprovalId } from "./standby-paths.mjs";
import { OpenStandbyLog } from "./standby-log.mjs";
import { CreateStandbyProjection } from "./standby-state.mjs";
import { CreateRequestLocks } from "./standby-locks.mjs";
import { CreateWakeTokenGuard } from "./standby-auth.mjs";
import { CreateDispatchService } from "./standby-dispatch.mjs";
import { CreateApprovalService } from "./standby-approvals.mjs";
import { CreateIntentExecutor } from "./standby-intents.mjs";
import { CreateReconciler } from "./standby-reconcile.mjs";
import { CreateStandbyCommit } from "./standby-commit.mjs";
import { CreateStandbyWakes } from "./standby-wakes.mjs";
import { CreateStandbyCoordinator } from "./standby-coordinator.mjs";
import { CreateStandbyDigest } from "./standby-digest.mjs";
import { CreateStandbyExtract } from "./standby-extract.mjs";
import { CreateStandbyConsolidate } from "./standby-consolidate.mjs";
import { ComposeWakeMessage } from "./standby-context.mjs";
import { SystemPromptOf, SummarySchemaJson } from "./standby-prompts.mjs";
import { BuildMemoryIndex, RelevantMemoryFor, MEMORY_MAX_ENTRY_BYTES } from "./standby-memory.mjs";
import { CreateStandbyTools } from "./standby-tools.mjs";
import { ReadBlob, WriteBlob } from "./standby-blobs.mjs";
import { CreateStandbySweep } from "./standby-sweep.mjs";
import { CreateStandbyInbound } from "./standby-inbound.mjs";
import { CreateStandbyChannel, CreateWebInboxChannel, VerifyBotDedication } from "./standby-outbound.mjs";
import { CreateStandbyService } from "./standby-service.mjs";
import { EffectiveLessonEntries, CreateStandbyLessonsProposer } from "./standby-lessons.mjs";
import { ReadEvents } from "./long-task-events.mjs";
import { TaskPaths } from "./long-task-paths.mjs";
import { RequestError } from "./long-task-service.mjs";
import { StepProviderEnv } from "./long-task-loader.mjs";
import { BuildProviderEnv, GetProvider } from "./provider.mjs";
import { ReadLocalProviderConfig } from "./local-provider-credential-store.mjs";
import { ReadLedger } from "../utils/review-ledger.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeStandbyChangedMessage, MakeStandbyStreamMessage } from "../protocol.mjs";
import { CreateWorkItemService } from "./standby-workitems.mjs";
import { ClassifyEgressError, CreateGitlabEgress, DeliverableCheck } from "./standby-gitlab-egress.mjs";
import { CreateGitlabReader } from "./standby-gitlab-reader.mjs";
import { CreateScheduler } from "./standby-schedules.mjs";
import { GetDialogState_ } from "./structured-tap.mjs";
import { DbGate_ } from "./session-snapshot.mjs";

/**
 * The session's reply to its LATEST message, from a chronological window of structured events: the last main-thread
 * assistant text written after the last main-thread user message, or null when there is none yet (review fix
 * 2026-12-09: a round ended by a denied tool call writes no text — the previous round's report, still in the window,
 * would have been judged as this round's). Subagent events (agent_id set) are neither reply nor message.
 */
export function LastReplyText(events) {
  let last = null;
  for (const ev of events || []) {
    if (ev == null || ev.agent_id) continue;
    if (ev.type === "user_message") last = null;
    else if (ev.type === "assistant_message" && typeof ev.content?.text === "string" && ev.content.text !== "") last = ev.content.text;
  }
  return last;
}

// The session side a work item's observer reads (personal-assistant M2 §5.4/§5.5): the session row, its open
// dialog (with the question and option labels the coordinator needs to answer), and its last reply — the same
// window the dispatch status route summarizes from. Every read is guarded: an unreadable side is "nothing seen".
export function WorkItemSessionReader_(ctx) {
  return {
    Get(sid) {
      try { return ctx?.session_store?.Get(sid) ?? null; } catch { return null; }
    },
    Dialog(sid) {
      let d;
      try { d = GetDialogState_(ctx, sid); } catch { d = undefined; }
      if (d == null || d.request_id == null) return null;
      const p = d.payload ?? {};
      const options = Array.isArray(p.options) ? p.options.map((o) => String(o?.label ?? "")).slice(0, 20) : undefined;
      const qs = p.detail?.tool_input?.questions;
      const question = (typeof p.title === "string" && p.title !== "")
        ? p.title
        : (Array.isArray(qs) && typeof qs[0]?.question === "string" ? qs[0].question : undefined);
      return { request_id: d.request_id, kind: d.kind ?? null, ...(question != null ? { question: question.slice(0, 1000) } : {}), ...(options != null ? { options } : {}) };
    },
    // M2.4: the PTY's last output (a live session only — none after a restart until it runs again), and the
    // session's cumulative spend.
    LastOutputAt(sid) {
      try { return ctx?.pty_manager?.IsAlive?.(sid) ? (ctx.pty_manager.GetLastOutputTs?.(sid) ?? null) : null; } catch { return null; }
    },
    Cost(sid) {
      try { const c = ctx?.session_store?.Get(sid)?.cost_usd; return typeof c === "number" ? c : null; } catch { return null; }
    },
    LastText(sid) {
      try {
        const db = DbGate_(ctx, sid);
        if (!db) return null;
        return LastReplyText(db.ReadWindow_(sid, { max_messages: 3 }).cold_events);
      } catch {
        return null;
      }
    },
  };
}

// The step-credential modules form one's StepProviderEnv closes over (spec §4.2): pure JS like
// everything here, so they load statically; provider_env itself is only CALLED when a model call
// spawns, so no credential work happens at boot.
const ProviderMods_ = { BuildProviderEnv, GetProvider, ReadLocalProviderConfig };

/**
 * The form-one seam, one adapter over ctx.long_tasks (§4.15). Every call is in-process — RefuseForeignWrites
 * lets these through and refuses the same task ids over HTTP. `Deliver` is the one translation: the executor
 * composes the service's own delivery request (expected_sha, the pinned address, mode, title, description,
 * ci_skip — decided once at record time, §4.7), and this adapter maps the service's refusals onto the
 * executor's verdicts — a 400/404 is a terminal {pushed: false}, a retryable 409/503 throws and rides the
 * intent's backoff (§4.8's answer table).
 */
function FormOneSeam_(ctx, config) {
  const svc = ctx.long_tasks;
  const lt = config.long_tasks;
  return {
    Create: (spec) => svc.Create(spec, { in_process: true }),
    FindByKey: (client_key) => svc.FindByKey(client_key),
    TasksByKeyPrefix: (prefix) => svc.TasksByKeyPrefix(prefix),
    Submit: (task_id, req) => svc.Submit(task_id, req, { in_process: true }),
    DeleteWorkspace: (task_id) => svc.DeleteWorkspace(task_id, { in_process: true }),
    Status: (task_id) => svc.Status(task_id),
    Report: (task_id) => svc.Report(task_id),
    Deliver: async (request_number, payload) => {
      try {
        return await svc.Deliver(payload.task_id, payload, { in_process: true });
      } catch (e) {
        if (e instanceof RequestError && (e.status === 400 || e.status === 404)) return { pushed: false, reason: e.message };
        throw e;
      }
    },
    // Reads straight off the task's own files, exactly as the service's own Status does — the seam the
    // reconciler's mapping (m1-t10) and the escalation enrichment (m1-t11) are written against.
    Events: (task_id) => ReadEvents(TaskPaths(lt, task_id).events),
    Ledger: (task_id) => ReadLedger(TaskPaths(lt, task_id).ledger),
  };
}

/**
 * The assistant page's change hint (personal-assistant design §6.11): wraps a projection so every non-empty
 * Apply schedules ONE `emit(seq)` per `debounce_ms` window (a wake commits several batches in a burst).
 * Fire-and-forget: the emit runs on a timer outside the caller, a throw is swallowed — the hint can never
 * fail a commit, and nothing correct depends on it (the page refetches on its own clock too). emit null =
 * the plain projection behaviour, no timer ever armed.
 */
export function WithChangeHint(core, emit, { debounce_ms = 300, set_timer = setTimeout } = {}) {
  let seq = 0;
  let armed = false;
  const fire_ = () => {
    armed = false;
    try { emit(++seq); } catch { /* the hint is best effort — never the commit's problem */ }
  };
  return {
    Apply(events, positionOf) {
      const state = core.Apply(events, positionOf);
      if (emit != null && !armed && Array.isArray(events) && events.length > 0) {
        armed = true;
        try {
          const t = set_timer(fire_, debounce_ms);
          if (t != null && typeof t.unref === "function") t.unref();
        } catch { armed = false; }
      }
      return state;
    },
    Get() {
      return core.Get();
    },
    Reset() {
      core.Reset();
    },
  };
}

/**
 * One agent's runtime, assembled from the same real pieces the routes and the tests use. `hold_state` is
 * the object every executor's hold closure reads — one installer, one mode for every agent. `deps` carries
 * the tests' coordinator, channel and stop hooks; with no coordinator there is no wake loop at all, and
 * the service's boot settlement is the only unsettled-wake producer. Production (no deps) wires the real
 * coordinator and the idle runners when the server config carries the spawn paths (m3-t9).
 */
export function BuildStandbyAgent(cfg, name, { ctx, config, hold_state, deps = {} }) {
  const paths = AgentPaths(cfg, name);
  const raw = JSON.parse(readFileSync(paths.agent_json, "utf8"));
  const agent_config = ValidateAgentConfig(raw, { agent: name });
  // The clock seam (§4.17 E2's 压缩时钟): every time-reading factory already takes `now = () => ISO`, the
  // production loader just never threads it. `deps.now` (the eval harness's anchor clock) replaces the
  // real clock everywhere below — one source, so day rollovers, wake cadence, sweep deadlines and the
  // appender's stamps all agree; absent, every factory keeps its real-clock default.
  const now = deps.now != null ? deps.now : null;
  const log_opts = {
    ...(now != null ? { now } : {}),
    // The segment cap knob (§4.3): null keeps the appender's own default; the E3 drill compresses it to
    // force rollovers on demand. Every other caller leaves it null and gets the production 4 MB.
    ...(cfg.segment_rollover_bytes != null ? { rollover_bytes: cfg.segment_rollover_bytes } : {}),
  };
  const log = OpenStandbyLog(paths, Object.keys(log_opts).length > 0 ? log_opts : undefined);
  const projection_core = CreateStandbyProjection();
  projection_core.Apply(log.ReadAll());
  // Every later Apply (every committed batch, whoever wrote it) also nudges the assistant page (§6.11): the
  // replay above is boot, not news, so the hint wraps only after it. ctx-less builds (tests) never hint.
  const projection = WithChangeHint(projection_core, ctx == null ? null : (seq) => Broadcast(ctx, MakeStandbyChangedMessage(name, seq)));
  const locks = CreateRequestLocks();
  const wake_tokens = CreateWakeTokenGuard();
  const form_one = FormOneSeam_(ctx, config);

  // The agent config is a LIVE view: PUT /config replaces it on this runtime (`rt.config`), and every
  // service that decides with it (dispatch's owner/model/repos, the commit's trusted author) reads the
  // current value at use time instead of the snapshot taken at assembly (review M6).
  const config_state = { current: agent_config };
  const config_now = () => config_state.current;

  // The repo lookup the deliver round and the delivery preference read (§4.7): the agent's own config, one
  // resolution at record time. `deps.channel` is the e2e's fake channel; production wires the real gitlab
  // sender whenever the agent config carries a gitlab channel (m3-t4, §4.9) — the token is read lazily per
  // send, so a missing secrets file surfaces as per-send failures (outbox backlog + channel fault), never a
  // boot crash. Without either, a notice retries on its backoff — never dropped. The repo lookup and the
  // dispatch read the LIVE config (review M6); the channel is boot-bound (a PUT changing it answers
  // needs_restart, standby-api RUNTIME_BOUND_FIELDS).
  //
  // No external channel → the WEB channel (personal-assistant design §6.3, M1): the notice IS delivered the
  // moment it is recorded, into the inbox the assistant page reads (GET /api/standby/:agent/notices) — no
  // network leg, nothing to retry. Before M1 such notices waited on the backoff for a channel that never
  // came; the backlog an old agent carries drains through here on the next sweep.
  const repo_cfg_of = (name) => config_now().repos.find((x) => x.repo === name) ?? null;
  const channel = deps.channel ?? (agent_config.channel?.gitlab != null
    ? CreateStandbyChannel({ agent: agent_config, paths, log, projection, cfg, ...(now != null ? { now } : {}) })
    : CreateWebInboxChannel());
  // The dispatch service carries the effective project lessons (§4.10, m3-t8): the projection's
  // confirmed, standing project_lesson entries for the dispatch's own repo, resolved to text. An
  // unreadable lesson blob throws like every other requirement section — the caller defers, never a
  // silently-empty fence. The config it decides with is the LIVE view (review M6).
  const lessons = (repo) => EffectiveLessonEntries({ entries: projection.Get().memory.entries, repo }).map((e) => {
    const blob = ReadBlob(paths, e.content_hash, { max_bytes: 64 * 1024 });
    if (blob == null || blob.truncated) throw new Error(`lesson ${e.entry_id} blob unreadable`);
    return blob.text;
  });
  const dispatch = CreateDispatchService({ paths, agent_config: config_now, lessons });
  // The standby tool surface (m2-t1): the same form-one seam the approvals and the reconciler hold —
  // board/thread/task/memory views plus the stage-time action validation, served to the wake's shim
  // through the /_wake tool routes. No coordinator wired (M1 production) still wires the tools: the
  // routes are token-gated, so the surface exists but nothing can call it. The config is the same LIVE
  // view every other service reads (review M6): a repo PUT /config adds is stageable at once.
  const tools = CreateStandbyTools({
    projection,
    config: config_now,
    task_status: (task_id) => { try { return form_one.Status(task_id); } catch { return null; } },
    task_report: (task_id) => { try { return form_one.Report(task_id); } catch { return null; } },
    blob_text: (hash) => { try { const r = ReadBlob(paths, hash, { max_bytes: 64 * 1024 }); return r == null ? null : r.text; } catch { return null; } },
    // M2.2: called at wake time, after the runtime below is assembled.
    work_item_status: (id) => { try { return rt.work_items?.Status(id) ?? null; } catch { return null; } },
    // M2.3: the stage-time check that a repo can be delivered at all (the egress's own rule, LIVE config).
    not_deliverable: DeliverableCheck(() => rt.egress),
  });
  const approvals = CreateApprovalService({ locks, log, projection, form_one, paths, dispatch, cfg, ...(now != null ? { now } : {}) });
  // M2.2: the work items at work — wired only with a server context (the session side lives there); without one
  // (tests), the wi_* intents drop visibly and nothing is observed.
  const work_items = deps.work_items ?? (ctx?.session_store != null
    ? CreateWorkItemService({
      paths, agent_config: config_now, projection, log, locks,
      resolve_baseline: dispatch.resolve_baseline,
      registry: () => ctx.dispatch_registry ?? null,
      sessions: WorkItemSessionReader_(ctx),
      ...(now != null ? { now } : {}),
    })
    : null);
  // M2.3: the ONLY way out to GitLab in the owner's name (design §6). The token is read per delivery from
  // secrets/<egress.gitlab.token_secret>; the LIVE config decides which repos are deliverable.
  const egress = deps.egress ?? CreateGitlabEgress({ paths, agent_config: config_now });
  const executor = CreateIntentExecutor({
    locks, log, projection, form_one, channel, paths, cfg,
    work_items,
    egress,
    classify_egress_error: ClassifyEgressError,
    hold: () => hold_state.mode,
    ...(now != null ? { now } : {}),
  });
  // The bot-dedication gate (§4.9, m3-t4): PUT /config runs it on the validated config before writing —
  // the service's account may never be the owner's, an approver's, or a requester's own account. Seam
  // overridable for hand-built test runtimes. ALWAYS present: the check runs on the config being WRITTEN,
  // not the boot-time one, so a PUT that first turns the channel on cannot skip it — with no gitlab
  // channel in that config, VerifyBotDedication itself answers ok (there is no bot account to check).
  const verify_bot = deps.verify_bot ?? ((validated) => VerifyBotDedication({ agent: validated, paths }));
  const reconciler = CreateReconciler({ locks, log, projection, form_one, paths, repo_cfg_of, ...(now != null ? { now } : {}) });
  const commit = CreateStandbyCommit({
    locks, log, projection, cfg, paths, agent_config: config_now,
    resolve_baseline: dispatch.resolve_baseline, build_task_spec: dispatch.build_task_spec,
  });

  // The runtime every consumer shares. The service mutates the trailing fields at claim time — the
  // model runners below close over THIS object, so their idle gate reads the same wake_run the
  // service writes.
  const rt = {
    name,
    paths,
    // The LIVE config (review M6): dispatch, the commit, the repo lookup and the tool surface read it at use
    // time, so PUT /config takes effect there at once.
    get config() {
      return config_state.current;
    },
    set config(next) {
      config_state.current = next;
    },
    // The boot copy: the services that CLOSE OVER the config at assembly (the channel and the inbound poller,
    // the person gates, the model runners) keep these values until the agent is rebuilt — PUT /config
    // compares against it to answer needs_restart (standby-api's RuntimeBoundChanged_) for that boot-bound
    // remainder, instead of pretending the change took effect everywhere.
    boot_config: agent_config,
    log,
    projection,
    locks,
    approvals,
    wake_tokens,
    dispatch,
    tools,
    executor,
    work_items,
    egress,
    inbound: null,
    channel,      // the gitlab sender (m3-t4) — null when unwired; the executor holds the same instance
    verify_bot,   // PUT /config's dedicated-bot gate (m3-t4) — always wired; it checks the config being written
    wakes: null,
    sweep: null,
    digest: null,
    consolidate: null,
    extract: null,
    coordinator: null, // the production coordinator factory product (m3-t9) — {Run, Stop}; null when unwired
    // The service's own fields (set at claim time): the agent lock, the in-flight wake, the fault mark.
    lock_identity: null,
    lock_acquired: false,
    faulted: null,
    wake_run: null,
    stop_wake: deps.stop_wake ?? null,
  };

  // The gitlab inbound (§4.9, m3-t2): wired only when the agent config polls projects. The token reads
  // lazily inside PollOnce, so a missing secrets file surfaces per sweep in the summary — never a boot crash.
  rt.inbound = agent_config.channel?.gitlab != null && agent_config.channel.gitlab.projects.length > 0
    // The poll cadence rides the intake config (m3-t2's DEFAULT is the factory's; tests compress it).
    ? CreateStandbyInbound({ agent: agent_config, caps: cfg.intake, poll_every_ms: cfg.intake.poll_every_ms, paths, log, projection, locks, approvals, ...(now != null ? { now } : {}) })
    : null;

  // M3 (personal-assistant M3 design): the owner-identity read side — the comments under the assistant's own MRs /
  // issues, read with the egress token. ALWAYS created (review fix: it used to be created from the boot-time
  // snapshot, so an egress.gitlab added by PUT /config — a field the runtime reads live — never took effect until
  // a restart): the factory does nothing at assembly, and PollOnce itself reads the LIVE config — no egress
  // configured means nothing is asked of GitLab. The sweep's inbound hook picks between this and the bot poller
  // per sweep, from the live config too. The config refuses the bot channel next to the egress, so they never compete.
  rt.gitlab_reader = deps.gitlab_reader !== undefined
    ? deps.gitlab_reader
    : CreateGitlabReader({ agent_config: config_now, paths, log, projection, locks, poll_every_ms: cfg.intake.poll_every_ms, ...(now != null ? { now } : {}) });

  // M6 (design §2): the owner's scheduled tasks — the LIVE config's list, fired by the tick (never a model call).
  rt.scheduler = deps.scheduler !== undefined ? deps.scheduler : CreateScheduler({ agent_config: config_now, paths, log, projection, ...(now != null ? { now } : {}), on_error: ({ schedule_id, error }) => (deps.service?.log ?? console).error?.(`[standby] ${name}: schedule ${schedule_id}: ${error?.message ?? error}`) });

  // ---- the production model runners (m3-t9 收尾接线, plan line 387) -------------------------------------------
  // The wake coordinator, the thread digester, the extractor and the consolidator all spawn real CLI
  // calls. Their spawn paths come from the SERVER config — production always carries both (config.mjs
  // pins cli_paths.sessionDae and the port; the pty manager refuses to boot without the former). A config
  // that lacks them keeps the M1/M2 shape (wakes only via deps.coordinator, no idle runners) — the
  // tests' seam. When the path IS present, each factory's own fail-fast check runs: a missing seam
  // throws inside the loader's per-agent catch and the agent faults, visibly (§4.13 的系统级排障 — a
  // runner that silently never ran would only surface as lost memory).
  // CLI 选择：优先 config.standby_cli_path —— 本地模式里，它是 config.mjs 解析出的
  // 「智能伙伴专用 CLI」（SESSIONDAE_STANDBY_CLI_PATH，或主 CLI 是内置桥接时自动发现的本机
  // 官方 `claude` CLI；官方 CLI 与 sessionDae CLI 同样支持无头 stream-json / json-schema /
  // mcp-config 协议）。没有该字段的旧 config / 测试夹具回落到 cli_paths.sessionDae，行为不变。
  const cli_path = PickStandbyCliPath_(config);
  // The eval harness's real-model leg (plan m4-t6, stream.mjs --coordinator real): the idle runners and
  // the coordinator take the SAME cli_path in production, but the E2 harness needs the coordinator on the
  // real CLI while its idle runners stay on the scripted answer shim. A deps seam like provider_env_extra —
  // production never passes it, so one cli_path serves everything exactly as before.
  const coordinator_cli_path = typeof deps.coordinator_cli_path === "string" && deps.coordinator_cli_path !== ""
    ? deps.coordinator_cli_path
    : cli_path;
  // spec 2026-12-10-port-busy-headless-fallback §4.2：本函数在 listen **之前**执行，
  // 而端口回退会在 listen 后把 config.port 改写为实际随机端口。急求值会把
  // STANDBY_BASE_URL 钉在「配置端口」（共享机上往往是别人的实例）—— 必须惰性。
  const has_port = () => typeof config?.port === "number" && config.port > 0;
  const get_base_url = () => (has_port() ? `http://127.0.0.1:${config.port}` : null);

  if (cli_path != null) {
    // The one-model-call-at-a-time gate (§4.5 单循环 spreads to the digester and the extractor): false
    // while a wake is in flight. The sweep awaits an in-flight runner, so the wake that follows waits
    // for it — one CLI at a time, both directions.
    const idle_gate = () => rt.wake_run == null;
    // read_blob is text-only, the model modules' seam contract (null = unreadable or truncated); the
    // 8 MiB cap is the message-store size policy.
    const read_blob_text = (hash) => {
      try {
        const r = ReadBlob(paths, hash, { max_bytes: 8 * 1024 * 1024 });
        return r?.text ?? null;
      } catch {
        return null;
      }
    };
    // blob_size is a stat, never a content read (§4.12's tier pass sizes from metadata alone).
    const blob_size = (hash) => {
      try { return statSync(paths.blob(hash)).size; } catch { return null; }
    };
    // Form one's step credentials (spec §4.2): the isolated HOME of every model call holds no settings
    // file, so the key rides the process env only — the same seam interactive steps take. Called only
    // when a model call spawns, so no credential work happens at build time. `deps.provider_env_extra`
    // (the eval harness's injection over the SAME seam — form one's executors take a caller-built
    // provider_env, the loader's runners were missing the equivalent) merges AFTER the credentials and
    // rides BuildStepEnv's own provider_env merge, never the isolation allowlist.
    const provider_env = () => ({ ...StepProviderEnv(ctx, ProviderMods_), ...(typeof deps.provider_env_extra === "function" ? deps.provider_env_extra() : {}) });

    rt.digest = CreateStandbyDigest({ locks, log, projection, cfg, paths, agent_config: config_now, cli_path, provider_env, read_blob: read_blob_text, blob_size, idle_gate, ...(now != null ? { now } : {}) });
    rt.consolidate = CreateStandbyConsolidate({ log, projection, cfg, paths, agent_config: config_now, cli_path, provider_env, read_blob: read_blob_text, idle_gate, ...(now != null ? { now } : {}) });
    rt.extract = CreateStandbyExtract({ locks, log, projection, cfg, paths, agent_config: config_now, cli_path, provider_env, read_blob: read_blob_text, idle_gate, ...(now != null ? { now } : {}) });
    // Project experience (§4.10, m3-t8): the sweep's deterministic scan of form one's ledgers — the
    // candidate → unconfirmed entry + confirm_memory approval batch. No model call, so no idle gate; the
    // ledger seam is form one's own read-only read, and the ids/blob helpers are injected (the module
    // stays out of standby-paths' import cycle). The config is the LIVE view like every other service's
    // (review M6; MR !810 review #23 — this one still held the boot snapshot): the proposer resolves the
    // getter per scan, so a repo PUT /config adds is scanned without a restart.
    rt.lessons = CreateStandbyLessonsProposer({
      log,
      projection,
      cfg,
      agent_config: config_now,
      ledger: form_one.Ledger,
      write_blob: (text) => WriteBlob(paths, text),
      make_entry_id: () => NewMemoryEntryId(new Date()),
      make_approval_id: () => NewApprovalId(),
      cap_bytes: MEMORY_MAX_ENTRY_BYTES,
      // The proposer throttles its scan with `scan_every_ms` off `now()`, so it needs the anchor clock like
      // every other time-reading factory below (this one was the last gap).
      ...(now != null ? { now } : {}),
    });

    if (get_base_url() != null) {
      rt.coordinator = CreateStandbyCoordinator({
        paths,
        // LIVE (personal-assistant M1): each wake resolves its model from the current config.
        agent_config: config_now,
        cfg,
        wake_tokens,
        // The production composer: m2-t4's system prompt (with the memory index's fenced lines, §4.10
        // 读路径第一层 — model-note lines dropped from clean wakes) in front of m2-t3's
        // ComposeWakeMessage. The message carries the request's relevant memory rows and its current
        // task's report from the form-one seam.
        compose: ({ requests, clean, now }) => {
          const p = projection.Get();
          const now_ms = Date.parse(now);
          return {
            system_prompt: SystemPromptOf({
              cfg,
              agent: agent_config,
              memory_index: BuildMemoryIndex({
                entries: p.memory?.entries ?? {},
                resolve_text: read_blob_text,
                now_ms,
                clean: clean === true,
              }).text,
            }),
            ...ComposeWakeMessage({
              projection: p,
              cfg,
              agent: agent_config,
              requests,
              clean: clean === true,
              now,
              read_blob: read_blob_text,
              blob_size,
              relevant_memory: (request_id) => RelevantMemoryFor({
                entries: p.memory?.entries ?? {},
                resolve_text: read_blob_text,
                author: p.requests?.[request_id]?.author ?? null,
                owner_email: agent_config?.owner?.email ?? null,
                owner_external_id: agent_config?.owner?.external_id ?? null,
                now_ms,
              }),
              task_reports: (request_id) => {
                const task_id = p.requests?.[request_id]?.current_task?.task_id ?? null;
                if (task_id == null) return [];
                try {
                  const text = form_one.Report(task_id);
                  return text == null ? [] : [{ task_id, text }];
                } catch {
                  return [];
                }
              },
            }),
          };
        },
        summary_schema: SummarySchemaJson(),
        cli_path: coordinator_cli_path,
        provider_env,
        base_url: get_base_url,
        // 回复流式片段 → 本地页面（S→C standby-stream）：只广播给本机 WS 客户端，不进事件日志。
        on_partial: ctx == null ? null : (ev) => {
          try { Broadcast(ctx, MakeStandbyStreamMessage(ev.agent, ev.wake_id, ev.request_id, ev.text, ev.done)); } catch { /* 广播失败不影响唤醒 */ }
        },
      });
      // The service's bounded stop (§4.14): past the wait cap the coordinator aborts the in-flight
      // wake's process — the factory's own Stop.
      rt.stop_wake = deps.stop_wake ?? (() => rt.coordinator.Stop());
    }
  }

  // One wake loop when a coordinator is wired: production's own (m3-t9), or the tests' injected one —
  // the same seam contract (a callable with the loop's argument shape). No coordinator (a config
  // without cli_paths, the M1 shape): no wake loop at all.
  const coordinator_run = deps.coordinator ?? rt.coordinator?.Run ?? null;
  rt.wakes = coordinator_run != null
    ? CreateStandbyWakes({ locks, log, projection, cfg, coordinator: coordinator_run, commit, paths, ...(now != null ? { now } : {}) })
    : null;
  // The model lane's idle calls, in the order the sweep used to await them (standby-service RunModelLane_).
  rt.model_runners = [rt.digest, rt.consolidate, rt.extract].filter((r) => r != null).map((r) => () => r.RunOne());
  rt.sweep = CreateStandbySweep({
    // form_one: the delivering fallback rechecks form one's delivery record before it opens deliver_failed
    // (the merged MR-A's §4.4 recheck) — without the seam that recheck silently never runs.
    locks, log, projection, executor, cfg, paths, form_one,
    ...(now != null ? { now } : {}),
    hooks: {
      reconcile: (live) => reconciler.Reconcile(live),
      settle_approvals: () => approvals.ReconcileApprovals(),
      // The poll's own health rides the channel row (§4.9, m3-t4's channel_state — one row, two halves:
      // a channel that cannot be READ is not a healthy channel). Only a poll-WIDE throw reports here: the
      // inbound returns per-project/per-issue failures inside its summary (one project's 403 must not
      // drag the channel down — the same rule the send path applies), those stay in the sweep summary.
      //
      // Which poller runs is decided per sweep from the LIVE config (review fix: it was fixed at assembly from the
      // boot-time snapshot): the bot channel's poller when the live config polls projects (the poller itself is
      // boot-bound — a channel added by PUT /config answers needs_restart, and polls nothing until then); otherwise
      // owner mode (M3) — the reader, in the same first-in-the-sweep slot, so people's words land before any
      // timeout is judged. The reader asks GitLab for nothing while the live config has no egress.
      inbound: () => {
        const bot = config_now().channel?.gitlab;
        if (bot != null && bot.projects.length > 0) {
          if (rt.inbound == null) return Promise.resolve(null);
          return rt.inbound.PollOnce().then(
            (out) => { if (out?.polled === true) rt.channel?.note_read_ok?.(); return out; },
            (e) => { rt.channel?.note_read_failure?.(e); throw e; },
          );
        }
        return rt.gitlab_reader != null ? rt.gitlab_reader.PollOnce() : null;
      },
      // The idle MODEL calls (digest, consolidate, extract) are not sweep hooks any more: they run in the
      // service's model lane (rt.model_runners, set just above — personal-assistant spec §6.14) so a slow call never holds
      // the tick. The lessons proposer is deterministic file reads — it stays in the sweep.
      ...(rt.lessons != null ? { lessons: () => rt.lessons.RunOne() } : {}),
    },
  });
  return rt;
}

/**
 * The loader (mirrors LoadLongTasks): the start gate (§4.3 — explicitly opted in, form one enabled AND
 * loaded, never portal mode) refuses → null, with one clear line in the log when the user asked for
 * standby; everything else about the instance is unchanged. A load failure logs and answers null —
 * non-fatal by construction. On success the returned object is the routes' ctx.standby contract plus the
 * service's Start/Stop/Busy/Tick.
 */

// ---- the per-agent fault state (spec 故障) ---------------------------------------------------------------------
//
// fault.json sits OUT of the event log — the log may be exactly the part that is broken. An agent that
// cannot be loaded (a damaged segment, an invalid agent.json, a log the appender could not repair) faults
// instead of silently vanishing: the reason is written here, and the next boot reads it back and keeps
// the agent out with the same record. A fault is durable until a human clears the file; the newest
// write wins. All fault entry points share these two helpers — the load catch today, the runtime
// re-fold and lock-loss producers when they land.

export function MarkAgentFault(paths, err, now = () => new Date().toISOString()) {
  writeFileSync(paths.fault, `${JSON.stringify({ reason: String(err?.message ?? err).slice(0, 500), at: now() })}\n`);
}

export function ReadAgentFault(paths) {
  try {
    const raw = JSON.parse(readFileSync(paths.fault, "utf8"));
    if (raw != null && typeof raw === "object" && typeof raw.reason === "string") {
      return { reason: String(raw.reason).slice(0, 500), at: typeof raw.at === "string" ? raw.at : null };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 智能伙伴各无头进程（coordinator / digest / extract / consolidate）使用的 CLI 路径。
 * 选择顺序：config.standby_cli_path（本地模式：SESSIONDAE_STANDBY_CLI_PATH 或自动发现的本机
 * 官方 `claude` CLI）→ config.cli_paths.sessionDae（现有配置 / 真实 sessionDae CLI / 测试夹具）→ null
 * （null 表示该 config 没带 CLI 路径，保持 M1/M2 的测试接缝：不装配真实模型 runner）。
 */
export function PickStandbyCliPath_(config) {
  if (typeof config?.standby_cli_path === "string" && config.standby_cli_path !== "") return config.standby_cli_path;
  if (typeof config?.cli_paths?.sessionDae === "string" && config.cli_paths.sessionDae !== "") return config.cli_paths.sessionDae;
  return null;
}

export async function LoadStandby(config, {
  ctx = null,
  log = console,
  deps = {},
} = {}) {
  const gate = StandbyStartGate({
    standby_enabled: config?.standby?.enabled === true,
    long_tasks_enabled: config?.long_tasks?.enabled === true && ctx?.long_tasks != null,
    portal: config?.portal === true,
  });
  if (!gate.start) {
    if (config?.standby?.enabled === true) {
      log.warn?.(`[server] Standby: not starting (${gate.reason})`);
    }
    return null;
  }
  try {
    const cfg = config.standby;
    const hold_state = { mode: null };
    // 即时唤醒：事件日志里出现新的 trigger_fired（用户提请求/回消息、审批、定时任务、外部回调……）时，
    // 不等 30s 周期 tick，立刻让服务扫描一轮。包装每个 agent 运行时自己的 log.Append（所有写入方都走这里），
    // 等本次提交返回（投影已应用）后的微任务里再 Kick，避免扫描读到尚未折叠的投影。
    let service_ref = null;
    const attach_kick = (rt) => {
      try {
        if (rt == null || rt.log == null || typeof rt.log.Append !== "function" || rt.log.__fc_kick_wrapped) return rt;
        const orig_append = rt.log.Append;
        rt.log.Append = function (batch, events) {
          const r = orig_append.call(rt.log, batch, events);
          if (r != null && r.appended > 0 && Array.isArray(events) && events.some((e) => e != null && e.type === "trigger_fired")) {
            queueMicrotask(() => { try { service_ref?.Kick?.(); } catch { /* 唤醒调度是尽力而为，不影响写入 */ } });
          }
          return r;
        };
        rt.log.__fc_kick_wrapped = true;
      } catch { /* 包装失败只退回周期 tick 的 30s 节奏 */ }
      return rt;
    };
    const build_agent = (name) => attach_kick(BuildStandbyAgent(cfg, name, { ctx, config, hold_state, deps }));

    const agents = [];
    let names;
    try {
      names = readdirSync(cfg.state_root);
    } catch {
      names = []; // no state root yet: zero agents, the service still starts (init deliveries attach at runtime)
    }
    for (const name of names) {
      if (!IsValidAgentName(name)) continue;
      const paths = AgentPaths(cfg, name);
      if (!existsSync(paths.agent_json)) continue;
      const fault = ReadAgentFault(paths);
      if (fault != null) {
        // A fault is durable: the agent stays out until a human clears fault.json — re-folding on every
        // boot would only repeat the same diagnosis and the same skip.
        log.warn?.(`[server] Standby: agent ${name} faulted${fault.at != null ? ` (${fault.at})` : ""}: ${fault.reason} — skipped until ${paths.fault} is cleared`);
        continue;
      }
      try {
        agents.push(build_agent(name));
      } catch (e) {
        // One agent that does not read (a damaged log, an invalid agent.json) faults instead of
        // vanishing: the reason is durable, the others run, and the next restart keeps it out with the
        // same record until a human clears it (spec 故障 — fault.json, never the event log).
        // The fault record itself can fail to be written — a state directory that cannot be written, a
        // full disk: the very conditions that broke the load. That second failure must not take the other
        // agents down with it (review fix: it used to escape to the outer catch and the whole service
        // answered null). Both errors are logged and the loop goes on, as the service's own attach path
        // does; with no record on disk, the next restart retries this agent and logs the same two lines.
        const why = e?.message ?? e;
        try {
          MarkAgentFault(paths, e);
          log.error?.(`[server] Standby: agent ${name} did not load: ${why} (fault written to ${paths.fault}; the agent stays skipped until the fault is cleared)`);
        } catch (fe) {
          log.error?.(`[server] Standby: agent ${name} did not load: ${why} — and its fault record could not be written (${paths.fault}: ${fe?.message ?? fe}); the agent is skipped for this run and retried on the next restart`);
        }
      }
    }

    const service = CreateStandbyService({
      cfg,
      agents,
      hold_state,
      installer: ctx?.auto_updater?.installer ?? null,
      build_agent,
      mark_fault: (paths, e) => MarkAgentFault(paths, e),
      ...(deps.now != null ? { now: deps.now } : {}),
      ...(deps.service ?? {}),
    });
    service_ref = service;

    // M2.2: the registry's events for the assistant's own sessions come here (fire-and-forget hints; the tick's
    // observation is the guarantee).
    try { ctx?.dispatch_registry?.SetOwnedEventSink?.((owner) => service.OnWorkItemEvent(owner)); } catch { /* no registry */ }
    log.log?.(`[server] Standby: enabled (${agents.length} agent(s), state ${cfg.state_root})`);
    return service;
  } catch (e) {
    log.error?.(`[server] Standby: load failed (non-fatal): ${e?.message ?? e}`);
    return null;
  }
}
