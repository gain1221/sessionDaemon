// web/server/index.mjs

/**
 * sessionDae — Multi-session server.
 * Usage: node web/server/index.mjs
 *
 * Startup orchestration only — all logic lives in extracted modules.
 */

import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

import { PrepareRuntimeBeforeStores } from "./services/startup-roots.mjs";
import { PrepareSkillsDir_ } from "./services/skills.mjs";
import { StartLoopStallWatchdog, LOOP_STALL_TICK_MS, LOOP_STALL_WARN_MS } from "./services/loop-stall.mjs";
import { ReadOrCreateLocalToken_ } from "./services/local-token.mjs";
import { AttachListenErrorHandler_, FindFreePort_, ShouldStartRelay_ } from "./services/listen-error.mjs";
import { ListenWithFallback_ } from "./services/listen-fallback.mjs";
import { AcquireInstanceLocks_ } from "./services/data-dir-lock.mjs";
import { WriteServerPortFile_ } from "./services/server-port-file.mjs";
import { ReadIdentity_ } from "./services/machine-identity.mjs";
import { VerifyDeviceCredentialBinding_, RelayIdentityFingerprint_ } from "./services/device-credential-binding.mjs";
import { CreateRelaySubsystemStarter_ } from "./services/relay-subsystem-starter.mjs";
import { NewRelayLinkSupervisor } from "./services/relay-link-supervisor.mjs";
import { SetLinkVersion } from "./services/link-metrics.mjs";
import { StartRelayWatchdog_ } from "./services/relay-watchdog.mjs";
import { StartLinkDiag_ } from "./services/link-diag.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./services/relay-device-flow.mjs";
import { ResolveBindHost_ } from "./services/bind-host.mjs";
import { AppContext } from "./context.mjs";
import { SessionStore } from "./session-store.mjs";
import { PtyManager } from "./pty-manager.mjs";
import { SessionStorage } from "./services/session-storage.mjs";
import { StructuredStorage } from "./services/structured-storage.mjs";
import { CreateSessionDb_, SpawnBootMigrations_ } from "./services/session-db.mjs";
import { StartSessionArchive_ } from "./services/session-archive.mjs";
import { Reconcile } from "./services/session-reconciler.mjs";
import { MigrateLegacyScrollback } from "./services/session-migration.mjs";
import { CleanupSessionDirTmpDebris_ } from "./services/tmp-debris-cleanup.mjs";
import { PtyParser } from "./pty-parser.mjs";
import { TokenLedger } from "./services/token-ledger.mjs";
import { HistoryScanner } from "./history-scanner.mjs";
import { CreateHttpRouter } from "./startup/http-routes.mjs";
import { CreateGatedHttpHandler, CreateGatedWebSocketServer } from "./startup/http-server.mjs";
import { LogServerVersion, LogStartupSummary } from "./startup/logging.mjs";
import { SetupWebSocket } from "./ws/connection.mjs";
import { NewNodeReplayState } from "./services/node-replay-state.mjs";
import { RegisterShutdown } from "./shutdown.mjs";
import { InitProviders, LoadModelsCache, PreloadAllProviderModels, StartRelayModelsBackgroundRefresh, FetchModelsForLocalProvider, MakeProviderListPayload, SaveModelsCache } from "./services/provider.mjs";
import { CreateLocalConfigService, MaskKey_ } from "./services/local-config.mjs";
import { SyncPiModels_ } from "./services/pi-models-sync.mjs";
import { RefreshUserAgents } from "./services/agent-registry.mjs";
import { AgentWatcher } from "./services/agent-watcher.mjs";
import { TeamStore } from "./services/team-store.mjs";
import { TeamWatcher } from "./services/team-watcher.mjs";
import { TeamLifecycle } from "./services/team-lifecycle.mjs";
import { TeamStaleScanner } from "./services/team-stale-scanner.mjs";
import { MakeTeamPtySpawner } from "./services/team-spawner.mjs";
import { CreateGoalService } from "./services/goal-service.mjs";
import { CreateDispatchRegistry } from "./services/dispatch-registry.mjs";
import { SpawnSessionForRpc } from "./services/rpc-spawn.mjs";
import { EnsureUsableProcessCwd_ } from "./services/cwd-guard.mjs";

import { AutoUpdateDisabled_, CreateAutoUpdater } from "./services/auto-update-client.mjs";
import { CreateInstaller } from "./services/auto-update-installer.mjs";
import { ResolveServerBuild_, ResolveServerVersion_ } from "./services/server-version.mjs";
import { CollectBootRespawnEntries_, PartitionBootRespawn_ } from "./services/pending-respawn.mjs";
import { IsLiveSessionStatus_ } from "./services/session-status.mjs";
import { Broadcast } from "./utils/broadcast.mjs";
import { MakeStatusMessage } from "./protocol.mjs";
import { ComputeServerBuildId_ } from "./services/server-build-id.mjs";

import { CreateAgentBusyScanner } from "./services/agent-busy-scanner.mjs";
import { CreateSessionStateScanner } from "./services/session-state-scanner.mjs";
import { CreateSessionWatchdog } from "./services/session-watchdog.mjs";
import { CreateSubmitVerification } from "./services/submit-verification.mjs";
import { CreateSubmitSerial_ } from "./services/pty-submit.mjs";
import { CreateIdleSuspendService, KeepActiveFloor_ } from "./services/idle-suspend.mjs";
import { CreateWakeSubmitService } from "./services/wake-submit.mjs";
import { DeliverInputSubmit_ } from "./ws/input-handlers.mjs";
import { UiPrefsStore } from "./services/ui-prefs-store.mjs";
import { WheelDebugLogger } from "./services/wheel-debug-logger.mjs";
import { TranscriptMirror } from "./services/transcript-mirror.mjs";
import { LazyRespawn, RespawnEligible_ } from "./services/session-utils.mjs";
import { ClearWslLeftoverAsync } from "./services/session-isolation.mjs";
import { RespawnSession_ } from "./services/session-respawn.mjs";
import { HandlePtyData, HandlePtyExit } from "./services/pty-lifecycle.mjs";
import { CleanupOrphanTrampolineDirs_, CleanupResidualSystemdHandoff_ } from "./services/orphan-trampoline-gc.mjs";
import { EnsureAutostartRegistration_ } from "./services/autostart-selfcheck.mjs";
import { HandleVersionHelpArg_ } from "./services/cli-args.mjs";
import {
  ResolveCliCaps_,
  ResolvePiCaps_,
  InvalidateCliCaps_,
  InvalidatePiCaps_,
} from "./services/cli-capability.mjs";
import { StartCapsRetry_ } from "./services/caps-retry.mjs";
import { CreateProcessJanitor } from "./services/process-janitor.mjs";
import { LoadLongTasks } from "./services/long-task-loader.mjs";
import { LoadStandby } from "./services/standby-loader.mjs";
import { StartPetResident } from "./services/standby-pet.mjs";
// cross-node-access (m2-t9): node-view boot wiring. Static imports are fine —
// these are ESM .mjs modules with no native deps. InstallNodeMirrorTap_ must
// run after ctx.machine_client exists (it duck-types PublishNodeEvent); the
// others are independent. HandleNodeWsConnection is invoked via
// ctx.node_ws_handler from ws/connection.mjs on /node/<id>/ws upgrades.
import { InstallNodeMirrorTap_ } from "./services/node-mirror.mjs";
import { NewNodeViewConsumer } from "./services/node-view-consumer.mjs";
import { NewVirtualConnectionManager_ } from "./ws/node-input-bridge.mjs";
import { HandleNodeWsConnection } from "./routes/node-handlers.mjs";
import { FormatNetError_, NewThrottledLog_ } from "./utils/net-error-log.mjs";

// issue #90: 60s config-broker 轮询在 relay 不可达期间每跳一条 poll error
// （一周 763 行 fetch failed），按 key 墙钟限频聚合。
const net_warn_ = NewThrottledLog_();

// --- Top-level argv guard (must run BEFORE any startup logic) ---
// Short-circuit --version/--help so they print and exit instead of booting
// the whole server (and clashing with an already-running instance's port).
// Runs after imports but before PrepareRuntimeBeforeStores touches process.env.
{
  const _arg = HandleVersionHelpArg_();
  if (_arg.handled) {
    const _out = process[_arg.stream === "stderr" ? "stderr" : "stdout"];
    _out.write(_arg.output + "\n");
    process.exit(_arg.exitCode);
  }
}

// --- Config (must be first — sets process.env) ---
// 顶层 await（spec 2026-12-15 §2.5 boot 顺序）：settings 迁移必须跑完才能往下走，
// 更不能在 http_server.listen() 之后补 —— 否则首个会话 spawn 时可能读到半迁移的
// settings.json。迁移内部只 await 锁/重试退避，不阻塞事件循环。
const { config, adoption } = await PrepareRuntimeBeforeStores({ home_dir: homedir() });

