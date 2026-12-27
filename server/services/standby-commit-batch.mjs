// web/server/services/standby-commit-batch.mjs
//
// The one bridge between the event log and the running projection: append a batch, then fold exactly what the log
// wrote — a replayed batch key appends nothing and applies nothing (review 810 #42: "append, then apply" was copied
// into every standby writer; the gitlab reader and the lessons proposer share this one, the older writers still
// carry their own identical copies and can move here one at a time). Pure plumbing: no policy lives here.

/**
 * Append `events` under `batch` to `log` and apply what was appended to `projection`. Returns the log's Append
 * result ({appended, events, segment}) — `appended === 0` means the batch key was seen before and nothing moved.
 */
export function CommitBatch(log, projection, batch, events) {
  const r = log.Append(batch, events);
  if (r.appended > 0) projection.Apply(r.events.map((e) => ({ ...e, segment: r.segment })));
  return r;
}
