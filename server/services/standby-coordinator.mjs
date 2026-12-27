// web/server/services/standby-coordinator.mjs
//
// The coordinator call (spec §4.6, plan m2-t2): ONE isolated `sessionDae -p` process per wake, standing
// between the wake loop (standby-wakes) and the tool surface (m2-t1's shim + routes). This module owns
// the process lifecycle; the words the model reads come from injected seams so M2 can land in order:
//   `compose` (m2-t3) — {system_prompt, user_message} for this wake (board → requests → triggers → time,
//     cache-stable order, fenced per provenance);
//   `summary_schema` (m2-t4) — the --json-schema JSON string that constrains the closing summary.
// The report grammar out is the loop's own contract (standby-wakes.mjs's header) — this module never
// invents a status: the process's ending maps through form one's ONE table (ClassifyStepOutcome), and
// the per-request content maps from the structured summary plus the staged file the tools wrote.
//
// Isolation (§4.6, form one's §4.2 with ONE exception): the agent's own `home/` is deleted and rebuilt
// before every wake (no soul file, no settings file — the exception is NOT setting disableAllHooks: it
// would skip the hook that enforces the structured ending; nothing else loads anyway with
// --setting-sources "" and no plugins), the env is BuildStepEnv's whitelist + the model pinned to the
// agent's (coordinator effort, 取值 7), and the process carries TWO marks: STANDBY_WAKE=<id> (the boot
// sweep's finder, standby-service FindWakeMarked) and LONG_TASK_CALL=standby:<agent>:<wake_id>
// (Spawn_'s own group-stop). The wake token rides the env and ONLY the env — the mcp-config expands
// ${VARS} into the MCP server's env, never into args, which /proc shows every local user.
//
// The ending (§4.6): a budget overrun (wall clock, turns, dollars) and a missing/invalid structured
// summary are FAILURES (按失败处理 — a batched one splits, a solo one counts); an API env/quota error
// is an ABORT that pauses wakes; anything temporary aborts and retries. The service's own stop is the
// "stop" abort — its caller has already recorded the wake's abort under the same batch key, so this
// report only agrees with it.

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BuildStepEnv } from "./long-task-isolation.mjs";
import { RunStepProcess } from "./long-task-step-runner.mjs";
import { LiveAgentConfig, RunnerModelNow_ } from "./standby-paths.mjs";
import { ClassifyStepOutcome } from "./long-task-errors.mjs";
import { STANDBY_TOOLS } from "./standby-tools.mjs";
import { WriteBlob, WriteFileAtomic_ } from "./standby-blobs.mjs";
import { MEMO_MAX_CHARS } from "./standby-prompts.mjs";
import { CreateReplyStream_ } from "./standby-reply-stream.mjs";

const SERVER_NAME = "standby"; // the mcp-config's server name — the allowedTools names are built from it
const DEFAULT_SHIM = () => fileURLToPath(new URL("../standby-mcp.mjs", import.meta.url));

// The summary's read shape — the part this module consumes; m2-t4's schema is written FOR this shape:
//   {handled: [{request_id, triggers?: [trigger ids its actions cover], notes?}], memo?}
// The enforced ending lands in the result message's `structured_output` field — an object the CLI
// has already parsed (a JSON string only if a future CLI emits it that way); `result` is the closing
// TEXT, never the summary. m2-t0's real-model run pinned that split (QueryEngine writes the summary
// to structured_output at its result message): reading `result` misclassifies a correct StructuredOutput
// call as a failure. A summary that is missing, not JSON, or without the handled array is no summary
// (§4.6 缺失即失败) — the same read in scripts/standby-eval/probe.mjs checks it against reality.
function SummaryOf_(result) {
  const raw = result?.structured_output;
  let v = null;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (raw != null && typeof raw === "object") {
    v = raw;
  }
  if (v == null || !Array.isArray(v.handled)) return null;
  return v;
}

