// web/server/services/standby-redact.mjs
//
// Credential redaction for anything that may be persisted or echoed (review M5). The repo convention puts
// tokens in remote URLs (https://oauth2:<token>@host/...), so any error message carrying git arguments — or
// the config GET handing agent.json back to a reader — would leak them. One regex, one deep walker.

// scheme://userinfo@host → scheme://***@host. The userinfo never has a legitimate reader outside git.
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi;

export function RedactText(value) {
  return typeof value === "string" ? value.replace(URL_USERINFO_RE, "$1***@") : value;
}

// A structural copy with every string redacted (arrays/objects walked; other values untouched).
export function RedactDeep(value) {
  if (typeof value === "string") return RedactText(value);
  if (Array.isArray(value)) return value.map(RedactDeep);
  if (value != null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = RedactDeep(v);
    return out;
  }
  return value;
}