// 应用自有技能目录（~/.sessionDae/skills，兼容 Claude skill 的 SKILL.md 格式）。
try {
  const skills_info = PrepareSkillsDir_(config);
  config.skills_dir = skills_info.skills_dir;
  const names = skills_info.skills.map((s) => s.name);
  console.log(`[server] Skills: ${names.length} skill(s) from ${skills_info.skills_dir}${names.length > 0 ? ` (${names.join(", ")})` : ""}`);
} catch (err) {
  console.warn(`[server] Skills setup failed: ${err?.message || err}`);
}
config.legacy_projects_roots = adoption.legacy_projects_roots || [];
config.legacy_data_dirs = adoption.legacy_data_dirs || [];
config.legacy_teams_roots = adoption.legacy_teams_roots || [];

// --- Process cwd guard（2026-11-12 自动更新删除 cwd 事故）---
// 自动更新从解压临时目录启动服务，目录随后被清理；Linux 下坏 cwd 会让所有
// 未显式 cwd 的 spawn（capability probe 等）直接 ENOENT。启动即自愈到
// home_dir，永不抛；start.sh 的 cd 修复是根因层，这里是任意启动路径的兜底。
EnsureUsableProcessCwd_(config.home_dir);

// 一个数据目录只对应一个实例（目标架构 5.8 规则 1）。必须先于任何存储的打开：
// 第二个实例一旦走到下面的启动清理，就会把第一个实例的活跃会话全部标记为 stopped。
const data_dir_lock = await AcquireInstanceLocks_({ home_dir: config.effective_home, data_dir: config.data_dir });
if (!data_dir_lock.ok) {
  console.error(
    `[server] FATAL: 数据目录已被另一个实例占用（pid ${data_dir_lock.holder?.pid ?? "?"}` +
    `@${data_dir_lock.holder?.host ?? "?"}，启动于 ${data_dir_lock.holder?.ts ? new Date(data_dir_lock.holder.ts).toISOString() : "未知"}）。` +
    "同一数据目录只能运行一个实例；确认那个实例已停止后再启动。确定要并行运行时设置 SESSIONDAE_DATA_DIR_LOCK=0。",
  );
  process.exit(1);
}
if (data_dir_lock.error) {
  console.warn(`[server] 数据目录锁未生效（${data_dir_lock.error}），本实例不受单实例保护`);
}

// --- Event-loop stall watchdog (2026-11-08 session-dispatch freeze) ---
// 启动前段是同步重活(settings/env 加载、历史扫描前的准备、首次 listen 前
// 的模块初始化),在 config 之后立刻起看门狗会把启动耗时误报成 stall。
// 因此在 listen 回调里(服务已可接受连接)再启动;单线程事件循环一旦被同步
// 长操作阻塞,所有会话/HTTP/WS 会一起冻结且进程不崩 —— 恢复后这里打一行
// `[loop-stall] ... ~Nms`。自身开销仅一个 unref 的 1s 定时器。
// SESSIONDAE_LOOP_TRACE=0 只关 mark,不关 stall 告警。见 services/loop-stall.mjs。

// Relay device auth is the only auth path. Delete any leftover legacy Canon
// login file (~/.canon/auth.json) on boot so nothing can read it back as an
// identity. Best-effort: absent file is the normal case.
try {
  rmSync(join(config.canonical_home, ".canon", "auth.json"), { force: true });
} catch (err) {
  console.warn(`[server] Failed to remove legacy Canon login state: ${err.message}`);
}

// --- Core services ---
const session_store = new SessionStore(config.data_dir, {
  legacy_data_dirs: config.legacy_data_dirs,
});
// Pass the full backend→binary map so Spawn can pick the right CLI per
// session.cli_backend_id (sessionDae default, pi second backend). The ctor
// still accepts a bare sessionDae string for back-compat, but only the map
// ctx_ref is set after ctx is constructed below; the session_sync_factory
// closure reads it lazily so PtyManager can be constructed with the factory
// up front (avoids leaky private-field assignment after construction).
let ctx_ref = null;
const pty_manager = new PtyManager(config.cli_paths, {
  canonical_home: config.canonical_home,
  factory_workspace_cwd: config.factory_workspace_cwd,
  disable_mouse: config.disable_mouse,
  models_cache_path: config.models_cache_path,
  // Each Spawn attaches a per-session handle that streams PTY output to
  // relay-server and accepts control input (new-message) from web/mobile.
  // Multiplex (t-7): the handle is created by machine_client.RegisterSession
  // on the same machine socket — no separate SessionSyncClient. Disabled via
  // env flag. Closure reads ctx_ref lazily (machine_client starts after
  // http_server.listen, so first-spawn-after-boot may still see null —
  // pty-manager tolerates a null return from the factory).
  session_sync_factory: (process.env.SESSIONDAE_RELAY_DISABLED === "1") ? null : ((session_id, opts) => {
    const mc = ctx_ref?.machine_client;
    if (!mc) return null;
    try {
      return mc.RegisterSession(session_id, {
        cwd: opts.workspace || opts.add_dir_workspace,
        features: opts.features,
      });
    } catch (e) {
      console.warn(`[server] session-sync factory error for ${session_id}:`, e?.message);
      return null;
    }
  }),
});
// SessionStorage is the sole on-disk sink for raw PTY bytes; the boot
// migration below populates raw.log for any sessions still on the legacy
// scrollback path.
const session_storage = new SessionStorage(config.data_dir);
// Inject storage into session_store so SessionStore.Delete tears down the
// per-session storage file synchronously before dropping the record.
// Resolves spec §4.6 circular-dep concern via setter (no constructor change).
session_store.SetStorage(session_storage);
// Bubble history retention (spec 2026-09-16 §5.1): per-session structured.log
// sink + backfill reader; shares SessionStorage's data_dir root. Sessions are
// materialized lazily by the first retained batch — no boot-time scan.
const structured_storage = new StructuredStorage(config.data_dir);
const pty_parser = new PtyParser();
// MR-3(spec §3.7)token 段账 ledger —— 段账状态机 + DB 对账发布。
const token_ledger = new TokenLedger();
// Structured storage v2 (issue #6 / MR② t-b13): the session.db twin core.
// Constructed unconditionally — the SESSIONDAE_DB_STORAGE kill-switch lives
// INSIDE the instance (ledger #20), so call sites never mode-check. The
// forwarding throat (t-b12) and the Create 打戳 notify (t-b7) are wired
// immediately: before SetSessionDb_, Append's db-forwarding is a no-op.
const session_db = CreateSessionDb_({ config, session_store });
structured_storage.SetSessionDb_(session_db);
session_store.SetSessionDb(session_db);
// MR-3(spec §3.7)token 段账 ledger 接 store(Update 拦截 + 直写通道)。
session_store.SetTokenLedger(token_ledger);
// MR-3 §3.3 boot FirstTouch 扫描:sessions.json 载入的历史展示值进表作 floor
// (幂等;Import 内 FirstTouch 覆盖后续历史导入;拦截 lazy-init 为正确性兜底)。
for (const s of session_store.List()) token_ledger.FirstTouch(s.id, s);

const ctx = new AppContext({ session_store, pty_manager, session_storage, structured_storage, pty_parser, config, session_db, token_ledger });
ctx_ref = ctx; // session_sync_factory closure can now read ctx
// D1: PtyManager needs ctx for fire-and-forget KillSessionTree_ (R1).
// Setter pattern mirrors session_store.SetStorage/SetSessionDb (no ctor
// signature change that would ripple through tests/fixtures). Must run
// before any Spawn could fire (Spawn is gated on http_server.listen +
// WS/RPC traffic, all of which run after this point).
pty_manager.SetCtx(ctx);

