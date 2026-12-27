// web/server/services/wheel-debug-logger.mjs
//
// Passive sink for wheel-synth anomaly events (issue #323).
//
// The client records buffer.active.type transitions and wheel-handler gate
// drops to a bounded ring, drains it via the `wheel-debug-event` WS message,
// and this service appends them to ~/.sessionDae/wheel-debug.log as JSONL.
//
// Properties:
//   - Zero traffic in healthy state. The client only sends on anomaly, so
//     the file stays empty/absent on a healthy install.
//   - 1 MB rotation. When the file crosses MAX_BYTES, it is renamed to
//     wheel-debug.log.1 (overwriting any previous archive) and a fresh file
//     starts. One archive keeps the most recent burst without unbounded disk.
//   - Defensive: any fs error is caught and logged — never breaks the WS
//     handler path. A diagnostic sink that crashes the server would be worse
//     than no sink.
//
// Opt out via ~/.claude/settings.json env SESSIONDAE_WHEEL_DEBUG=0.

import { appendFileSync, renameSync, statSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 1_000_000; // 1 MB
const MAX_EVENTS_PER_MESSAGE = 100; // cap to prevent abuse

export class WheelDebugLogger {
  /**
   * @param {string} data_dir — ~/.sessionDae
   * @param {boolean} enabled — false = drop all events silently
   */
  constructor(data_dir, enabled = true) {
    this.path_ = join(data_dir, "wheel-debug.log");
    this.archive_path_ = join(data_dir, "wheel-debug.log.1");
    this.enabled_ = enabled;
    this.data_dir_ = data_dir;
  }

  /**
   * Append a batch of events. Each event is a {kind, ts, session_id, ...}
   * object from the client. We tag with server-received ts and write JSONL.
   *
   * @param {Array<{kind: string, ts: number, session_id?: string}>} events
   * @param {string} [fallback_session_id] — used when event lacks session_id
   */
  Append(events, fallback_session_id = null) {
    if (!this.enabled_ || !Array.isArray(events) || events.length === 0) return;
    try {
      this.RotateIfNeeded_();
      const received_at = Date.now();
      const lines = [];
      for (const e of events.slice(0, MAX_EVENTS_PER_MESSAGE)) {
        if (!e || typeof e !== "object" || typeof e.kind !== "string") continue;
        const sid = typeof e.session_id === "string" && e.session_id
          ? e.session_id
          : fallback_session_id;
        lines.push(JSON.stringify({
          ...e,
          session_id: sid,
          received_at,
        }));
      }
      if (lines.length === 0) return;
      appendFileSync(this.path_, lines.join("\n") + "\n");
    } catch (err) {
      // Never let the diagnostic sink break the WS handler path.
      console.error("[wheel-debug] append failed:", err.message);
    }
  }

  RotateIfNeeded_() {
    try {
      if (!existsSync(this.path_)) return;
      const st = statSync(this.path_);
      if (st.size < MAX_BYTES) return;
      try {
        renameSync(this.path_, this.archive_path_);
      } catch {
        // Rename may fail if the archive is held open by a `tail -f`; ignore.
      }
    } catch {
      // statSync failure (race with cleanup) — treat as no rotation needed.
    }
  }
}
