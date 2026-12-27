// web/server/routes/api.mjs
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { HandleProviders, HandleRelayCanonModels } from "../services/provider.mjs";
import {
  HandleAttachmentDelete,
  HandleAttachmentFile,
  HandleAttachmentsList,
  HandleUploadChunk,
  HandleUploadStatus,
  StartOrphanSweeper_,
} from "../services/attachment-upload.mjs";
import { GetAgentList, GetAgent, RefreshUserAgents, ReadAgentRaw, BuildAgentSummary } from "../services/agent-registry.mjs";
import {
  ValidateAndSanitizeSnapshot_,
  SerializeAgentForCli,
  SerializeError,
} from "../services/agent-cli-serializer.mjs";
import { ValidateWorkspace } from "../services/session-utils.mjs";
import { GetProvider, BuildProviderEnv } from "../services/provider.mjs";
import {
  RunHeadlessBlocking,
  RunHeadlessStreaming,
  CanAcceptHeadlessRun,
  IsLoopbackAddr,
} from "../services/headless-runner.mjs";
import { IsPlainObject } from "../services/ui-prefs-store.mjs";
import { Broadcast, WithRunProjection } from "../utils/broadcast.mjs";
import { MakeSessionListMessage, MakeUiPrefsChangedMessage } from "../protocol.mjs";
import { GetStructuredTapStats_ } from "../services/structured-tap.mjs";
import { ReadJsonBodyDrain } from "../utils/json-body.mjs";
import { BuildInstanceIdentity_ } from "../services/instance-identity.mjs";
import { ResolveHomeDir_ } from "../services/login-gate.mjs";

/**
 * GET /api/instance — 「我连的是谁的实例」（spec 2026-12-08-shared-node-identity-isolation §4.6）。
 * pre-auth 可达（PUBLIC_API_PATHS_ 成员）：共享机器撞端口时，用户必须在登录之前
 * 就知道对面是谁。披露面严格限定为 os_user / hostname / machine_id_prefix / version。
 */
export function HandleInstance_(ctx, req, res) {
  const identity = BuildInstanceIdentity_({
    home_dir: ResolveHomeDir_(ctx),
    version: ctx?.config?.server_version ?? null,
  });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(identity));
}

// Opaque, changes only when the serving process changes. Never public.
const restart_instance_id_ = randomUUID();