// The staged ledger the tools wrote (m2-t1): every line {at, actions?, reads?}. A line that cannot be
// read at all is the worst read there is — the wake is conservatively TAINTED (a synthetic task read),
// because the clean-wake gate must never pass on a ledger it could not read whole.
function ReadStaged_(wake_dir, now) {
  const out = { actions: [], reads: [], damaged: 0 };
  let text;
  try {
    text = readFileSync(join(wake_dir, "staged-actions.jsonl"), "utf8");
  } catch {
    return out; // no file: nothing was staged — an empty ledger is a readable one
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v = JSON.parse(line);
      if (Array.isArray(v.actions)) out.actions.push(...v.actions.filter((a) => a != null && typeof a === "object"));
      if (Array.isArray(v.reads)) out.reads.push(...v.reads.filter((a) => a != null && typeof a === "object"));
    } catch {
      out.damaged += 1;
    }
  }
  if (out.damaged > 0) out.reads.push({ tool: "task", task_id: "unreadable-staged-ledger", at: now() });
  return out;
}

/**
 * `paths`/`agent_config`/`cfg` are the agent runtime's own (the loader's rt); `wake_tokens` the same
 * guard the /_wake routes check — the coordinator MINTs the wake's token and drops it when the run
 * ends (进程结束即失效: a leftover CLI process holding a dead token is told the wake is over by the
 * shim's 401 sentence, and the boot sweep stops it anyway). `compose`/`summary_schema` are the m2-t3 /
 * m2-t4 seams above. `cli_path`/`cli_prefix` spawn the CLI (tests: node + a scripted fake);
 * `provider_env` is form one's StepProviderEnv. `base_url` is where the shim reaches THIS server's
 * /_wake routes; `node_path`/`shim_path` spawn the shim itself.
 * Returns {Run, Stop}: Run is the wakes loop's coordinator contract; Stop aborts the in-flight run
 * (the service's bounded stop, §4.14 — a no-op when nothing runs).
 */

/**
 * 求值 standby 的回调基址（spec 2026-12-10-port-busy-headless-fallback §4.2）。
 * `base_url` 可以是字符串（既有调用）或 getter —— getter 在**唤醒组装时**调用，
 * 因此端口回退（config.port 被改写为实际随机端口）后自然指向本实例，而不是
 * 「配置端口上别人的实例」。空值/非法值抛错：wiring bug 必须显性。
 *
 * @param {string | (() => string | null | undefined)} base_url
 * @returns {string}
 */
export function ResolveStandbyBaseUrl_(base_url) {
  if (typeof base_url !== "string" && typeof base_url !== "function") {
    throw new Error("standby coordinator: base_url is required");
  }
  const value = typeof base_url === "function" ? base_url() : base_url;
  if (typeof value !== "string" || value === "") {
    throw new Error("standby coordinator: base_url resolved empty at wake time");
  }
  return value;
}

