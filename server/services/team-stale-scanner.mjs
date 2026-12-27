// web/server/services/team-stale-scanner.mjs
//
// Periodic scanner that rolls in-progress tasks back to `pending` when both
// (a) the assignee's last_heartbeat is older than STALE_THRESHOLD_MS, AND
// (b) the assignee's PTY hasn't produced output recently (Y1 second-check).
//
// The PTY check exists because a teammate genuinely stuck on a tool-approval
// prompt has no heartbeat (its CLI loop is blocked) but its PTY is still
// alive — rolling that task back would orphan in-flight work.  See spec
// §Y1 / "stale 检测加 PTY 活动二次校验".
//
// The scanner intentionally swallows per-team errors so one bad team
// doesn't break the loop for everyone else.
import { ListTasks, RollbackStale } from "./team-task-store.mjs";
import { join } from "node:path";

const SCAN_INTERVAL_MS = 60_000;
const STALE_THRESHOLD_MS = 5 * 60 * 1000;

export class TeamStaleScanner {
  /**
   * @param {object} ctx          AppContext (needs ctx.pty_manager).
   * @param {import("./team-store.mjs").TeamStore} team_store
   */
  constructor(ctx, team_store) {
    if (!ctx) throw new Error("TeamStaleScanner: ctx required");
    if (!team_store) throw new Error("TeamStaleScanner: team_store required");
    this.ctx = ctx;
    this.team_store = team_store;
    this.timer = null;
    this.scan_interval_ms = SCAN_INTERVAL_MS;
    this.stale_threshold_ms = STALE_THRESHOLD_MS;
  }

  Start() {
    if (this.timer) return;
    this.timer = setInterval(
      () => this.Scan().catch((e) => console.warn(`[stale-scanner] ${e.message}`)),
      this.scan_interval_ms,
    );
    // Don't keep the event loop alive solely for the scanner.
    if (this.timer.unref) this.timer.unref();
  }

  Stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  TeamDir_(team_id) {
    return join(this.team_store.teams_root, team_id);
  }

  /**
   * One pass over all active teams.  Returns the list of rolled-back
   * { team_id, task_id, reason } records for visibility (also useful in tests).
   * @returns {Promise<Array<{ team_id: string, task_id: string, reason: string }>>}
   */
  async Scan() {
    const now = Date.now();
    const rolled_back = [];
    const teams = this.team_store.ListTeams().filter((t) => t.status === "active");
    for (const meta of teams) {
      try {
        const team_dir = this.TeamDir_(meta.id);
        const { tasks } = ListTasks(team_dir);
        for (const t of tasks) {
          if (t.status !== "in_progress") continue;
          if (!t.last_heartbeat) continue;
          if ((now - t.last_heartbeat) < this.stale_threshold_ms) continue;

          // Y1 second-check: PTY activity.  If the assignee's PTY has
          // produced output within the window, the agent is alive (likely
          // blocked on a tool-approval prompt) — preserve the claim.
          const member = (meta.member_sessions || []).find((m) => m.agent_id === t.assigned_to);
          if (member && this.ctx.pty_manager) {
            const last_out = this.ctx.pty_manager.GetLastOutputTs(member.session_id);
            if (last_out && (now - last_out) < this.stale_threshold_ms) continue;
          }

          // Pass min_heartbeat_age_ms so RollbackStale re-checks heartbeat
          // freshness *inside* the flock.  Without this re-check a worker
          // that bumped its heartbeat between our snapshot read above and
          // the lock acquisition below would have its task wrongly reclaimed
          // (spec §5.6 / I4).
          const r = await RollbackStale(team_dir, t.id, {
            min_heartbeat_age_ms: this.stale_threshold_ms,
          });
          if (r && r.ok) {
            rolled_back.push({ team_id: meta.id, task_id: t.id, reason: "heartbeat+pty stale" });
          }
        }
      } catch (e) {
        console.warn(`[stale-scanner] team ${meta.id} skipped: ${e.message}`);
      }
    }
    return rolled_back;
  }
}