// --- CLI capability probe (native bubble UI spec §5.1, adjudication D2) ---
// Eager once-per-process probe of the sessionDae CLI (`--version` fast path,
// single-flight, self-managed 8s hang insurance — services/cli-capability.mjs).
// Awaited BEFORE http_server.listen so the cache is populated ahead of every
// consumer: all four session_store.Create call sites (services/
// session-spawn.mjs:125, ws/session-handlers.mjs:599 sessionDae restore, :676
// pi restore — pi 盖戳走 pi_caps(S7), services/
// team-spawner.mjs:52) run only for WS/RPC traffic that can arrive after
// listen, and the startup historical import path (below) uses Import(),
// not Create. The result lands in BOTH ctx.cli_caps (synchronous reads via
// GetCliCaps_) and session_store (SetUiCaps → additive ui_generation marker
// decided at Create). Kill-switch: config.bubble_render === false skips the
// probe entirely — zero added startup delay; the flag only masks the
// ui_generation attach (spec Y2), never the compat arm.
if (config.bubble_render !== false) {
  // 首次探测结果按「有答案/没答案」分流的常量:probe_status === "ok" 是确定性
  // 结论(含低于下限),不重试;其余是探测本身没跑成 → 交退避重试。
  // ApplyCliCaps_/ApplyPiCaps_ 是唯一的双写点(启动 + 重试共用),避免两处赋值
  // 漂移(Fix 2026-11-25:探测超时曾被永久钉在 bubble:false,本机 13 个会话
  // 因此无戳 → 快照空白)。
  function ApplyCliCaps_(caps) {
    ctx.cli_caps = caps;
    session_store.SetUiCaps(caps, config);
  }
  function ApplyPiCaps_(caps) {
    ctx.pi_caps = caps;
    session_store.SetPiCaps(caps, config);
  }

  const NO_CLI_CAPS = { bubble: false, raw_version: "", probe_status: "spawn_error" };
  const NO_PI_CAPS = { bubble: false, raw_version: "", probe_status: "spawn_error" };

  let cli_caps;
  try {
    cli_caps = await ResolveCliCaps_(config.cli_path);
  } catch (err) {
    // Not silent: a probe failure degrades EVERY session to the compat arm —
    // surface the reason so the regression is diagnosable from the logs.
    console.warn("[server] CLI capability probe failed — all sessions degrade to the compat arm:", err?.message || err);
    cli_caps = NO_CLI_CAPS;
  }
  ApplyCliCaps_(cli_caps);

  // --- pi capability probe(spec 2026-10-05 §7.1/§7.2)---
  // 与上方 sessionDae 探测同槽位、同 eager-before-listen 契约(MUST-PIN):所有
  // Create 调用点都在 listen 之后的 WS/RPC 流量里。pi 不再豁免气泡戳 —— pi 后端
  // 经 SetPiCaps 盖戳(S7,含 ws/session-handlers.mjs 的 pi 历史恢复路径)。
  let pi_caps;
  try {
    pi_caps = await ResolvePiCaps_(config.cli_paths.pi);
  } catch (err) {
    console.warn("[server] pi capability probe failed — pi sessions degrade to the honest card:", err?.message || err);
    pi_caps = NO_PI_CAPS;
  }
  ApplyPiCaps_(pi_caps);

  // 探测没跑成 → 后台退避重试(每次重试前清掉单飞缓存,否则拿回同一个失败
  // promise)。恢复成功后热更新两处 sink,本进程之后创建的会话重新正常盖戳。
  // 已在跑的会话不会被 retrofit(显示靠快照宽窗、存储靠 stop/重启后的 gen-0
  // 迁移,spec §9 D3)。
  if (cli_caps.probe_status !== "ok" || pi_caps.probe_status !== "ok") {
    try {
      ctx.caps_retry = StartCapsRetry_({
        probes: [
          {
            name: "sessionDae",
            initial: cli_caps,
            probe: () => ResolveCliCaps_(config.cli_path),
            apply: ApplyCliCaps_,
            invalidate: InvalidateCliCaps_,
          },
          {
            name: "pi",
            initial: pi_caps,
            probe: () => ResolvePiCaps_(config.cli_paths.pi),
            apply: ApplyPiCaps_,
            invalidate: InvalidatePiCaps_,
          },
        ],
      });
    } catch (err) {
      console.warn("[server] caps retry scheduler failed to start:", err?.message || err);
    }
  }
}

function EnsureRelaySessionSync_() {
  try {
    return ctx.pty_manager?.EnsureSessionSyncClients?.() ?? 0;
  } catch (err) {
    console.warn("[relay-machine-client] session-sync backfill failed:", err?.message || err);
    return 0;
  }
}

// One-shot orphan-trampoline GC. Cleans dirs left behind by buggy autoupdate
// versions (<= 0.0.91) that didn't clean tmp_dir on non-success exits. Five
// guards (uid match, name pattern, payload files, project_id signature, dead
// parent + age > 10 min) ensure we ONLY touch our own residue. Disabled via
// SESSIONDAE_AUTOUPDATE_NO_GC=1.
//
// Old residue (created by 0.0.91 and earlier) lives in /tmp; new residue
// (from 0.0.94+, only on hard crashes the cleanup didn't catch) lives in
// staging_root under effective_home. Scan both so the GC stays
// backward-compatible across the 0.0.94 staging-path migration.
try {
  const home = config.effective_home || homedir();
  const staging_root = resolve(home, ".cache", "sessionDae-autoupdate", "tmp");
  for (const root of [tmpdir(), staging_root]) {
    const r = CleanupOrphanTrampolineDirs_(root);
    if (r.disabled) {
      console.log("[server] Orphan GC disabled via SESSIONDAE_AUTOUPDATE_NO_GC");
      break;
    }
    if (r.examined > 0) {
      console.log(`[server] Orphan GC ${root}: deleted=${r.deleted} skipped=${r.skipped} examined=${r.examined} errors=${r.errors}`);
    }
  }
} catch (err) {
  console.warn(`[server] Orphan GC threw: ${err.message}`);
}

// One-shot residual drop-in cleanup (spec §4.3). The new trampoline code
// never writes the Restart=no drop-in; any drop-in found at startup is a
// historical leak from <=1.0.64 (issue #10). Unconditional clear, no
// freshness judgment — there is no "live handoff" state anymore.
try {
  CleanupResidualSystemdHandoff_(config.effective_home || homedir());
} catch (err) {
  console.warn(`[server] residual drop-in cleanup threw: ${err.message}`);
}

// Startup autostart self-check (spec 2026-10-22 §4.5): the registration item must
// exist AND point at the recovery anchor; missing / legacy (points at the old
// in-install-dir launcher) → idempotent overwrite register. Registration-file
// writes ONLY — never launchctl bootstrap / systemctl restart here: the service
// is running right now and any runtime op would kill live WS + PTY sessions.
try {
  const r = EnsureAutostartRegistration_({
    platform: process.platform,
    effective_home: config.effective_home || homedir(),
    install_dir: resolve(config.server_dir, "..", ".."),   // process-janitor.mjs:45 同款
    is_container: config.is_container === true,
  });
  if (r.action === "registered") console.log(`[server] autostart self-check: repaired (${r.reason})`);
  else if (r.action === "repair_failed") console.warn(`[server] autostart self-check: repair failed (${r.reason})`);
} catch (err) {
  console.warn(`[server] autostart self-check threw: ${err.message}`);
}

// --- Startup initialization ---
// Reset stale sessions — no PTY processes survive a server restart. Capture
// which sessions were active so D0(b) can auto-respawn them once the server is
// fully wired (after the mirror + WS are up).
//
// Also zero `agents` here (defensive belt-and-braces): if a previous server
// was SIGKILL'd while a session had agents>0, the persisted record still
// carries that count. D7's `status !== "stopped"` filter in GatesOpen_
// already excludes the now-stopped session from the OSC subagent gate, so
// the gate cannot jam. Zeroing here makes correctness independent of that
// filter — a respawn that flips status back to "running" before the next
// real OSC frame arrives won't carry a stale count.
const was_active_ids = [];
// Recency snapshot taken BEFORE the reset Update (Update() rewrites
// last_active_at to Date.now(), which would make the boot budget sort by
// sessions.json order instead of recency — review chunk-2 RED).
const boot_recency = new Map();
for (const session of session_store.List()) {
  // Idle-suspended sessions hold no PTY; keep them suspended so a restart
  // does not turn every sleeping session into a live CLI (boot storm).
  if (session.status === "suspended") continue;
  if (session.status !== "stopped") {
    was_active_ids.push(session.id);
    boot_recency.set(session.id, Number(session.last_active_at) || 0);
    // Zero agents AND bg: a stopped session has no running background tasks.
    // Without bg:0 here, a stale bg from the prior run would persist until
    // the respawned CLI emits a fresh OSC 9998 / state file.
    // Also zero pending_schedules: no PTY survived the restart, so the ⏰ badge
    // (a liveness claim) must not ride sessions.json across the boundary. The
    // scanner can't do it — ScanOnce_ only scans alive sessions, and a
    // non-respawned session is never alive again.
    session_store.Update(session.id, { status: "stopped", pid: null, agents: 0, bg: 0, pending_schedules: [] });
  }
}

// Import historical sessions from CLI's conversation storage. Scan canonical
// config first, then read-only legacy project roots returned by adoption.
const claude_dirs = [config.claude_config_dir];
for (const legacy_projects_root of config.legacy_projects_roots) {
  const legacy_claude_dir = resolve(legacy_projects_root, "..");
  if (!claude_dirs.includes(legacy_claude_dir)) claude_dirs.push(legacy_claude_dir);
}
const history_scanner = new HistoryScanner(
  claude_dirs,
  config.default_workspace_root,
  config.pi_sessions_root,
);
const existing_ids = new Set([
  ...session_store.List().map((s) => s.id),
  ...session_store.DeletedIds(),
]);
history_scanner.Scan(existing_ids).then((history) => {
  if (history.length > 0) {
    for (const session of history) {
      session_store.Import(session);
    }
    console.log(`[server] Imported ${history.length} historical sessions from CLI storage`);
  }
}).catch((err) => {
  console.error(`[server] History scan failed: ${err.message}`);
});

