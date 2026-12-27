// web/server/utils/id-validation.mjs
//
// Shared team/task/agent identifier format validation.  Used by both
// routes/team-api.mjs (HTTP-side gate) and ws/team-handlers.mjs (WS-side
// gate) so the two surfaces cannot drift.  Lives in utils/ per the
// architecture rule: routes/ and ws/ are sibling layers that may both
// call services/ and utils/, but must not import from each other.
//
// The strict v4 layout (8-4-4-4-12 hex with version=4 and variant=8/9/a/b)
// is safe for path-traversal mitigation: a 36-char hex-hyphen string
// contains neither ".." nor "/", so it cannot escape teams_root regardless
// of further structural checks.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function IsValidId(s) {
  return typeof s === "string" && UUID_RE.test(s);
}
