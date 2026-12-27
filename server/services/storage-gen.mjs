// web/server/services/storage-gen.mjs
//
// Shared storage_gen predicate for services-layer callers (pty-lifecycle /
// structured-tap). Dependency direction (routes/ws → services → utils)
// forbids services from importing the top-level session-store module, so
// the predicate queries the injected ctx.session_store instead. Pure stamp
// check — kill-switch gates stay at each call site (§5.2 flip-window /
// §5.3 retention have different gate semantics).
export function IsStructuredGen_(ctx, session_id) {
  return ctx.session_store?.Get(session_id)?.storage_gen === "structured";
}
