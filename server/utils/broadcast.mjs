// web/server/utils/broadcast.mjs
//
// Mirror tap (cross-node-access m2-t3): every Broadcast / BroadcastSession
// call AND every WsSend unicast additionally fires the node-mirror tap
// (ctx.node_mirror_publish), which is installed at boot by
// web/server/services/node-mirror.mjs InstallNodeMirrorTap_. The tap is
// fire-and-forget and never throws — it is the publisher-side whitelist
// gate, the single source of truth for which S→C message types are
// mirrored to relay for cross-node viewing. The `try {} catch {}` wrap
// around each tap call is belt+suspenders: the tap itself is guaranteed
// not to throw (node-mirror.mjs wraps its entire body), but we wrap
// anyway so a future bug in the tap can never delay or break local
// broadcast (iron law §5.2).
//
// WsSend does NOT receive ctx, so the tap is wired via a module-level
// hook set by InstallNodeMirrorTap_ (services→utils is the allowed
// dependency direction; utils must not import services).
import {
  MakeDataMessage,
  MakeStatusMessage,
} from "../protocol.mjs";

const DATA_BATCH_MS = 16;
const STATUS_THROTTLE_MS = 100;

// Module-level tap hook for WsSend, which cannot receive ctx.
// Set by InstallNodeMirrorTap_ at boot. null = no tap installed
// (pre-m2-t9 boot, or unit tests without a ctx).
let ws_send_tap_ = null;

/**
 * Install (or clear) the WsSend tap. Called once at boot from
 * node-mirror.mjs InstallNodeMirrorTap_. Pass null to uninstall.
 * Belt+suspenders: only a real function is accepted; anything else
 * (undefined / strings / numbers) is treated as a no-op.
 */
export function SetWsSendTap_(fn) {
  ws_send_tap_ = typeof fn === "function" ? fn : null;
}

/** Send a JSON message to a single WebSocket client. */
export function WsSend(ws, msg) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
  }
  try { if (ws_send_tap_) ws_send_tap_(msg, null); } catch {}
}

/**
 * review 811 #8: whether a WS client is a LOCAL page (not a cross-node node-view browser).
 * `ws._node_view` is stamped by routes/node-handlers.mjs the moment the connection becomes a
 * node view — the flag itself belongs to that module, but every reader (Broadcast,
 * BroadcastSession, idle-suspend, node-api, pet-shell /open) asks the SAME question, so the
 * predicate lives here beside the other readers of it: one name for "would Broadcast reach it".
 */
export function IsLocalPageClient_(client) {
  return !client?._node_view;
}

/** Broadcast a JSON message to all connected WebSocket clients. */
export function Broadcast(ctx, msg) {
  const payload = JSON.stringify(msg);
  for (const client of ctx.wss.clients) {
    // Cross-node-access m2-t7b: node-view browsers (ws._node_view set by
    // routes/node-handlers.mjs) see ONLY the consumer's re-emitted remote
    // events, never A's local broadcasts — isolation both ways (a local
    // status/session-list broadcast would corrupt the remote-node view).
    if (client._node_view) continue;
    if (client.readyState === client.OPEN) {
      client.send(payload);
    }
  }
  try { ctx?.node_mirror_publish?.(msg, null); } catch {}
}

/**
 * §4.2.3 — Broadcast a JSON message to clients interested in session_id.
 * kind: "structured-event" / "data" / "snapshot" — 本期三类共用同一过滤策略
 * （按 session_id 过滤，无 kind 分支）。kind 为未来按消息类型细分预留（A7）。
 *
 * 方案甲红线：事件内容 verbatim —— payload 与 Broadcast 完全一致，只改发给谁。
 *
 * 过滤策略：
 *   client._interest_sessions == null（null OR undefined） → 未声明 = 全量
 *     （旧客户端兼容；m2-2 未合并 / 任何未声明 edge → undefined → 全量，
 *      绝不静默丢弃）
 *   client._interest_sessions.has(session_id) → 声明包含 = 投递
 *   else → 跳过
 */
