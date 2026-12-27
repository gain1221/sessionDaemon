// services/node-api-headers.mjs — which request headers a cross-node API call may carry.
//
// The cross-node proxy (routes/node-api.mjs → node-view-consumer NodeApiRequest → relay → the target node's
// relay-machine-client loopback fetch) historically carried only {method, path, body}. One header must now
// cross (personal-assistant design §10 item 6, option a): the standby OWNER TOKEN, so the assistant page
// can write from webai / another machine. The credential is still the token itself — the relay only
// carries it; standby never treats "came through the relay" as a credential (a forwarded request lands as
// a local request, which standby reads as a reader without the token).
//
// TWO rules, one per end — they are not the same rule:
//
//   1. The VIEWER side (routes/node-api.mjs, PickForwardedHeaders) is a whitelist: a header crosses the relay
//      only when it is named in FORWARDED_NODE_API_HEADERS below, only on the paths it is scoped to, and only
//      as a single-line string of bounded size. Adding a header here is a deliberate act: name it, scope it to
//      the paths that need it.
//   2. The TARGET side (relay-machine-client's loopback bridge, FilterBridgeHeaders) is the pass-through main
//      introduced: every header of the relay request reaches the loopback request EXCEPT the ones a sender
//      could smuggle identity or framing with (NEVER_BRIDGED, x-forwarded-*, x-sessiondae-*), and the scoped
//      ones, which it lets through only where PickForwardedHeaders would. An old or hostile sender can
//      therefore send other headers, but never those, and never the owner token off its paths.

const MAX_VALUE_BYTES = 512;

// A dot segment, raw or percent-encoded ("..", "%2e%2e", ".%2e", "%2E."): the target's fetch resolves it, so
// "/api/standby/../sessions" would really request /api/sessions (M1 review P3-2). Such paths carry nothing.
const DOT_SEGMENT_RE = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|\?|#|$)/i;

// The pathname the target's loopback fetch will request (WHATWG URL resolution), or null when unparsable.
function ResolvedPathname_(path) {
  try {
    return new URL(path, "http://node-api.invalid").pathname;
  } catch {
    return null;
  }
}

// header name (lower-case) → the dispatch paths (path + raw query) it may ride on.
export const FORWARDED_NODE_API_HEADERS = Object.freeze({
  "x-standby-owner-token": /^\/api\/standby(?:[/?]|$)/,
});

/**
 * The forwardable subset of `headers` for a call to `path`: only the named headers, only on their own
 * paths, only single-line string values of bounded size. Keys are matched case-insensitively and returned
 * lower-case. Never throws; anything unexpected yields {}.
 */
export function PickForwardedHeaders(path, headers) {
  const out = {};
  if (typeof path !== "string" || headers == null || typeof headers !== "object") return out;
  const lower = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof k === "string") lower[k.toLowerCase()] = v;
  }
  for (const [name, path_re] of Object.entries(FORWARDED_NODE_API_HEADERS)) {
    const v = lower[name];
    if (typeof v !== "string" || v === "") continue;
    if (/[\r\n\0]/.test(v)) continue;
    if (Buffer.byteLength(v, "utf8") > MAX_VALUE_BYTES) continue;
    // The scope must hold for the path as WRITTEN and as the target will RESOLVE it — and a path with a dot
    // segment never carries a header at all, whatever it resolves to.
    if (DOT_SEGMENT_RE.test(path)) continue;
    const resolved = ResolvedPathname_(path);
    if (resolved == null || !path_re.test(path) || !path_re.test(resolved)) continue;
    out[name] = v;
  }
  return out;
}

// Never crossing into the bridge request, whatever the envelope says (rebase onto main, 2026-12-14): main forwards
// the caller's headers to the loopback request (which carries the internal credential, written last); these are the
// ones that would let a sender smuggle identity or framing — a cookie, the hop-by-hop / framing family, the
// forwarded-for family, this server's own x-sessiondae-* credentials.
const NEVER_BRIDGED = new Set(["cookie", "host", "content-length", "transfer-encoding", "connection", "keep-alive", "upgrade", "te", "trailer", "proxy-authorization", "forwarded"]);

/**
 * The headers of a relay node-api request that reach the loopback bridge request: the caller's own (main's design),
 * minus NEVER_BRIDGED / x-forwarded-* / x-sessiondae-*, minus any value with CR/LF/NUL or over the size cap — and the
 * scoped ones (FORWARDED_NODE_API_HEADERS, e.g. the standby owner token) only on their own paths. Pure.
 */
export function FilterBridgeHeaders(path, headers) {
  const out = {};
  if (headers == null || typeof headers !== "object") return out;
  for (const [k, v] of Object.entries(headers)) {
    if (typeof k !== "string" || typeof v !== "string") continue;
    const name = k.toLowerCase();
    if (!/^[a-z0-9-]+$/.test(name)) continue;
    if (NEVER_BRIDGED.has(name) || name.startsWith("x-forwarded-") || name.startsWith("x-sessiondae-")) continue;
    if (Object.prototype.hasOwnProperty.call(FORWARDED_NODE_API_HEADERS, name)) continue; // scoped: below
    if (/[\r\n\0]/.test(v) || Buffer.byteLength(v, "utf8") > MAX_VALUE_BYTES) continue;
    out[k] = v;
  }
  return { ...out, ...PickForwardedHeaders(path, headers) };
}