export function CreateStandbyCoordinator({
  paths,
  agent_config,
  cfg,
  wake_tokens,
  compose,
  summary_schema,
  cli_path,
  cli_prefix = [],
  provider_env = () => ({}),
  base_env = process.env,
  base_url,
  run = RunStepProcess,
  now = () => new Date().toISOString(),
  node_path = process.execPath,
  shim_path = DEFAULT_SHIM(),
  platform = process.platform,
  // 可选：回复生成过程中的流式片段回调 { agent, wake_id, request_id, text, done }（text 为累计全文）。
  on_partial = null,
}) {
  // The live agent config as one getter — the loader-getter-or-value rule is LiveAgentConfig's own, and the
  // model resolution over it is RunnerModelNow_'s (standby-paths): neither is this service's to repeat.
  const Agent_ = () => LiveAgentConfig(agent_config);
  const effort = cfg.coordinator?.effort ?? "low";

  // The injected seams fail FAST, at wiring time — a missing composer or schema is a wiring bug, and
  // surfacing it as an endless run of transient aborts would only hide it (§4.13 的系统级排障).
  if (typeof compose !== "function") throw new Error("standby coordinator: compose (m2-t3) is required");
  if (typeof summary_schema !== "string" || summary_schema === "") throw new Error("standby coordinator: summary_schema (m2-t4) must be the JSON string");
  if (typeof cli_path !== "string" || cli_path === "") throw new Error("standby coordinator: cli_path is required");
  // 构造期只校验可求值来源（spec 2026-12-10 §4.2）：LoadStandby 在 listen 之前
  // 构造本 coordinator，此时配置端口可能即将被回退改写；getter 让实际值在每次
  // 唤醒组装 STANDBY_BASE_URL 时才对。
  if (typeof base_url !== "string" && typeof base_url !== "function") {
    throw new Error("standby coordinator: base_url is required");
  }
  if (typeof base_url === "string" && base_url === "") throw new Error("standby coordinator: base_url is required");

  let in_flight = null; // {abort} — the one wake this agent runs at a time (§4.5 单循环)

  // The isolated HOME, deleted and rebuilt before every wake (§4.6): config dir + tmp, no settings
  // file (the disableAllHooks exception), no soul, nothing a previous wake wrote.
  function PrepareWakeHome_() {
    rmSync(paths.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    mkdirSync(join(paths.home, "tmp"), { recursive: true });
  }

  // The report of a run that ended with a structured summary: per-request outcomes off the summary,
 // the actions and the read ledger off the staged file (the server's own truth, never the model's
  // claim), the acks lifted from the staged ack actions by the trigger's request. A request the
  // summary does not name failed (§4.6 — the loop reads a missing entry the same way); a failed
  // request's staged actions are void (its work is not the coordinator's to spend). The working notes
  // ride through for the loop's m2-t5 recording (coordinator_notes_recorded per request); the memo is
  // blobbed HERE (§4.11 今日备忘) and rides as memo_hash only.
  function Assemble_({ summary, wake_id, requests, out, staged }) {
    const rq_of_trigger = new Map();
    for (const g of requests) for (const t of g.triggers) rq_of_trigger.set(t, g.request_id);
    const handled = new Map();
    for (const row of summary.handled) {
      if (row != null && typeof row === "object" && typeof row.request_id === "string") handled.set(row.request_id, row);
    }
    const per_request = {};
    for (const g of requests) {
      const row = handled.get(g.request_id);
      if (row == null) {
        per_request[g.request_id] = { outcome: "failed", reason: "the summary did not name this request" };
        continue;
      }
      per_request[g.request_id] = {
        outcome: "committed",
        actions: staged.actions.filter((a) => a.tool !== "ack" && a.request_id === g.request_id),
        ...(Array.isArray(row.triggers) ? { referenced: row.triggers.filter((id) => typeof id === "string") } : {}),
        acks: staged.actions
          .filter((a) => a.tool === "ack" && rq_of_trigger.get(a.trigger_id) === g.request_id)
          .map((a) => ({ trigger_id: a.trigger_id, ...(a.reason != null ? { reason: a.reason } : {}) })),
        ...(typeof row.notes === "string" && row.notes.trim() !== "" ? { notes: row.notes } : {}),
      };
    }
    // 今日备忘 (§4.11 agent 级工作记忆): the summary's memo blobbed here at the policy cap — the report
    // rides the HASH only (events name hashes, blobs carry text, §4.3); the wakes loop folds it into
    // p.agent_notes via wake_finished.notes_hash.
    const memo_text = typeof summary.memo === "string" && summary.memo.trim() !== "" ? summary.memo.trim() : null;
    let memo_hash = null;
    if (memo_text != null) {
      try { memo_hash = WriteBlob(paths, memo_text.slice(0, MEMO_MAX_CHARS)); } catch { memo_hash = null; }
    }
    // The drop audit: a staged entry this report cannot consume (a non-ack naming a request the wake
    // did not carry, or an ack naming a trigger no carried request owns) would vanish from the commit
    // by construction. Count it into the report so the postmortem flags it — the staged ledger itself
    // stays on disk in the wake's directory as the evidence.
    let actions_dropped = 0;
    for (const a of staged.actions) {
      if (a?.tool === "ack") {
        if (!rq_of_trigger.has(a.trigger_id)) actions_dropped += 1;
      } else if (a?.request_id == null || per_request[a.request_id] == null) {
        actions_dropped += 1;
      }
    }
    return {
      status: "finished",
      per_request,
      reads: staged.reads,
      ...(actions_dropped > 0 ? { actions_dropped } : {}),
      ...(typeof out.cost_usd === "number" && Number.isFinite(out.cost_usd) && out.cost_usd >= 0 ? { cost_usd: out.cost_usd } : {}),
      ...(Number.isInteger(out.result?.num_turns) && out.result.num_turns >= 0 ? { rounds: out.result.num_turns } : {}),
      ...(memo_hash != null ? { memo_hash } : {}),
      ...(staged.damaged > 0 ? { staged_ledger_damaged: staged.damaged } : {}),
    };
  }

  async function Run({ wake_id, requests, budget, clean }) {
    const token = wake_tokens.Mint(wake_id);
    const ac = new AbortController();
    in_flight = { wake_id, abort: () => ac.abort() };
    try {
      const composed = compose({ wake_id, requests, clean: clean === true, now: now() });

      // The compose's memory accounting (§4.10 用到记账): the entry ids that entered the wake's user
      // message as full text — the m3-t7 "message" uses. String-only, defensive: the report is a
      // contract, and a malformed compose must not throw the wake.
      const message_uses = Array.isArray(composed?.report?.memory_used)
        ? composed.report.memory_used.filter((id) => typeof id === "string" && id !== "")
        : [];

      // m2-t3 §4.12: a real composer may triage requests (pinned over TWICE the share — sized from blob
      // METADATA, never read). Triaged requests are excluded from the spawn and carried on every return
      // as the loop's `triaged` map — the loop records them failed-with-triage and opens the triage
      // approval IMMEDIATELY (坏需求兜底不靠模型), without a model run.
      const triaged_map = {};
      for (const t of Array.isArray(composed.triage) ? composed.triage : []) {
        if (t != null && typeof t.request_id === "string") {
          triaged_map[t.request_id] = { reason: (t.reason ?? "the request's pinned content is over twice the per-request share").slice(0, 200) };
        }
      }
      const carried = requests.filter((g) => triaged_map[g.request_id] == null);

      PrepareWakeHome_();
      // 0700 like the staged-actions dir the API route creates: the wake home holds the composed system
      // prompt, the mcp-config (whose env names the wake token) and the raw stream — same blast radius as
      // the staged ledger, so same mode. Both writers set it, so the order they happen in cannot matter.
      mkdirSync(paths.wake(wake_id), { recursive: true, mode: 0o700 });
      // mkdir's mode only applies to a NEW directory — a wake reusing a dir made before this fix (or by a
      // different umask at creation) would keep its old mode. chmod makes the invariant hold on every path.
      try { chmodSync(paths.wake(wake_id), 0o700); } catch { /* platforms without modes */ }

      // The wake's own files: the system prompt (byte-stable, the cache's first segment), the
      // mcp-config (the token only as a ${VAR} inside env — never on a command line), the raw stream
      // (the crash postmortem's tail), and the compose report — 裁了什么记进 context.json (§4.12):
      // the account of the trims and the memory ids the message used.
      const prompt_file = join(paths.wake(wake_id), "system-prompt.md");
      const mcp_file = join(paths.wake(wake_id), "mcp-config.json");
      const stream_file = join(paths.wake(wake_id), "stream.jsonl");
      // 0600: these carry the composed prompt, the compose report and the mcp-config — the last names the
      // wake token (as a ${VAR} indirection, never a literal, but the file is still the operator's private
      // business). WriteFileAtomic_ lands them at a private mode under any umask.
      WriteFileAtomic_(prompt_file, composed.system_prompt, 0o600);
      if (composed.report != null) WriteFileAtomic_(join(paths.wake(wake_id), "context.json"), `${JSON.stringify(composed.report)}\n`, 0o600);
      WriteFileAtomic_(mcp_file, `${JSON.stringify({
        mcpServers: {
          [SERVER_NAME]: {
            command: node_path,
            args: [shim_path],
            env: {
              STANDBY_WAKE_TOKEN: "${STANDBY_WAKE_TOKEN}",
              STANDBY_AGENT: "${STANDBY_AGENT}",
              STANDBY_WAKE_ID: "${STANDBY_WAKE_ID}",
              STANDBY_BASE_URL: "${STANDBY_BASE_URL}",
            },
          },
        },
      }, null, 2)}\n`, 0o600);

      // §4.12 兜底不靠模型: when EVERY planned request was triaged, the wake records the triage and
      // returns without a spawn — no CLI run, no cost, the loop opens the approvals.
      if (carried.length === 0) {
        return {
          status: "finished",
          triaged: triaged_map,
          per_request: {},
          // A triaged request's blobs were never read, so a fully-triaged plan reads no memory — the
          // spread stays empty here; it keeps the report's shape uniform with the spawned path below.
          ...(message_uses.length > 0 ? { memory_used: message_uses } : {}),
        };
      }

      // §4.6's argument list, built here and NOT by BuildStepArgs (it hardcodes the permission skip the
      // coordinator must not have: --allowedTools admits ONLY the standby tools, nothing else).
      const args = [
        "-p", "--verbose", "--output-format", "stream-json",
        // 让 CLI 把模型生成（工具入参）按片吐出来，页面才能像普通会话那样边生成边显示（见 standby-reply-stream.mjs）。
        "--include-partial-messages",
        "--setting-sources", "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--system-prompt-file", prompt_file,
        "--tools", "",
        "--mcp-config", mcp_file,
        "--allowedTools", STANDBY_TOOLS.map((t) => `mcp__${SERVER_NAME}__${t.name}`).join(" "),
        "--max-turns", String(budget.max_rounds),
        "--max-budget-usd", String(budget.max_cost_usd),
        "--json-schema", summary_schema,
      ];

      // BuildStepEnv's whitelist carries none of the standby vars — they are ours and ride LAST: the
      // wake mark (the boot sweep), the token and the shim's addressing (the mcp-config's ${VARS}).
      const env = {
        ...BuildStepEnv({
          home: paths.home,
          provider_env: provider_env(),
          model: RunnerModelNow_(cfg, agent_config),
          effort,
          base_env,
          platform,
          task_id: wake_id,
          call: `standby:${Agent_().name}:${wake_id}`,
        }),
        STANDBY_WAKE: wake_id,
        STANDBY_WAKE_TOKEN: token,
        STANDBY_AGENT: Agent_().name,
        STANDBY_WAKE_ID: wake_id,
        STANDBY_BASE_URL: ResolveStandbyBaseUrl_(base_url),
      };

      // 回复流式抽取：从 stream_event 的 input_json_delta 里增量解出 reply.text / ask.question，边生成边推送；
      // 唤醒结束（成功/失败/中止）时发 done，让页面清掉流式草稿（正式回复随后由事件提交刷新出来）。
      const reply_stream = on_partial == null ? null : CreateReplyStream_((ev) => {
        const fallback_rid = carried.length === 1 ? carried[0].request_id : null;
        on_partial({
          agent: Agent_().name,
          wake_id,
          request_id: ev.request_id ?? fallback_rid,
          text: ev.text,
          done: ev.done === true,
        });
      });
      let out;
      try {
        out = await run({
          command: cli_path,
          args_prefix: cli_prefix,
          args,
          env,
          cwd: paths.home, // no repository directory: the coordinator never reads code (§4.6)
          prompt: composed.user_message,
          wall_ms: budget.wall_ms,
          stream_file,
          signal: ac.signal,
          ...(reply_stream == null ? {} : { on_event: (m) => reply_stream.OnEvent(m) }),
        });
        if (reply_stream != null) reply_stream.Finish();
      } catch (e) {
        try { reply_stream?.Finish(); } catch { /* 流式收尾失败不掩盖原始错误 */ }
        throw e;
      }

      // The service's own stop (§4.14): its caller has already recorded the abort — this report only
      // agrees, and the loop's own batch key replays to nothing.
      if (out.aborted) return { status: "aborted", class: "stop", reason: "cut short by the service's stop", triaged: triaged_map };

      const summary = SummaryOf_(out.result);
      const outcome = ClassifyStepOutcome({ ...out, usable: summary != null, now_ms: Date.parse(now()) });
      if (outcome.class === "ok") {
        return {
          ...Assemble_({ summary, wake_id, requests: carried, out, staged: ReadStaged_(paths.wake(wake_id), now) }),
          // §4.10 用到记账: the full-text ids the message used ride the report beside the staged reads
          // (Assemble_ carries those) — the loop turns both into memory_used events on the finished wake.
          ...(message_uses.length > 0 ? { memory_used: message_uses } : {}),
          triaged: triaged_map,
        };
      }
      if (outcome.class === "temporary") return { status: "aborted", class: "transient", reason: outcome.reason, triaged: triaged_map };
      if (outcome.class === "quota" || outcome.class === "env") return { status: "aborted", class: outcome.class, reason: outcome.reason, triaged: triaged_map };
      // step_budget (预算超了, §4.6 按失败处理), output (no structured summary), anything else: a failure.
      return { status: "failed", reason: outcome.reason, triaged: triaged_map };
    } finally {
      wake_tokens.Drop(wake_id); // 进程结束即失效 — the run's end is the token's end, every path
      in_flight = null;
    }
  }

  return {
    Run,
    /** The service's bounded stop (§4.14): abort the in-flight wake's process. A no-op when idle. */
    Stop() {
      in_flight?.abort();
    },
  };
}