// --- Providers ---
ctx.providers = InitProviders();
// Hydrate model lists from disk before clients connect — keeps the dropdown
// populated even when upstream /v1/models is unreachable on this boot.
LoadModelsCache(ctx);

// --- 本地配置服务（SESSIONDAE_AUTH_MODE=local，默认）---
// 单一读取/监听源：启动读一次应用自有配置 ~/.sessiondae/.sedae-config.yaml 并投影到 process.env；
// 文件变化（页面保存 / 用户手动编辑）后热更新 provider 模型并广播。不再自动读取
// ~/.claude/settings.json —— Claude / Codex 配置仅在用户选择时导入进这份文件。
// 受管 env 键集合与 boot 期共用同一份账本（config.local_env_managed_keys，由 startup-roots.mjs 传入）。
if (config.auth_mode === "local") {
  ctx.local_config = CreateLocalConfigService({
    home_dir: config.effective_home,
    file_path: config.local_config_path,
    managed_keys: config.local_env_managed_keys,
  });
  ctx.local_config.Refresh();
  ctx.local_config.ApplyEnv();
  // 变更回调：刷新 provider / 模型 → 落盘缓存 → 广播 provider-list 与 local-config-changed。
  // 顺序固定：先落 provider 字段，再广播，保证广播载荷里的模型是新值。
  ctx.local_config.Subscribe((snapshot) => {
    void (async () => {
      try {
        let models = [];
        let source = "local-config";
        try {
          const fetched = await FetchModelsForLocalProvider({
            home_dir: config.effective_home,
            file_path: snapshot.path,
          });
          if (Array.isArray(fetched) && fetched.length > 0) {
            models = fetched;
            source = "local";
          }
        } catch { /* network / 401 / 5xx → config-derived list below */ }
        if (models.length === 0) models = Array.isArray(snapshot.models) ? snapshot.models : [];
        const provider = ctx.providers?.[0];
        if (provider) {
          provider.base_url = snapshot.base_url;
          provider.auth_token = snapshot.token || "";
          provider.models = models;
          provider.models_ts = Date.now();
        }
        SaveModelsCache(ctx);
        Broadcast(ctx, MakeProviderListPayload(ctx));
        Broadcast(ctx, {
          type: "local-config-changed",
          ok: true,
          base_url: snapshot.base_url,
          key_alias: MaskKey_(snapshot.token),
          source: snapshot.source,
          models_source: source,
          config_error: null,
          changed_at: Date.now(),
        });
      } catch (err) {
        console.warn(`[local-config] change handler failed: ${err?.message || err}`);
      }
    })();
  });
}

// --- Agent registry (user-level pre-scan) ---
const agent_count = RefreshUserAgents(ctx);
if (agent_count > 0) {
  console.log(`[server] Discovered ${agent_count} user-level agents`);
}

LogStartupSummary({ config, providers: ctx.providers });

// --- Resolve build version (used by server-hello + auto-update). ---
// The installed VERSION file is the authority. Legacy autoupdate state is only
// a fallback for older installs that predate copying VERSION into the install root.
// The candidate table + version-string parsing live in server-version.mjs so the
// boot-time settings-migration gate uses the SAME table (spec §4.4).
const server_version = ResolveServerVersion_({
  server_dir: config.server_dir,
  effective_home: config.effective_home,
});
ctx.config.server_version = server_version;
SetLinkVersion(server_version);
LogServerVersion(server_version);

// --- Local-instance credentials (spec 2026-12-08-shared-node-identity-isolation §4.1/§4.4) ---
// loopback 不再等于「本人」：共享机器上任何 OS 用户都能连 127.0.0.1:PORT。
//   ctx.local_token    — ~/.sessionDae/local-token（0600，owner 可读；null = fail closed，
//                        本机请求一律 401，轮换 = rm 文件 + 重启）
//   ctx.internal_token — 进程内随机凭证，relay 桥接（node-api-request）用它证明
//                        「这个请求来自本进程自己的 RPC handler」。不落盘、不进日志、
//                        不出现在任何响应里。
ctx.local_token = ReadOrCreateLocalToken_(config.effective_home);
if (ctx.local_token === null) {
  console.warn("[server] WARNING: local token unavailable — 本机（loopback）访问将一律 401，见 ~/.sessionDae/local-token");
}
ctx.internal_token = randomBytes(32).toString("base64url");

// --- Attach-overhaul MR-A (spec §6.6): server dist build fingerprint. ---
// Fingerprint of the served client dist (filename+size aggregate, never
// reads file contents). Sent as additive `build_id` in server-hello so old
// tabs can detect a stale page after a redeploy. Computed once at boot;
// failure → null (field absent, client banner never fires).
ctx.config.server_build_id = ComputeServerBuildId_(config.client_dist);

// --- Agent Teams: store + watcher + lifecycle + stale scanner ---
// Team data lives under effective_home/.claude/teams (parallel to CLI's
// conversation storage).  Boot scan rehydrates the in-memory ACL.
ctx.team_store = new TeamStore({ teams_root: config.teams_root });
ctx.team_watcher = new TeamWatcher(ctx);
ctx.team_lifecycle = new TeamLifecycle({
  ctx,
  team_store: ctx.team_store,
  team_acl: ctx.team_acl,
  team_watcher: ctx.team_watcher,
  pty_manager,
  spawn_session_pty: MakeTeamPtySpawner(ctx),
});
ctx.team_stale_scanner = new TeamStaleScanner(ctx, ctx.team_store);

// --- Session dispatch orchestration (spec 2026-11-07 §4.2) ---
// registry 挂 ctx:structured-tap dialog 钩子 + HandlePtyExit 尾部钩子 +
// loopback dispatch-api 都从这里取。服务端重启后 token 从 session 行恢复
// (dispatch_token 落盘,见 session-store v5)。
ctx.dispatch_registry = CreateDispatchRegistry(ctx);
if (process.env.SESSIONDAE_GOALS !== "0") {
  ctx.goals = CreateGoalService(ctx, config.data_dir);
  ctx.goals.start();
}

// Rehydrate ACL and start watching every active team.
try {
  const all_teams = ctx.team_store.ListTeams();
  let active_n = 0;
  for (const t of all_teams) {
    if (t.status !== "active") continue;
    ctx.team_acl.RegisterTeam(t.id, t.team_token, t.status);
    ctx.team_watcher.Start(t.id, ctx.team_store.TeamDir_(t.id));
    active_n += 1;
  }
  if (active_n > 0) console.log(`[server] Rehydrated ${active_n} active team(s) from disk`);
} catch (err) {
  console.warn(`[server] Team boot scan failed: ${err.message}`);
}
ctx.team_stale_scanner.Start();

// --- Auto-update client + installer (web-side silent autoupdate, spec 2026-06-02) ---
// SESSIONDAE_AUTOUPDATE=0 (the suite's .env): this installation does not update itself. For an installation that
// carries changes of its own — a local build with work that is not on the release channel yet — the next published
// version would silently replace them. Remove the line to update again.
// 本地模式（默认）：自动更新需要访问外部更新服务器，本地模式默认关闭
// （仅当显式设置 SESSIONDAE_AUTOUPDATE=1 时才启用）。
const auto_update_disabled = config.auth_mode === "relay"
  ? AutoUpdateDisabled_(process.env)
  : process.env.SESSIONDAE_AUTOUPDATE !== "1";
if (auto_update_disabled) {
  console.log(`[server] AutoUpdate: disabled (${config.auth_mode === "relay" ? "SESSIONDAE_AUTOUPDATE=0" : "local mode — external network off"})`);
} else try {
  const auto_client = CreateAutoUpdater(ctx);
  const auto_installer = CreateInstaller(ctx, auto_client);
  ctx.auto_updater = { client: auto_client, installer: auto_installer };
  auto_client.Start();
  auto_installer.Start();
  console.log(`[server] AutoUpdate: started (state_dir=${auto_client.state_dir}, platform=${auto_client.platform_hint})`);
} catch (err) {
  console.error(`[server] AutoUpdate init failed: ${err.message}`);
}

// --- Subagent guard scanner (spec 2026-06-08) ---
// Kill switch: SESSIONDAE_AUTOUPDATE_SUBAGENT_GUARD=0 disables the subagent
// gate ENTIRELY — both OSC (session.agents) and lock (scanner) paths are
// short-circuited in GatesOpen_ (T7). Scanner is also NOT started to save
// IO. Installer falls back to team/headless/pty only. Read ONCE at boot
// (§11.3) — runtime env changes need a restart.
ctx.subagent_guard_on = process.env.SESSIONDAE_AUTOUPDATE_SUBAGENT_GUARD !== "0";
if (ctx.subagent_guard_on) {
  try {
    ctx.agent_busy_scanner = CreateAgentBusyScanner(ctx);
    ctx.agent_busy_scanner.Start();
    console.log(`[server] Subagent guard: ON (scanner started, dir=~/.claude/agent-busy)`);
  } catch (err) {
    console.error(`[server] Subagent guard init failed: ${err.message}`);
  }
} else {
  console.log(`[server] Subagent guard: OFF via SESSIONDAE_AUTOUPDATE_SUBAGENT_GUARD=0 (OSC+lock both bypassed)`);
}

