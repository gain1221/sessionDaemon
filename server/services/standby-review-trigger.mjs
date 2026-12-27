// web/server/services/standby-review-trigger.mjs
//
// The trigger id of ONE review comment (M3), and how to read it back: the GitLab reader names each comment's
// trigger with the first, and the wake's context asks the second which comment a trigger points at (a cited
// comment is kept when the budget gets tight). The two used to agree only by one of them ending its id with
// ":n<id>" and the other matching that suffix (review 810 #9) — a format change on either side would have
// silently trimmed the very comment that woke the coordinator. Both sides depend on this module now.
//
// Pure and dependency-free: the reader and the context both import it, so it may import neither.

/** The trigger id of review comment `note_id` on `project`'s MR / issue (`target`: "!<iid>" or "#<iid>"). */
export function ReviewTriggerId(project, target, note_id) {
  return `gitlab:${project}${target}:n${note_id}`;
}

/** The note id a trigger id of that shape names, or null (another kind of trigger, a malformed id). */
export function ReviewTriggerNoteId(trigger_id) {
  const m = /^gitlab:.*:n(\d+)$/.exec(String(trigger_id ?? ""));
  return m == null ? null : m[1];
}