export function BroadcastSession(ctx, session_id, msg, kind) {
  const payload = JSON.stringify(msg);
  for (const client of ctx.wss.clients) {
    // Cross-node-access m2-t7b: same isolation as Broadcast — node-view
    // browsers see only the consumer's re-emitted remote events, never A's
    // local per-session broadcasts (which would corrupt the remote-node view).
    if (client._node_view) continue;
    if (client.readyState !== client.OPEN) continue;
    const interests = client._interest_sessions;
    if (interests == null) { client.send(payload); continue; }
    if (interests.has(session_id)) { client.send(payload); continue; }
    // 不在声明集合内 → 跳过
  }
  try { ctx?.node_mirror_publish?.(msg, session_id); } catch {}
  return payload;
}

/**
 * Batched data broadcast — accumulates PTY output and flushes every DATA_BATCH_MS
 * to reduce WS frame count.
 */
export function BatchedBroadcastData(ctx, session_id, data) {
  let batch = ctx.data_batch.get(session_id);
  if (!batch) {
    batch = { chunks: [], timer: null };
    ctx.data_batch.set(session_id, batch);
  }
  batch.chunks.push(data);
  if (!batch.timer) {
    batch.timer = setTimeout(() => {
      const merged = batch.chunks.join("");
      batch.chunks.length = 0;
      batch.timer = null;
      if (merged) BroadcastSession(ctx, session_id, MakeDataMessage(session_id, merged), "data");
    }, DATA_BATCH_MS);
  }
}

/**
 * Synchronously flush every pending PTY data batch — used by
 * PreExitDrain so an autoupdate handoff or SIGTERM shutdown doesn't
 * drop the last 16 ms of terminal output that was waiting on the
 * BatchedBroadcastData timer.
 *
 * NOT load-bearing for the iron-rule (CLAUDE.md): pty-lifecycle.mjs
 * calls `session_storage.Append` BEFORE `BatchedBroadcastData`, so
 * these pending chunks are already persisted on disk and recoverable
 * via reconnect+snapshot. Draining here only avoids the visible
 * "missing last frame" gap on live tabs that won't reconnect — a UX
 * polish, not a data-preservation guarantee.
 *
 * Best-effort: timer is cleared, chunks merged + broadcast in one
 * frame; if Broadcast throws (closed ws), we still clear the entry so
 * a re-entry can't re-fire. Subsequent BatchedBroadcastData calls on
 * the same session start a fresh batch.
 */
export function FlushAllDataBatches(ctx) {
  if (!ctx || !ctx.data_batch) return;
  for (const [session_id, batch] of ctx.data_batch) {
    if (batch.timer) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }
    if (batch.chunks.length === 0) continue;
    const merged = batch.chunks.join("");
    batch.chunks.length = 0;
    if (!merged) continue;
    try { BroadcastSession(ctx, session_id, MakeDataMessage(session_id, merged), "data"); }
    catch (e) { console.warn(`[broadcast] flush ${session_id} failed: ${e.message}`); }
  }
}

/**
 * Throttled status broadcast — limits status update frequency to avoid
 * overwhelming clients during fast PTY output.
 */
export function ThrottledBroadcastStatus(ctx, session_id, status, extras, force = false) {
  const now = Date.now();
  const last = ctx.status_last_ts.get(session_id) || 0;
  if (!force && now - last < STATUS_THROTTLE_MS) return;
  ctx.status_last_ts.set(session_id, now);
  Broadcast(ctx, MakeStatusMessage(session_id, status, WithRunProjection(ctx, session_id, extras)));
}

/**
 * Status extras + the session's run projection (2026-10-14 interrupt spec
 * §6.1: every status broadcast carries run_owner / run_version / run_id /
 * run_aliases / pending_submission_ids / interrupt_mode). No registry (unit
 * ctx) = extras unchanged.
 */
export function WithRunProjection(ctx, session_id, extras = {}) {
  const registry = ctx.run_registry;
  if (!registry) return extras;
  registry.SetBackend(session_id, ctx.session_store?.Get(session_id)?.cli_backend_id ?? null);
  return { ...extras, ...registry.Projection(session_id) };
}