// --- Session true-state scanner (LED accuracy) ---
// Reads CLI's per-session state file and cross-checks against OSC 9998.
// When fresh + cli_pid matches, the state file wins — eliminates LED
// mismatch from lost/stale OSC frames. Started unconditionally (no kill
// switch) because it's read-only and idle-cost is negligible (2s poll).
try {
  ctx.session_state_scanner = CreateSessionStateScanner(ctx);
  ctx.session_state_scanner.Start();
  console.log(`[server] Session state scanner: started (poll=2s, stale=15s, dir=~/.claude/session-state)`);
} catch (err) {
  console.error(`[server] Session state scanner init failed (non-fatal): ${err.message}`);
}

// --- Dispatch completion reconciliation (spec 2026-11-12-dispatch-child-idle-heal §3.2) ---
// child_idle 是派发编排的「子会话完成」信号。idle 边沿可能被另一个 status
// 写方(session-state 文件扫描器)抢先消费、或事件帧丢失 —— 2s 对账 sweep
// 用权威行字段(status + last_running_at + last_idle_at)补发,父会话不会
// 永久停在「等子会话完成」。unref'd timer,不阻塞进程退出。
try {
  ctx.dispatch_registry?.Start?.();
  console.log("[server] Dispatch reconcile: started (poll=2s)");
} catch (err) {
  console.error(`[server] Dispatch reconcile start failed (non-fatal): ${err.message}`);
}

// --- Pre-REPL gate watchdog (bubble-arm stall visibility, notice-only) ---
// Detects swallowed input (W2, 15s) and stalled turns (W1, 30s) and surfaces
// them as system notices on the structured channel. Rides the state
// scanner's 2s loop above — no extra timer. structured_render=off → no-op.
try {
  ctx.session_watchdog = CreateSessionWatchdog(ctx);
  console.log("[server] Session watchdog: started (rides state-scanner 2s loop; W1=30s, W2=15s, cooldown=300s)");
} catch (err) {
  console.error(`[server] Session watchdog init failed (non-fatal): ${err.message}`);
}

// --- End-to-end submit verification (spec 2026-12-11-input-delivery-guarantee §4.7) ---
// ONE pending record per whole-line submit, on every platform / length /
// transport (it replaced the win32-only submit-recovery probe): settles on
// exact per-submission evidence, compares the echoed text, retries once
// (atomic frame = byte-identical; legacy = ONE bare Enter), and restores the
// user's draft when the input never arrived or arrived corrupted. Rides the
// same 2s scanner loop — no extra timer.
//
// Also the per-session submit chain that keeps two quick submits from
// interleaving (A frame → B frame → A's \r → B's \r). Non-fatal on failure,
// same as the watchdog above.
try {
  ctx.submit_serial = CreateSubmitSerial_();
  ctx.submit_verification = CreateSubmitVerification(ctx);
  console.log("[server] Submit verification: started (window=1500ms, retry=1, max age=60000ms)");
} catch (err) {
  console.error(`[server] Submit verification init failed (non-fatal): ${err.message}`);
}

// --- Send-to-wake queue (spec 2026-11-12-suspended-send-wake §3 D2) ---
// Suspended sessions have no PTY. An input-submit routed here cold-respawns
// the session and delivers the text once the CLI's first status frame lands
// (or the bounded fallback fires). Created BEFORE the WS router so a very
// early client cannot hit a missing ctx.wake_submits.
try {
  ctx.wake_submits = CreateWakeSubmitService(ctx, {
    deliver: (c, sid, text, submission_id) =>
      DeliverInputSubmit_(c, sid, text, submission_id),
  });
} catch (err) {
  console.warn(`[server] Wake-submit service init failed: ${err.message}`);
}

// --- Idle auto-suspend (spec 2026-11-11-session-idle-suspend §4 D2) ---
// Idle + unviewed + no background work → kill PTY, status lands `suspended`
// via the normal exit path. Frees the ~200-600MB per live CLI.
try {
  ctx.idle_suspend = CreateIdleSuspendService(ctx);
  ctx.idle_suspend.Start();
  const ttl_min = Math.round((config.idle_suspend_ms || 0) / 60_000);
  // Keep-active floor (spec 2026-11-12-idle-suspend-keep-active-floor §3 D4):
  // log the effective floor so a "why is nothing suspended" report resolves
  // from the startup banner instead of code archaeology.
  const keep_n = KeepActiveFloor_(ctx);
  const keep_part = keep_n > 0 ? `, keep active ${keep_n}` : ", keep active off";
  console.log(`[server] Idle suspend: ${config.idle_suspend_ms > 0 ? `ON (idle>${ttl_min}min${keep_part})` : "OFF (SESSIONDAE_IDLE_SUSPEND_MIN=0)"}`);
} catch (err) {
  console.error(`[server] Idle suspend init failed (non-fatal): ${err.message}`);
}

// --- UI prefs (sidebar collapse state, width, …) ---
ctx.ui_prefs = new UiPrefsStore(ctx, config.data_dir);
// §3.6 / §3.7.1:启动 chokidar 监听 ui-prefs.json 带外写入。
// StartWatcher 在 ctx.wss 建立(:488)之前调用是设计接受的窗口 —— 广播段
// 有 ctx_.wss 守卫兜底,wss 未就绪时跳过广播,等下次外部写入。
ctx.ui_prefs.StartWatcher();
// --- Agent registry external-write reconcile ---
// 外部工具改写 ~/.claude/agents/*.md（或手动编辑）。
// Without this watcher the agent cache would stay stale until a manual
// refresh/restart, so pulled agents looked "not pulled" in the sidebar.
ctx.agent_watcher = new AgentWatcher(ctx);
ctx.agent_watcher.StartWatcher();
// --- Passive wheel anomaly recorder (issue #323) ---
// Listens for `wheel-debug-event` WS messages from the client and appends to
// ~/.sessionDae/wheel-debug.log. Disabled via SESSIONDAE_WHEEL_DEBUG=0.
ctx.wheel_debug_logger = new WheelDebugLogger(config.data_dir, config.wheel_debug);
// --- Transcript mirror (D1 never-lose) ---
ctx.transcript_mirror = new TranscriptMirror(ctx);


// --- Long tasks (issue #42) ---
// Off unless SESSIONDAE_LONG_TASKS=1: then ctx.long_tasks stays null and none
// of the long-task modules is even loaded (long-task-loader.mjs). Created
// before the router — the standby routes register on ctx.standby at router
// build time (routes/standby-api.mjs), and the standby loader needs form one
// loaded first — and before listen so the auto-update busy gate and shutdown
// see it; the tasks a previous instance left are picked up after listen, in
// the background — startup never waits on them. Non-fatal: a load failure
// leaves it null.
ctx.long_tasks = config.long_tasks?.enabled ? await LoadLongTasks(config, { ctx }) : null;
if (ctx.long_tasks) console.log(`[server] Long tasks: enabled (state ${config.long_tasks.state_root})`);
// --- Standby (issue #49, form two) ---
// The same shape of gate (standby-loader.mjs): off unless SESSIONDAE_STANDBY=1,
// never in portal mode, and only with form one enabled AND loaded. Refused →
// ctx.standby stays null → no routes registered, no busy key, nothing created.
// Created before the router for the routes' registration gate; started after
// listen in the background. Non-fatal: a load failure leaves it null.
ctx.standby = await LoadStandby(config, { ctx });
// 智能伙伴的无头进程（唤醒 coordinator / 记忆整理）与主会话使用不同的 CLI 时打印一行，
// 方便排查「伙伴不回复」：主会话走桥接（OSC 帧），无头进程走 Claude Code 协议。
if (ctx.standby && config.standby_cli_path && config.standby_cli_path !== config.cli_path) {
  console.log(`[server] Standby CLI: ${config.standby_cli_path}（无头唤醒进程；主会话 CLI 仍为 ${config.cli_path}）`);
}

// --- HTTP ---
const router = CreateHttpRouter(ctx, history_scanner, claude_dirs);

// Default 127.0.0.1; containers need 0.0.0.0 for port mapping; SESSIONDAE_BIND
// overrides both (spec §4.6 G6).
const binding = ResolveBindHost_({ env_bind: process.env.SESSIONDAE_BIND });

// Gated composition (issue #20, spec §4.4): the login gate runs at the single
// request entry point — before route dispatch and before any WS upgrade.
// Router dispatch, the /api/* JSON 404 and the SPA ServeStatic fallback live in
// startup/http-server.mjs.
ctx.http_server = createServer(CreateGatedHttpHandler(ctx, router));

