// web/server/services/structured-wire-encoder.mjs
//
// Encodes a StructuredEvent (output of OscStructuredStreamParser, spec §4.2.1)
// into a StructuredWireRecord per spec §4.5. Adds wire-record-level fields
// the parser does not produce:
//   - id:           CLI-native event id preserved when present (non-empty
//                   string — issue #40: the /v3 rail and the disk/snapshot
//                   rail must share ONE id namespace, or the client's
//                   live↔snapshot id reconciliation can never match); fresh
//                   randomUUID (node:crypto) only as the fallback when the
//                   CLI event carries no id
//   - session_id:   web local session id (passed to NewStructuredWireEncoder)
//   - turn:         "<sessionId>:0" (spec §4.5 line "继承当前 localSessionId:0")
//   - time:         CLI event time when finite, else Date.now() (B7)
//   - seq:          per-session monotonic counter (per-instance state)
//
// metadata handling (spec §4.5 + §4.2.2 code hint):
//   - metadata.source = "claude_cli" ALWAYS, no fallback (CLI is the only
//     structured source — spec §4.5 key decision "方向 A")
//   - Preserves any metadata.osc_id/osc_seq/osc_total set by the parser on
//     reassembled sharded events (see osc-structured-stream-parser.mjs
//     ReassembleGroup_ — line 177-185)
//   - Preserves any other metadata fields the CLI emitter set
//
// Type validation (spec §4.5 11-type union + 气泡 spec D9 tui_dialog +
// C1 批二 task_end/todo_update/queue_state — 15-type union):
//   - Throws on missing/unknown type rather than silently emitting a malformed
//     record. Defensive boundary per spec §6 ("不中断后续解析" applies to the
//     parser, not the encoder — encoder is invoked once per parsed event so a
//     throw surfaces a contract violation between CLI emitter and wire schema).
//     The flush loop (relay-machine-client _FlushSessionOutput) isolates the
//     throw per-event so one undecodable record cannot kill a whole batch.
//
// Spec: docs/superpowers/specs/2026-08-01-observation-stream-param-sharing-design.md
//   §4.2.2 (encoder interface) + §4.5 (wire format schema) + §7.2
//   (structural invariants — 12 type + nullable content fields per type;
//   C1 批二 ③ spec 2026-09-25 widened the type count 12→15)

import { randomUUID } from "node:crypto";

// Spec §4.5 type union (11) + 气泡 spec D9 (tui_dialog) + C1 批二
// (task_end / todo_update / queue_state, spec 2026-09-25 §6.2 ③) — exactly
// 15 types. Drift here is caught by structured-wire-encoder.test.mjs "type
// field list is exactly the 15 spec types" test. The relay wire consumers
// must accept the SAME set in lockstep: relay-server v3SessionRoutes
// MESSAGE_TYPE_ENUM (schema boundary rejects unknown) + relay-app
// StructuredRecordType / coerceType (unknown coerces to system). A new type
// is a three-repo change, never encoder-only.
const VALID_TYPES = new Set([
  "user_message",
  "assistant_message",
  "tool_call",
  "tool_result",
  "status_change",
  "task_started",
  "task_progress",
  "task_notification",
  "param_change",
  "error",
  "system",
  "tui_dialog",
  "task_end",
  "todo_update",
  "queue_state",
]);

// Factory mirrors the removed heuristic converter's (localSessionId)
// pattern: per-session state (seq counter) lives in closure scope, not module
// scope, so independent sessions get independent counters. Spec §4.2.2 code
// hint lists `function Encode(event: StructuredEvent): WireRecord` — the
// factory returns an object whose `Encode` method matches that signature on a
// per-session basis. Free-function form with module-level Map<sessionId, seq>
// would leak state across call sites; factory form is symmetric with the
// existing converter and keeps the seq counter co-located with the session.
export function NewStructuredWireEncoder(sessionId) {
  let seq_ = 0;

  function Encode(event) {
    const type = event?.type;
    if (!type || !VALID_TYPES.has(type)) {
      throw new Error(
        `invalid StructuredEvent: type must be one of the 15 spec §4.5 types (incl. bubble-D9 tui_dialog + C1-batch2 task_end/todo_update/queue_state), got ${JSON.stringify(type)}`,
      );
    }

    // Allocate seq BEFORE returning so the counter is consumed only on
    // success. A throw above leaves seq_ untouched (verified by test
    // "after a throw, seq is NOT consumed (no holes in monotonic sequence)").
    seq_ += 1;

    // B7 (2026-09-02 write-path quality spec §3.2): preserve the CLI event's
    // own time when it is a finite number — unconditional Date.now()
    // re-stamping destroyed the original event time (relay audit found 12,850
    // time-regression instances). Fall back to encode-time Date.now() only
    // when the CLI time is missing or not a finite number.
    const time =
      typeof event?.time === "number" && Number.isFinite(event.time)
        ? event.time
        : Date.now();

    // metadata.source always "claude_cli" (overwrites any source the CLI
    // emitter may have set — spec §4.5 key decision "无 fallback"). osc_*
    // fields and any other CLI-set metadata pass through unchanged. Spread
    // order matters: event.metadata first, then `source` last to guarantee
    // the override.
    const metadata = {
      ...(event.metadata || {}),
      source: "claude_cli",
    };

    return {
      // Issue #40: preserve the CLI-native event id — the /v3 rail and the
      // disk/snapshot rail (structured.log, bridge snapshots) must share ONE
      // id namespace; re-minting here put live and snapshot records in
      // different namespaces, so the client's id-keyed dedup/quadrant
      // reconciliation could never match. CLI ids are globally unique, so
      // the /v3 localId echo-dedup is unaffected. randomUUID() remains the
      // single minting point for events that genuinely carry no id.
      id:
        typeof event?.id === "string" && event.id
          ? event.id
          : randomUUID(),
      session_id: sessionId,
      turn: `${sessionId}:0`,
      time,
      seq: seq_,
      type,
      // Optional passthrough (2026-08-21 observation-stream redesign spec §段3
      // 变更二): CLI emitter attaches message_id (assistant message lifecycle)
      // and status ('streaming' | 'complete'). Unvalidated — the whitelist
      // governs type only. When absent the value is undefined and
      // JSON.stringify omits the key from the serialized record.
      message_id: event.message_id,
      status: event.status,
      // Root-level agent attribution passthrough (2026-11-02 mobile-agent-sheet
      // spec): the relay mirror link encrypts the ENTIRE wire_record and
      // relay-app reads it back to attribute events to subagents. Dropping
      // these keys re-attributed subagent events (e.g. subagent thinking) to
      // the main session. Optional + verbatim like message_id/status — when
      // absent they are undefined and JSON.stringify omits the key.
      agent_id: event.agent_id,
      agent_type: event.agent_type,
      parent_agent_id: event.parent_agent_id,
      // Per spec §4.5 all content fields are optional ("字段都 optional"),
      // so missing content is acceptable — normalize to {} for downstream
      // consumers that assume record.content is an object.
      content: event.content || {},
      metadata,
    };
  }

  return { Encode };
}
