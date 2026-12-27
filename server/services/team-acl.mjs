// web/server/services/team-acl.mjs
//
// In-memory ACL + per-team mutex registry for Agent Teams.
//
// - `token_map` provides O(1) auth lookup for incoming HTTP requests carrying
//   `X-SessionDae-Team-Token`.  When a team is dissolved its token is removed
//   from the map; subsequent requests with that token return null and are
//   rejected by route handlers.
//
// - `mutex_map` provides per-team serialization for the operations that
//   read-modify-write meta.json: spawn_teammate, reassign_lead, and the
//   drift path of re-register (when session_id changes after restart).
//
// Both maps are deliberately process-local: they do NOT survive restart.
// On boot, `team-store` re-hydrates token_map from disk by scanning teams/
// directories.  Mutex state is rebuilt lazily on first GetMutex call.
import { Mutex } from "async-mutex";
import { timingSafeEqual } from "node:crypto";

// team_token is 64 hex chars (32 bytes from team-store.GenToken).  Anything
// else fails length-check below and short-circuits.
const TOKEN_BYTES = 32;
const TOKEN_HEX_LEN = TOKEN_BYTES * 2;

export class TeamAcl {
  constructor() {
    /** @type {Map<string, { team_id: string, status: string }>} */
    this.token_map = new Map();
    /** @type {Map<string, import("async-mutex").Mutex>} */
    this.mutex_map = new Map();
  }

  /**
   * Register a team's token and create its mutex if absent.
   * @param {string} team_id
   * @param {string} token
   * @param {string} [status="active"]
   */
  RegisterTeam(team_id, token, status = "active") {
    if (!team_id || !token) throw new Error("RegisterTeam: team_id and token required");
    this.token_map.set(token, { team_id, status });
    if (!this.mutex_map.has(team_id)) this.mutex_map.set(team_id, new Mutex());
  }

  /**
   * Mark a team dissolved — remove its token so further auth lookups miss.
   * The mutex is kept so any in-flight operation can complete and graceful
   * leave-team flows still serialize correctly.
   * @param {string} team_id
   * @param {string} token
   */
  MarkDissolved(team_id, token) {
    if (token) this.token_map.delete(token);
    // intentionally keep mutex_map entry
  }

  /**
   * Lookup the team a token belongs to.
   *
   * C-2: O(N) constant-time comparison instead of Map.get to avoid leaking
   * token characters through string-hash timing.  N is the number of active
   * teams (typically < a dozen), so the cost is negligible compared to the
   * surrounding I/O.  External `/reassign-lead` is the highest-risk path —
   * it's reachable from the browser and accepts this token directly.
   *
   * @param {string} token
   * @returns {{ team_id: string, status: string } | null}
   */
  Lookup(token) {
    if (typeof token !== "string" || token.length !== TOKEN_HEX_LEN) return null;
    let incoming;
    try { incoming = Buffer.from(token, "hex"); }
    catch { return null; }
    if (incoming.length !== TOKEN_BYTES) return null;
    let match = null;
    for (const [stored, entry] of this.token_map) {
      if (stored.length !== TOKEN_HEX_LEN) continue;
      let stored_buf;
      try { stored_buf = Buffer.from(stored, "hex"); }
      catch { continue; }
      if (stored_buf.length !== TOKEN_BYTES) continue;
      if (timingSafeEqual(stored_buf, incoming) && !match) match = entry;
      // Intentionally iterate the whole map even after match — keeps timing
      // independent of which slot the token sits in.
    }
    return match;
  }

  /**
   * Get (or lazily create) the per-team mutex.  Returns the same Mutex on
   * every call for a given team_id, so callers can `await mutex.runExclusive`.
   * @param {string} team_id
   * @returns {import("async-mutex").Mutex}
   */
  GetMutex(team_id) {
    if (!team_id) throw new Error("GetMutex: team_id required");
    let mu = this.mutex_map.get(team_id);
    if (!mu) {
      mu = new Mutex();
      this.mutex_map.set(team_id, mu);
    }
    return mu;
  }
}