// --- WebSocket ---
// maxPayload 256KB — spec §8.5 / §16: refuse oversize agent_def_cache before
// it reaches HandleSessionCreate, preventing OOM via crafted WS frames. The
// factory also installs the gate's verifyClient (real HTTP 401 on the
// handshake) and throws if an ungated upgrade listener is already attached.
ctx.wss = CreateGatedWebSocketServer(ctx, ctx.http_server);
SetupWebSocket(ctx);

// --- Shutdown + Start ---
RegisterShutdown(ctx);
// --- Process janitor (orphan/zombie defense Layer 3, spec §4.3) ---
// 5min cycle活孤儿收割. Started after RegisterShutdown so its Stop() is
// wired in the Shutdown function (t-5 calls ctx.process_janitor?.Stop()
// in the timer-cleanup section). First ScanOnce_ runs immediately at
// Start — boot-time sweep. Sessions are already reset/imported by this
// point, so GetActiveSids_ correctly excludes live sessions. Non-fatal:
// init failure logs + continues serving.
try {
  ctx.process_janitor = CreateProcessJanitor(ctx);
  ctx.process_janitor.Start();
  console.log("[server] Process janitor: started (cycle=5min, first round at startup)");
} catch (err) {
  console.error(`[server] Process janitor init failed (non-fatal): ${err.message}`);
}
// Preload models from upstream, then sync the resulting list into pi's own
// config so pi CLI recognises the same model ids the dropdown shows.
// (Without sync, picking an upstream-only model like glm-5.2 makes pi fall
// through to opencode-go and die with "No API key found".)
PreloadAllProviderModels(ctx).then(() => {
  try {
    SyncPiModels_(ctx);
  } catch (err) {
    console.warn(`[server] pi models sync failed (non-fatal): ${err.message}`);
  }
});

// Start background canon models refresh (container-friendly, F14)
// local 模式下没有 relay 模型表可拉，不启动（避免无意义的 relay 请求）。
if (config.auth_mode === "relay") {
  StartRelayModelsBackgroundRefresh(ctx);
}

// 立即 listen,不阻塞 MigrateLegacyScrollback + Reconcile。
// 历史问题:listen 在 .then(migration) 之后,用户 session 多时 migration 是
// fs I/O 扫描,耗时几秒甚至 10s+,阻塞 listen → 重启时 /api/health 30s+ 不响应
// → 前端重启按钮 timeout。改成 listen 先跑,migration + Reconcile 在 background
// 跑,不影响 /api/health 立即响应。MakeSnapshot 在 migration 完成前返回空 tail
// 而不是 throw(见下方 MigrateLegacyScrollback 注释),所以 listen 早跑无副作用。
// 绑定期失败必须致命（spec 2026-12-08 §4.5）：否则 EADDRINUSE 被 uncaughtException
// 兜底吞掉，进程活着但没监听，还照常向 relay 注册 —— 半死节点。
// spec 2026-12-10-port-busy-headless-fallback §4.2：共享机器上端口被他人占用是
// 常态，「致命」等于「节点永远不在 webai」。EADDRINUSE 改为回退到随机内部
// loopback 端口继续完整运行（relay 注册照常，纯 webai 访问）；其余绑定错误仍致命。
// SESSIONDAE_PORT_FALLBACK=0 恢复旧的致命语义。
ListenWithFallback_(ctx.http_server, {
  configured_port: config.port,
  host: binding.host,
  allow_fallback: process.env.SESSIONDAE_PORT_FALLBACK !== "0",
}).then(async (result) => {
  if (!result.ok) {
    const err = result.error;
    const free_port = await FindFreePort_({ host: "127.0.0.1" }).catch(() => null);
    console.error(
      `[server] FATAL: 无法监听 ${binding.host}:${config.port} (${err?.code ?? err?.message ?? "unknown"})` +
      (free_port != null ? `；建议改用 PORT=${free_port}` : ""),
    );
    process.exit(1);
  }
  // 回退后以**实际**端口为准：SESSIONDAE_WEB_PORT（团队工具等 agent 侧 URL）、
  // standby base_url（惰性求值）、node-api 桥（取 address()）都因此指向本实例。
  config.port = result.port;
  // 运行期错误处理器只在 listen 成功后挂：绑定期它与 ListenWithFallback_ 的
  // 监听双触发（spec §4.2 双触发陷阱）。
  AttachListenErrorHandler_(ctx.http_server, {
    port: config.port,
    host: result.host,
    on_fatal: (message) => {
      console.error(message);
      process.exit(1);
    },
  });
  // 门闩：relay 注册 / device-auth 轮询 / 桥接（node-api-request）都以此为准。
  ctx.http_listening = true;
  // 本地配置热更新监听（页面保存或手动编辑 .sedae-config.yaml → 自动生效）。
  try { ctx.local_config?.Start?.(); } catch (err) { console.warn(`[local-config] watcher start failed: ${err?.message || err}`); }
  // login CLI 的即时 nudge 靠这个文件找到本实例的实际端口（spec §4.3）。
  try {
    const machine_id = ctx.machine_client?.GetMachineId?.()
      ?? ReadIdentity_({ home_dir: config.effective_home }).machine_id;
    if (machine_id) {
      WriteServerPortFile_({
        home_dir: config.effective_home,
        port: result.port,
        host: result.host,
        machine_id,
      });
    }
  } catch (err) {
    console.warn(`[server] server-port 文件写入失败（nudge 退化为 30s 兜底注册）: ${err?.message || err}`);
  }
  StartLoopStallWatchdog();
  console.log(`[server] Loop-stall watchdog: started (tick=${LOOP_STALL_TICK_MS}ms, warn=${LOOP_STALL_WARN_MS}ms)`);
  // Bracket IPv6 literals so the printed URL is usable as-is (::1 → http://[::1]:PORT).
  const shown_host = result.host.includes(":") ? `[${result.host}]` : result.host;
  console.log(`[server] Listening on http://${shown_host}:${config.port} (${binding.source}${result.fallback ? ", port fallback" : ""})`);
  // 端口回退后内部端口与外部映射端口对不上，对外地址不再成立，不打印。
  if (config.external_address && !result.fallback) {
    console.log(`[server] External access address: ${config.external_address} (SESSIONDAE_EXTERNAL_ADDRESS; the port above is internal to this container)`);
  }
  if (!result.fallback && binding.non_loopback) {
    console.warn(`[server] WARNING: bound to non-loopback ${shown_host} — cookie auth is REQUIRED for all non-whitelisted non-loopback /api traffic and the /ws handshake`);
  }
  // Long tasks a previous instance left: settled and resumed in the background. The standby service boots
  // the same way (leftover coordinator processes stopped, locks taken, unfinished wakes settled — its own
  // Start, §4.13) after form one is up.
  setImmediate(() => {
    try { ctx.long_tasks?.Start(); }
    catch (err) { console.error(`[server] Long tasks start failed (non-fatal): ${err.message}`); }
    try { void ctx.standby?.Start(); }
    catch (err) { console.error(`[server] Standby start failed (non-fatal): ${err.message}`); }
    // The assistant's desktop companions the owner left on the desktop are brought back from here (desktop-pet
    // design §5.1): the service is what stays resident on the machine. Nothing to do without standby or the program.
    try { StartPetResident(ctx); }
    catch (err) { console.error(`[server] desktop companion watch failed (non-fatal): ${err.message}`); }
  });
});