export function RegisterApiRoutes(router, ctx) {
  router.get("/api/instance", (req, res) => HandleInstance_(ctx, req, res));
  router.get("/api/relay/canon/models", (req, res) => HandleRelayCanonModels(ctx, req, res));
  router.get("/api/providers", (req, res) => HandleProviders(ctx, req, res));

  // --- Sessions (issue #41: portal node-view authoritative session list) ---
  //
  // GET /api/sessions — this NODE's authoritative session list, HTTP family
  // (pulled through the /node/<id>/api/* transparent proxy by the portal's
  // node-view-consumer). Data source + element shape are CONSTRUCTIVELY the
  // same as the local WS on-connect session-list (ws/connection.mjs): the
  // same session_store.List() query, the same WithRunProjection projection,
  // the same MakeSessionListMessage builder — only the envelope differs
  // ({sessions:[...]} instead of {type:"session-list", sessions:[...]}).
  // Constructive sameness is the whole point (spec 2026-10-26 §3.1): the
  // portal view converges to this node's truth — full history incl. stopped
  // sessions, real statuses — instead of an event-fold guess. Loopback trust
  // + auth behavior identical to the /api/agents family (the node-api proxy
  // reaches this loopback; no new gate).
  router.get("/api/sessions", (req, res) => {
    try {
      const msg = MakeSessionListMessage(
        ctx.session_store.List().map((s) => WithRunProjection(ctx, s.id, s)),
        ctx.config,
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ sessions: msg.sessions }));
    } catch (err) {
      console.error("[server] GET /api/sessions error:", err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to list sessions" }));
    }
  });


  router.post("/api/upload/chunk", (req, res) => HandleUploadChunk(ctx, req, res));
  router.get("/api/upload/status", (req, res) => HandleUploadStatus(ctx, req, res));
  router.get("/api/attachments", (req, res) => HandleAttachmentsList(ctx, req, res));
  router.get("/api/attachments/file", (req, res) => HandleAttachmentFile(ctx, req, res));
  router.post("/api/attachments/delete", (req, res) => HandleAttachmentDelete(ctx, req, res));

  // --- Agent routes ---

  router.get("/api/agents", (req, res) => {
    try {
      const workspace = ValidateWorkspace(ctx,req.query.workspace);
      // Step B2 fix-up — body / allowed_tools / disallowed_tools must travel
      // with each AgentSummary so the client can stash a real cache snapshot
      // (spec §8.3 tier-3). Without these the projector ships body=""
      // and ValidateAndSanitizeSnapshot_ rejects the snapshot, breaking
      // cache rescue end-to-end.  source / custom_instructions stay
      // server-internal — they aren't needed by the CLI handoff and would
      // bloat the wire for no gain.
      //
      // Projection extracted to BuildAgentSummary helper (agent-registry.mjs),
      // shared with list-agents RPC handler (relay-machine-client.mjs) to
      // avoid drift between the two paths (spec §3.3).
      const agents = GetAgentList(ctx, workspace).map(BuildAgentSummary);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ agents }));
    } catch (err) {
      console.error("[server] GET /api/agents error:", err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to list agents" }));
    }
  });

  router.get("/api/agent-detail", (req, res) => {
    try {
      const { name, workspace } = req.query;
      if (!name) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "name parameter required" }));
        return;
      }
      const agent = GetAgent(ctx, name, ValidateWorkspace(ctx,workspace));
      if (!agent) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Agent "${name}" not found` }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ agent }));
    } catch (err) {
      console.error("[server] GET /api/agent-detail error:", err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to load agent detail" }));
    }
  });

  // Returns the raw .md source content for an agent (frontmatter + body,
  // verbatim). Powers the sidebar "👁 preview" button — read-only, no
  // editing in v1. 404 covers both "name not in cache" and "source file
  // missing on disk" so the client can render a single not-found state.
  router.get("/api/agent-file", (req, res) => {
    try {
      const { name, workspace } = req.query;
      if (!name) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "name parameter required" }));
        return;
      }
      const result = ReadAgentRaw(ctx, name, ValidateWorkspace(ctx, workspace));
      if (!result) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Agent "${name}" not found or source file missing` }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (err) {
      console.error("[server] GET /api/agent-file error:", err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to read agent file" }));
    }
  });

  router.post("/api/agents/refresh", (req, res) => {
    try {
      const count = RefreshUserAgents(ctx);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, count }));
    } catch (err) {
      console.error("[server] POST /api/agents/refresh error:", err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to refresh agents" }));
    }
  });

  // --- UI prefs routes ---

  router.get("/api/ui-prefs", (req, res) => {
    if (!ctx.ui_prefs) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "ui-prefs not ready" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(ctx.ui_prefs.Get()));
  });

  router.post("/api/ui-prefs", (req, res) => {
    if (!ctx.ui_prefs) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "ui-prefs not ready" }));
      return;
    }
    ReadJsonBodyDrain(req, res, 16_000, (payload) => {
      if (!IsPlainObject(payload)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Body must be an object" }));
        return;
      }
      ctx.ui_prefs.Update(payload);
      const snapshot = ctx.ui_prefs.Get();
      // Broadcast so any other open tabs see the change immediately.
      Broadcast(ctx, MakeUiPrefsChangedMessage(snapshot));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(snapshot));
    });
  });

  // --- Health (spec 2026-06-08 §12.1) ---
  // Surfaces fail-CLOSED state of the agent-busy scanner so ops can detect a
  // stuck subagent guard (which would silently jam auto-install) without
  // scraping the server log. The operational payload is authed/loopback only
  // (spec 2026-10-21 cookie login gate §5 #16): anonymous gets `{ok:true}` —
  // and, symmetrically, a bare `{ok:false}` on the shutting_down 503.
  router.get("/api/health", (req, res) => {
    const anonymous = req.gate_auth?.mode === "anonymous";
    // 旧实例 SIGTERM 后 RegisterShutdown 是 async,清理 timers/scanners/watchers
    // + PreExitDrain + KillAll 耗时几秒。这段时间旧实例还在跑但处于
    // shutting_down 状态,如果不区分,前端 poll /api/health 拿到 200 会误判
    // "重启完成"(consecutive_ok=2 都来自旧实例 lingering),实际新实例没起。
    // 返回 503 让前端能区分"旧实例 draining"vs"新实例就绪"。Body 也按 gate
    // 分形:anonymous 只看 {ok:false},shutting_down 是 operational 字段,同
    // 200 路径一样只给 authed/loopback;Retry-After 不受影响。
    if (ctx.shutting_down) {
      res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "2" });
      res.end(JSON.stringify(anonymous ? { ok: false } : { ok: false, shutting_down: true }));
      return;
    }
    // Anonymous (non-loopback, no valid gate cookie) sees liveness ONLY —
    // spec §5 #16 / G1 zero info leak. Authed/loopback keeps the operational
    // payload (scanner_disabled).
    res.writeHead(200, { "Content-Type": "application/json" });
    const payload = anonymous ? { ok: true } : BuildHealthPayload_(ctx);
    if (!anonymous && req.url === "/api/health?instance=1") payload.instance_id = restart_instance_id_;
    res.end(JSON.stringify(payload));
  });

  // --- Busy (spec 2026-06-11 autoupdate wait-for-idle §t-2) ---
  // Backs install.sh wait_for_idle(): polls this endpoint and blocks the
  // destructive stop step until busy stays false for ≥ min_quiet_secs.
  // Fail-CLOSED early-boot fallback: if the installer isn't wired into ctx
  // yet (auto_updater.installer === undefined), report busy:true so callers
  // never tear down the server while the truth-source is missing.
  router.get("/api/busy", (req, res) => {
    let payload;
    try {
      const describe = ctx.auto_updater?.installer?.DescribeBusy_;
      payload = describe ? describe() : BuildBusyFallbackPayload_();
    } catch (err) {
      console.warn(`[server] /api/busy failed: ${err.message}`);
      payload = BuildBusyFallbackPayload_();
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });

  // --- Restart (loopback-only, self-SIGTERM) ---
  // Triggers RegisterShutdown's full Shutdown() path (KillAll + scanner
  // cleanup + PreExitDrain) by sending SIGTERM to self after the response
  // flushes. Process manager (LaunchAgent KeepAlive / systemd Restart=always
  // / start.sh bash supervisor) relaunches the new instance.
  router.post("/api/restart", async (req, res) => {
    const remote = req.socket.remoteAddress;
    if (!IsLoopbackAddr(remote)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden: restart is loopback-only" }));
      return;
    }
    if (ctx.shutting_down) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "server shutting down" }));
      return;
    }
    // Audit: record the local identity from the relay device credential store
    // (the only identity surface post-canon). Best-effort — a read failure
    // must not block the restart.
    let who = "unknown";
    try {
      const { readFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const home = ctx.config?.effective_home || ctx.config?.canonical_home;
      if (home) {
        const raw = readFileSync(join(home, ".sessionDae", "relay-device.json"), "utf8");
        const email = JSON.parse(raw)?.user?.email;
        if (typeof email === "string" && email) who = email;
      }
    } catch { /* best-effort audit; don't block restart */ }
    console.log(`[restart] triggered by ${who} from ${remote}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.on("finish", () => {
      setTimeout(() => process.kill(process.pid, "SIGTERM"), 100);
    });
    res.end(JSON.stringify({ ok: true, instance_id: restart_instance_id_ }));
  });

  // --- Headless API ---

  router.post("/api/run", (req, res) => HandleRunRequest_(ctx, req, res));

  // t-8(spec 2026-09-23 §4.2「服务启动一次」):附件 orphan 清扫在路由
  // 注册入口(启动链路必经点,index.mjs 保持零改动)armed。StartOrphanSweeper_
  // 自带 WeakMap 幂等守卫(同一 ctx 二次启动 no-op),立即扫一遍 + 每 10min
  // 周期 + unref 不阻止进程退出。能力门沿用本文件的 ui-prefs 503 / busy
  // fallback 同款 idiom:测试 fixture 常以最小 ctx 调 RegisterApiRoutes(不
  // 带 data_dir),此时附件子系统整体不可用,清扫不 arm(生产 ctx 由
  // LoadConfig 在注册前完整装配,data_dir 恒存在,门永不生效)。
  if (ctx.config?.data_dir) StartOrphanSweeper_(ctx);
}

// ---- Health payload helper (exported for tests) ----

export function BuildHealthPayload_(ctx) {
  const payload = {
    ok: true,
    scanner_disabled: ctx?.agent_busy_scanner?.disabled_ === true,
  };
  // issue #84: 分片解析健康度(按需附加 —— 无活跃结构化会话时不出现该键,
  // 保持既有 /api/health 响应形不变)。
  const tap_stats = GetStructuredTapStats_(ctx);
  if (tap_stats) payload.structured_shards = tap_stats;
  return payload;
}

// ---- Busy fallback payload (exported for tests + /api/busy route) ----
//
// Returned when ctx.auto_updater.installer is not yet wired (early boot) or
// when DescribeBusy_() throws. Fail-CLOSED: busy=true, last_activity_ts=now
// so install.sh wait_for_idle() keeps waiting instead of green-lighting a
// destructive stop while truth is unavailable. min_quiet_secs mirrors the
// installer's STICKY_RUNNING_MS / 1000.
export function BuildBusyFallbackPayload_() {
  return {
    busy: true,
    gates: {
      team_active: false,
      headless_active: false,
      long_task_active: false,
      pty_running: false,
      subagent_active: false,
    },
    scanner_disabled: false,
    min_quiet_secs: 60,
    last_activity_ts: Date.now(),
  };
}

// ---- Headless API helper ----

const HEADLESS_MAX_BODY = 1_048_576;            // 1 MB
const HEADLESS_PROMPT_MAX_BYTES = 200_000;      // 200 KB
const HEADLESS_TIMEOUT_DEFAULT = 300_000;       // 5 min
const HEADLESS_TIMEOUT_MIN = 1_000;             // 1 sec
const HEADLESS_TIMEOUT_MAX = 1_800_000;         // 30 min
const HEADLESS_RETRY_AFTER_SECONDS = 5;
const HEADLESS_PER_IP_LIMIT = Math.max(
  1,
  parseInt(process.env.HEADLESS_PER_IP_LIMIT || "2", 10) || 2,
);

function HandleRunRequest_(ctx, req, res) {
  // 1. Loopback enforcement.
  const peer = req.socket.remoteAddress;
  const allow_lan = process.env.SESSIONDAE_HEADLESS_ALLOW_LAN === "1";
  if (!allow_lan && !IsLoopbackAddr(peer)) {
    console.warn(`[server] /api/run rejected non-loopback peer: ${peer}`);
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "loopback only" }));
    return;
  }

  // 2. Shutdown check.
  if (ctx.shutting_down) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "server shutting down" }));
    return;
  }

  // 3. Body read with cap.
  ReadJsonBodyDrain(req, res, HEADLESS_MAX_BODY, (payload) => {
    HandleRunBody_(ctx, req, res, payload);
  });
}

function HandleRunBody_(ctx, req, res, payload) {
  // 4. Validate.
  const err = ValidatePayload_(ctx, payload);
  if (err) {
    res.writeHead(err.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
    return;
  }

  // 5. Resolve workspace.
  const workspace = ValidateWorkspace(ctx, payload.workspace);
  if (!workspace) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid workspace" }));
    return;
  }

  // 6. Providers must be initialized.
  if (!ctx.providers || ctx.providers.length === 0) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "providers initializing" }));
    return;
  }

  let provider;
  if (payload.provider) {
    provider = ctx.providers.find((p) => p.id === payload.provider);
    if (!provider) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unknown provider" }));
      return;
    }
  } else {
    provider = GetProvider(ctx, null);
  }

  // 7. CLI binary present?
  const cli_path = ctx.config.cli_path;
  if (!cli_path) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "CLI binary not available" }));
    return;
  }

  // 8. Agent validation (if provided).
  // Step B1 / SB1.10 — three resolution paths for headless runs:
  //   (a) caller passes both `agent` + `agent_def`  → validate inline def,
  //       serialize, ship via --agents JSON. Hard 400 on malformed def.
  //   (b) caller passes only `agent`               → registry GetAgent miss
  //       returns 400 fail-fast. NO silent --agent fallback (would let an
  //       unregistered name escape into the CLI).
  //   (c) caller omits `agent`                      → no agent path; CLI
  //       runs with default model only.
  // agent_def WITHOUT agent name is malformed (CLI needs both to register).
  let resolved_agent_def_json = null;
  if (payload.agent_def != null && !payload.agent) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "agent_def requires agent name" }));
    return;
  }
  if (payload.agent) {
    if (payload.agent_def != null) {
      const sanitized = ValidateAndSanitizeSnapshot_(payload.agent_def);
      if (!sanitized) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "agent_def malformed or exceeds size caps" }));
        return;
      }
      try {
        resolved_agent_def_json = SerializeAgentForCli(
          { ...sanitized, name: payload.agent },
        );
        console.log(`[agent-serialize] success name=${payload.agent} via=headless-inline`);
      } catch (e) {
        const code = (e instanceof SerializeError) ? e.code : "SERIALIZE_FAIL";
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `agent_def serialize failed: ${code}` }));
        return;
      }
    } else {
      // No inline def — registry lookup must hit (no silent fallback).
      const agent = GetAgent(ctx, payload.agent, workspace)
                 ?? GetAgent(ctx, payload.agent, "");
      if (!agent) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Agent '${payload.agent}' not found` }));
        return;
      }
      try {
        resolved_agent_def_json = SerializeAgentForCli(
          { ...agent, name: payload.agent },
        );
        console.log(`[agent-serialize] success name=${payload.agent} via=headless-registry`);
      } catch (e) {
        // Registry def serialize failure is also a hard 400 — better than
        // silently falling back to --agent (which would let CLI re-resolve
        // and possibly hit a different / stale def on disk).
        const code = (e instanceof SerializeError) ? e.code : "SERIALIZE_FAIL";
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `agent serialize failed: ${code}` }));
        return;
      }
    }
  }

  // 9. Concurrency cap.
  if (!CanAcceptHeadlessRun(ctx)) {
    res.writeHead(429, {
      "Content-Type": "application/json",
      "Retry-After": String(HEADLESS_RETRY_AFTER_SECONDS),
    });
    res.end(JSON.stringify({
      error: "busy",
      retry_after_seconds: HEADLESS_RETRY_AFTER_SECONDS,
    }));
    return;
  }

  // 9.5. Per-IP cap when LAN access is enabled. The global cap protects the
  // host from runaway load, but a single rogue LAN client could still claim
  // all slots; this cap keeps any one peer from starving others. Loopback
  // bypasses (local UI / scripts on the same box are trusted).
  const peer_ip = req.socket.remoteAddress;
  const allow_lan = process.env.SESSIONDAE_HEADLESS_ALLOW_LAN === "1";
  if (allow_lan && peer_ip && !IsLoopbackAddr(peer_ip)) {
    if (!ctx.headless_per_ip) ctx.headless_per_ip = new Map();
    const used = ctx.headless_per_ip.get(peer_ip) || 0;
    if (used >= HEADLESS_PER_IP_LIMIT) {
      res.writeHead(429, {
        "Content-Type": "application/json",
        "Retry-After": String(HEADLESS_RETRY_AFTER_SECONDS),
      });
      res.end(JSON.stringify({
        error: "busy_per_ip",
        retry_after_seconds: HEADLESS_RETRY_AFTER_SECONDS,
        limit: HEADLESS_PER_IP_LIMIT,
      }));
      return;
    }
    ctx.headless_per_ip.set(peer_ip, used + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = (ctx.headless_per_ip.get(peer_ip) || 0) - 1;
      if (n <= 0) ctx.headless_per_ip.delete(peer_ip);
      else ctx.headless_per_ip.set(peer_ip, n);
    };
    // Decrement when the response is done OR the client disconnects.
    res.on("close", release);
  }

  // 10. Build opts and branch.
  const provider_env = BuildProviderEnv(ctx, provider);
  const opts = {
    prompt: payload.prompt,
    workspace,
    model: payload.model || null,
    agent: payload.agent || null,
    agent_def_json: resolved_agent_def_json,
    provider_env,
    stream: !!payload.stream,
    timeout_ms: ClampTimeout_(payload.timeout_ms),
    max_turns: payload.max_turns != null ? payload.max_turns : null,
    max_budget_usd: payload.max_budget_usd != null ? payload.max_budget_usd : null,
    bypass_permissions: !!payload.bypass_permissions,
  };

  if (opts.stream) {
    HandleStreamingResponse_(ctx, req, res, opts);
  } else {
    HandleBlockingResponse_(ctx, res, opts);
  }
}