// Migrate legacy scrollback layout into the new per-session storage path.
// async (fs.promises),不阻塞 event loop。If a snapshot request lands before
// a session is migrated, MakeSnapshot returns an empty tail rather than
// throwing — the next PTY data chunk populates raw.log via Append.
MigrateLegacyScrollback(ctx)
  .catch((err) => {
    console.error(`[server] Migration failed: ${err.message}`);
    // Continue boot anyway — affected sessions rebuild raw.log from the next
    // live append. Missed legacy data on disk is deferred cleanup.
  })
  .then(async () => {
    // One-shot per-session tmp-debris sweep (issue #89): raw.log.tmp.<pid>.*
    // / structured.log.tmp.<pid>.* left by a crashed mid-write. Runs after
    // migration (so migrated raw.log files exist) and before reconcile.
    // Only dead-pid shapes; never throws.
    try {
      CleanupSessionDirTmpDebris_(config.data_dir);
    } catch (err) {
      console.warn(`[server] session-dir tmp cleanup failed (non-fatal): ${err.message}`);
    }

    // Flip reconciler to active mode — orphan/tombstoned storage dirs get
    // removed instead of just logged. Safe after migration: EnsureSession is
    // idempotent and any session with a legitimate store entry has now been
    // populated under the new path.
    try {
      Reconcile(ctx, { dry_run: false });
    } catch (err) {
      console.warn(`[server] Reconcile failed: ${err.message}`);
    }

    // 容器克隆身份保护（spec 2026-12-08 §4.8）：凭证绑定的 machine-id 与本机不符
    // → 拒绝注册（克隆镜像带着别人的 relay 凭证上线 = 跨用户串）。拒绝时**不改写、
    // 不删除**凭证文件，只是不注册；用户重新登录即可。
    // spec 2026-12-09 §4.5：relay 子系统启动收敛成一个可重入函数。boot 期调用一次；
    // login-nudge 在「boot 期凭证绑定被拒 → machine_client 从未创建」时再调一次，
    // 让接管后的凭证立刻生效而不必重启（重启会踢掉所有 PTY）。
    // 重入语义（started / terminal / 可重试 + 并发单飞）在 relay-subsystem-starter.mjs，
    // 那里有行为测试；这里只负责接线并上报结局。
    ctx.start_relay_subsystem_ = CreateRelaySubsystemStarter_(async () => {
      let started = false;
      let terminal = false;
      ctx.credential_binding_ok = false;
      // 本地模式（默认）：不启动任何 relay 子系统（凭证绑定 / device auth /
      // 60s config 轮询 / machine client / 归档上传 / link 看门狗）。代码保留，
      // 显式配置 SESSIONDAE_AUTH_MODE=relay 即恢复飞书登录 + relay 下发的行为。
      if (ctx.config?.auth_mode !== "relay") return { started: false, terminal: true };
      if (ShouldStartRelay_(ctx)) {
        try {
          const binding = await VerifyDeviceCredentialBinding_({
            home_dir: ctx.config.effective_home,
            server_url: RELAY_DEVICE_SERVER_URL,
          });
          if (binding.ok) {
            ctx.credential_binding_ok = true;
            if (binding.lazily_bound) {
              console.log("[server] relay credential bound to this machine-id (lazy bind)");
            }
          } else {
            const advice = binding.reason === "relay_unreachable"
              ? "relay 暂不可达，本次不注册（重启后自动重试）。本地功能不受影响。"
              : binding.reason === "relay_unauthorized"
                ? "relay 拒绝了这份凭证（已失效或属于别的账号），请在本机重新登录（sessionDae login）。本地功能不受影响。"
                : "凭证来自另一台机器或克隆镜像，请在本机重新登录（sessionDae login）后再试。本地功能不受影响。";
            console.error(`[server] relay registration REFUSED: ${binding.reason} — ${advice}`);
          }
        } catch (err) {
          console.error(`[server] credential binding check failed: ${err?.message || err}`);
        }
      }

      // Relay device auth is always on — kick off the device-token bootstrap
      // and the 60s config-broker poller unconditionally.
      Promise.all([
        import("./services/relay-device-auth.mjs"),
        import("./services/relay-config-apply.mjs"),
      ])
        .then(([{ EnsureRelayDeviceToken }, { FetchAndApplyRelayConfigs }]) => {
          if (!ShouldStartRelay_(ctx)) {
            console.warn("[server] relay device auth skipped: http not listening");
            return;
          }
          if (ctx.credential_binding_ok !== true) {
            console.warn("[server] relay device auth skipped: credential binding refused");
            return;
          }
          // 重入保护：60s 轮询只起一次。绑定被拒后的下一次 nudge 会重跑本函数，
          // 那时凭证已自洽 —— 再起一个 interval 就是重复轮询。
          if (ctx.relay_kickoff_started_ === true) return;
          ctx.relay_kickoff_started_ = true;
          const poll = () => EnsureRelayDeviceToken({ home_dir: ctx.config.effective_home })
            .then(async (fresh_token) => {
              if (!fresh_token) return null;
              const result = await FetchAndApplyRelayConfigs({
                home_dir: ctx.config.effective_home,
                token: fresh_token,
              });
              EnsureRelaySessionSync_();
              return result;
            })
            .catch((err) => net_warn_.Warn_("config_poll", `[relay-config-apply] poll error: ${FormatNetError_(err)}`));
          poll();
          const timer = setInterval(poll, 60_000);
          timer.unref?.();
        })
        .catch((err) => console.warn("[relay-device-auth] kickoff failed:", err?.message || err));

      // Start the relay machine client (best-effort; never blocks startup).
      // Connects to relay-server (relay.sessiondae.invalid:11002), syncs machine
      // metadata/daemonState, accepts RPC (spawn-happy-session/stop-session) from
      // web/mobile. RPC handlers call injected deps (spawn_session/stop_session/
      // write_to_session) which wire HandlePtyData/HandlePtyExit — so RPC-spawned
      // sessions behave exactly like normal web-spawned ones (no zombie PTYs).
      try {
        const { NewMachineSyncClient } = await import("./services/relay-machine-client.mjs");
        await (async () => {
          // 显式禁用 = 终局：之后任何 nudge 都不该再试（重试只会重复接线）。
          if (process.env.SESSIONDAE_RELAY_DISABLED === "1") { terminal = true; return; }
          // 未监听绝不注册（半死节点）：绑定期失败时 on_fatal 已经 exit(1)，这里是
          // listen 回调尚未触发的窗口兜底（spec 2026-12-08 §4.5）。不置 terminal ——
          // nudge 只可能经 HTTP 到达，那时一定已监听，重入即可自愈。
          if (!ShouldStartRelay_(ctx)) {
            console.warn("[relay-machine-client] not started: http not listening");
            return;
          }
          // 凭证绑定被拒 = 可重入：接管把凭证与 machine-id 写成自洽之后，下一次
          // login-nudge 必须能在这里把 machine_client 真正建出来（spec 2026-12-09 §4.5 B4）。
          if (ctx.credential_binding_ok !== true) {
            console.warn("[relay-machine-client] not started: credential binding refused");
            return;
          }
          if (process.env.SESSIONDAE_LINK_SUPERVISOR !== "0") {
            const diag = StartLinkDiag_(ctx);
            ctx.relay_supervisor = NewRelayLinkSupervisor({
              evidence: since => diag.Evidence_(since),
              build: ResolveServerBuild_({ server_dir: config.server_dir }),
            });
          }
          const machine_client = NewMachineSyncClient({
            ctx,
            deps: {
              // Mirrors HandleSessionCreate (ws/session-handlers.mjs:278-512)
              // so RPC-spawned sessions get the full HandlePtyData/HandlePtyExit
              // pipeline + session_store bookkeeping + matching CLI semantics
              // (features passthrough, cli_backend_id sanitization, per-session
              // cwd symlink for transcript isolation, provider env injection).
              // Avoids zombie PTYs and the historical session_store.Create
              // signature mismatch (string sid was destructured as the first
              // object param — TypeError was the root cause of "claude code
              // 报错" on RPC-spawned sessions).
              // Implementation extracted to services/rpc-spawn.mjs so it can be
              // behavior-tested without driving the socket.io + libsodium
              // encryption stack.
              // Async since t-B2: SpawnSessionForRpc awaits server_session_id
              // landing (race-fix) before returning sid. The RPC handler
              // (_HandleRpcRequest spawn-happy-session case) `await`s this.
              spawn_session: async (directory, agent, opts = {}) =>
                SpawnSessionForRpc(ctx, { directory, agent, opts }),
              stop_session: (sid) => {
                ctx.pty_manager.Kill(sid);
                // 派发级联(spec 2026-12-06 §4.2):relay 侧停父会话时,子会话一并停。
                // 父行状态落盘仍是既有缺口(spec §7.1),本次不动。
                ctx.goals?.pause(sid,"用户停止");
                try { ctx.dispatch_registry?.StopChildren?.(sid); } catch { /* never break the RPC path */ }
              },
              write_to_session: (sid, text) => { ctx.pty_manager.Write(sid, text); },
              has_session: (sid) => { try { return ctx.pty_manager.IsAlive(sid); } catch { return false; } },
              // Idle auto-suspend spec §4 D5: a dead PTY with a surviving row
              // (suspended / stopped / crash) is cold-respawned on relay resume.
              resume_session: async (sid) => {
                if (!sid) return { ok: false, errorMessage: "sessionId is required" };
                if (ctx.pty_manager.IsAlive(sid)) return { ok: true };
                const session = ctx.session_store.Get(sid);
                if (!session) return { ok: false, errorMessage: "session not found or PTY exited" };
                // Same live cap as the web activate path (a future mobile wake
                // flow must not bypass the memory budget this feature enforces).
                const max_active = config.max_active_sessions ?? 50;
                const live_n = ctx.session_store.List()
                  .filter((s) => IsLiveSessionStatus_(s.status)).length;
                if (live_n >= max_active) {
                  return {
                    ok: false,
                    errorMessage: `Maximum ${max_active} active sessions reached. Stop a session first.`,
                  };
                }
                // A WSL row's Linux side is cleared off the event loop before the cold respawn (review 810 round 3
                // #11 — the same pre-clear the ▶ path and the model switch's driver got; without it this resume
                // fell to the synchronous wsl.exe clear and froze every session's output for its whole bound).
                if (!(await ClearWslLeftoverAsync(session))) {
                  return { ok: false, errorMessage: "the session's Linux side (WSL) could not be confirmed ended — the cold respawn is refused" };
                }
                try {
                  RespawnSession_(ctx, session, { on_data: HandlePtyData, on_exit: HandlePtyExit });
                } catch (err) {
                  return { ok: false, errorMessage: String(err?.message || err) };
                }
                // LazyRespawn swallows Spawn failures (logs + status stopped);
                // report a hard error instead of a false success.
                if (ctx.pty_manager.IsAlive(sid)) return { ok: true };
                return { ok: false, errorMessage: "session not found or PTY exited" };
              },
              on_ready: () => {
                EnsureRelaySessionSync_();
                // Reconcile stale active sessions from before this boot
                // (orphaned PTYs web/server can't reattach to). Marks them
                // inactive in DB so app reflects reality immediately, instead
                // of waiting up to 10min for presence/timeout.ts to flip them.
                ctx.machine_client?.ReconcileStaleActiveSessions?.();
              },
            },
          });
          ctx.machine_client = machine_client;
          // I11: session-history archive upload (C6). Own timer, read-only on
          // session.db; a failure to start never affects boot or the PTY path.
          StartSessionArchive_(ctx);
          // --- cross-node-access (m2-t9): wire node-view services + node ws
          // handler. All fire-and-forget; never blocks boot. Local /ws flow is
          // byte-identical. InstallNodeMirrorTap_ duck-types ctx.machine_client
          // (set just above) → must run AFTER that assignment and BEFORE
          // machine_client.Start() (Start may trigger broadcasts that the tap
          // mirrors). NewVirtualConnectionManager_ is duck-typed by RMC's
          // node-input listener (calls ctx.virtual_connection_manager.DispatchInput)
          // — install before Start() so no node-input events are dropped.
          // NewNodeViewConsumer.Start() is async + self-gates on access.key +
          // token (returns false without them; no pre-checks needed here).
          try { InstallNodeMirrorTap_(ctx); }
          catch (err) { console.warn("[node-mirror] tap install failed:", err?.message); }
          try {
            ctx.virtual_connection_manager = NewVirtualConnectionManager_({ ctx });
            const node_view_consumer = NewNodeViewConsumer({
              ctx,
              deps: {
                // P1: standalone nodes persist their per-machine replay
                // watermarks too (<home>/.sessionDae/node-replay-state.json).
                replay_state: NewNodeReplayState({
                  home_dir: ctx?.config?.effective_home,
                  identity_key: null,
                }),
              },
            });
            ctx.node_view_consumer = node_view_consumer;
            ctx.node_view_clients = new Set();
            node_view_consumer.EnsureStarted()
              .catch((err) => console.warn("[node-view-consumer] start failed:", err?.message));
          } catch (err) { console.warn("[node-view] init failed:", err?.message); }
          ctx.node_ws_handler = (ws, req, machineId) => HandleNodeWsConnection(ctx, ws, req, machineId);
          EnsureRelaySessionSync_();
          StartLinkDiag_(ctx); // legacy handshake diagnostics also work without the supervisor
          machine_client.Start().catch(err => console.warn("[relay-machine-client] start failed:", err?.message));
          // 最后一道自愈闸门（2026-12-10）：任何未知原因的卡死（事件循环外的
          // timer 丢失、半开 socket、auth 退避后的静默）都由周期性健康检查兜底。
          // 只在生产接线里起 interval，测试里的 client 不会被它干扰。
          StartRelayWatchdog_(ctx);
          started = true;
        })();
      } catch (err) {
        console.warn("[relay-machine-client] failed to start:", err?.message);
      }
      ctx.relay_identity_fingerprint_ = RelayIdentityFingerprint_(ctx.config.effective_home);
      return { started, terminal };
    }, {
      // 自愈：boot 期 relay 临时不可达（开机网络未就绪等）不能永远停在
      // 「进程活着但永不注册」—— 用户不会做任何操作。非终局失败按退避阶梯
      // 自动重跑 body，直到 machine_client 真的建出来；成功后停表。
      retry: true,
      on_retry: ({ attempt, delay_ms }) => {
        console.warn(
          `[relay] subsystem not started; auto-retry in ${Math.round(delay_ms / 1000)}s (attempt ${attempt})`,
        );
      },
    });
    ctx.start_relay_subsystem_()
      .catch((err) => console.warn("[relay] subsystem start failed:", err?.message));

    // --- D0(b): auto-respawn sessions that were active before the restart ---
    // Gated by D3: each LazyRespawn validates + heals the transcript before
    // launching --resume, so a stub can never be resumed blindly.
    //
    // Pending-respawn handoff (spec 2026-11-09-autoupdate-session-restore):
    // an install snapshots the live sessions before exit_fn kills every PTY.
    // Those PTY-exit handlers stamp status=stopped, so the boot reset above
    // leaves was_active_ids empty after an update; the snapshot is the only
    // surviving record. It is version-gated: the transient old-version
    // relaunch that install.sh tears down cannot consume it — only this
    // new-version boot can.
    const respawn_entries = CollectBootRespawnEntries_(ctx, {
      was_active_entries: was_active_ids.map((id) => ({
        id,
        last_active_at: boot_recency.get(id) ?? 0,
      })),
      current_version: server_version,
    });
    // Boot respawn budget (spec 2026-11-11-session-idle-suspend §4 D4): cap
    // the number of CLIs launched at once. The remainder stays resumable.
    // Recency: pre-reset value for was-active rows (the reset clobbered
    // last_active_at), snapshot value for pending-respawn rows.
    const partition = PartitionBootRespawn_(
      respawn_entries.map((e) => ({
        id: e.id,
        last_active_at: boot_recency.has(e.id) ? boot_recency.get(e.id) : e.last_active_at,
      })),
      config.boot_respawn_max ?? 20,
    );
    let respawned_n = 0;
    for (const id of partition.spawn) {
      const session = session_store.Get(id);
      // RespawnEligible_ must be checked AFTER the boot reset flipped these
      // sessions to {status:"stopped", pid:null}. It intentionally does NOT
      // look at status (that would reject everything) — it skips only deleted
      // records and ones a PTY is already attached to. See its docstring.
      if (!RespawnEligible_(session)) continue;
      // Per-session guard: one failed respawn (bad workspace perms, spawn
      // failure) must not cascade and strand the remaining sessions. The
      // stranded session stays on disk and is recoverable via manual ▶.
      try {
        // A WSL row's Linux leftovers are confirmed gone BEFORE its CLI starts, off the event loop (review 810,
        // round 2): the spawn path's own clear is a bounded freeze of every session, HTTP and WS request on a
        // distro that answers slowly — the boot's respawn of twenty rows deep. Not confirmed: the row is left
        // resumable and said so, never given a second CLI on one session.
        if (!(await ClearWslLeftoverAsync(session))) {
          console.warn(`[server] Auto-respawn ${id} refused: its WSL Linux side could not be confirmed ended`);
          continue;
        }
        LazyRespawn(ctx, id, session, HandlePtyData, HandlePtyExit);
        respawned_n += 1;
      } catch (err) {
        console.warn(`[server] Auto-respawn ${id} failed: ${err.message}`);
      }
    }
    if (respawned_n > 0) {
      console.log(`[server] Auto-respawned ${respawned_n} active session(s) after restart`);
    }
    // Over-budget sessions: they were active before the restart but spawning
    // them now would blow the memory budget. Keep them resumable (suspended).
    for (const id of partition.defer) {
      if (!session_store.Get(id)) continue;
      // D0(b) runs after listen: a client can cold-respawn a deferred session
      // in the window between listen and this continuation. Never clobber a
      // live PTY back to suspended — the sweep would then never manage it and
      // clients would render a dormant session that is still streaming
      // (review chunk-2 round-2 P3).
      if (ctx.pty_manager.IsAlive(id)) continue;
      session_store.Update(id, {
        status: "suspended",
        pid: null,
        agents: 0,
        bg: 0,
        pending_schedules: [],
      });
      // D0(b) runs after listen; a browser that reconnected mid-boot already
      // received the stopped row in its session list. Broadcast the transition
      // so it converges without a reload (same message as idle-suspend).
      Broadcast(ctx, MakeStatusMessage(id, "suspended", {
        bg: 0,
        agents: 0,
        pending_schedules: [],
      }));
    }
    if (partition.defer.length > 0) {
      console.log(`[server] Boot respawn budget: ${partition.spawn.length} spawned, ${partition.defer.length} left suspended (SESSIONDAE_BOOT_RESPAWN_MAX=${config.boot_respawn_max ?? 20})`);
    }
    // Structured storage v2 boot sweep (issue #6 / t-b13): the was-active
    // 强制集 walks the §6.1/§6.7 binary routing per session (migration-
    // pending / degraded restart / crash-window heal; idempotent forms
    // zero-spawn via BootWorkPending_). Sessions run as parallel microtask
    // workers, per-session serial (台账 #6); NOT awaited — §6.4 boot work
    // never blocks the respawn chain (log rows are durable; every form is
    // re-derivable by the next boot / on-activation worker).
    SpawnBootMigrations_(ctx, was_active_ids);
  });