function ValidatePayload_(_ctx, payload) {
  if (!payload || typeof payload !== "object") {
    return { status: 400, message: "Body must be a JSON object" };
  }
  if (typeof payload.prompt !== "string" || payload.prompt.length === 0) {
    return { status: 400, message: "prompt and workspace required" };
  }
  if (Buffer.byteLength(payload.prompt, "utf-8") > HEADLESS_PROMPT_MAX_BYTES) {
    return { status: 400, message: "prompt too long" };
  }
  if (typeof payload.workspace !== "string" || payload.workspace.length === 0) {
    return { status: 400, message: "prompt and workspace required" };
  }
  if (payload.model && payload.agent) {
    return { status: 400, message: "model and agent are mutually exclusive" };
  }
  if (payload.model != null && typeof payload.model !== "string") {
    return { status: 400, message: "model must be a string" };
  }
  if (payload.agent != null && typeof payload.agent !== "string") {
    return { status: 400, message: "agent must be a string" };
  }
  // Step B1 / SB1.10 — agent_def is optional inline injection. Shape is
  // checked deeply by ValidateAndSanitizeSnapshot_ later; here we only
  // gate on type so malformed bodies short-circuit before workspace
  // resolution.
  if (payload.agent_def != null
      && (typeof payload.agent_def !== "object"
          || Array.isArray(payload.agent_def))) {
    return { status: 400, message: "agent_def must be an object" };
  }
  if (payload.provider != null && typeof payload.provider !== "string") {
    return { status: 400, message: "provider must be a string" };
  }
  if (payload.max_turns != null && (!Number.isInteger(payload.max_turns) || payload.max_turns <= 0)) {
    return { status: 400, message: "max_turns must be a positive integer" };
  }
  if (payload.max_budget_usd != null && (typeof payload.max_budget_usd !== "number" || payload.max_budget_usd <= 0)) {
    return { status: 400, message: "max_budget_usd must be a positive number" };
  }
  if (payload.timeout_ms != null && (!Number.isInteger(payload.timeout_ms) || payload.timeout_ms <= 0)) {
    return { status: 400, message: "timeout_ms must be a positive integer" };
  }
  return null;
}

function ClampTimeout_(value) {
  const v = (value != null && Number.isInteger(value)) ? value : HEADLESS_TIMEOUT_DEFAULT;
  return Math.min(HEADLESS_TIMEOUT_MAX, Math.max(HEADLESS_TIMEOUT_MIN, v));
}

async function HandleBlockingResponse_(ctx, res, opts) {
  try {
    const result = await RunHeadlessBlocking(ctx, opts);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result));
  } catch (err) {
    console.error("[server] /api/run blocking error:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "internal error" }));
    }
  }
}

function HandleStreamingResponse_(ctx, req, res, opts) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const heartbeat = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { /* ignore */ }
  }, 15_000);
  heartbeat.unref();

  let closed = false;
  let handle = null;

  function WriteEvent_(event, data) {
    if (closed) return;
    // SSE field values must not contain raw CR or LF. We split on LF and
    // strip trailing CR so a single payload becomes multiple `data:` lines,
    // preserved by the client as a single message body with `\n` between.
    const safe_data = String(data).replace(/\r/g, "");
    const data_lines = safe_data.split("\n").map((l) => `data: ${l}`).join("\n");
    try { res.write(`event: ${event}\n${data_lines}\n\n`); } catch { /* ignore */ }
  }

  handle = RunHeadlessStreaming(ctx, opts,
    (line) => WriteEvent_("chunk", line),
    (summary) => {
      clearInterval(heartbeat);
      WriteEvent_("done", JSON.stringify(summary));
      if (!closed) {
        closed = true;
        try { res.end(); } catch { /* ignore */ }
      }
    },
    (error_payload) => {
      clearInterval(heartbeat);
      WriteEvent_("error", JSON.stringify(error_payload));
      if (!closed) {
        closed = true;
        try { res.end(); } catch { /* ignore */ }
      }
    },
  );

  // Detect client disconnect via response stream. Note: req.on("close") fires
  // on Node 22 when the request body finishes reading, which is too eager —
  // res.on("close") only fires when the underlying socket actually closes
  // (client gone away) or when we call res.end() ourselves.
  res.on("close", () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    if (handle && typeof handle.cancel === "function") {
      try { handle.cancel(); } catch { /* ignore */ }
    }
    try { res.end(); } catch { /* already closed */ }
  });
}

