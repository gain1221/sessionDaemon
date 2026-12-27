// web/server/services/model-image-support.mjs
//
// Shared model → image-input capability mapping. The SINGLE source of truth
// for which upstream models accept image input, stamped into
// ~/.pi/agent/models.json (by pi-models-sync.mjs) as each entry's `input`
// field.
//
// Why this exists: pi gates image support on `model.input.includes("image")`
// (pi/packages/coding-agent/src/core/tools/read.ts:88). A models.json entry
// with no `input` field defaults to ["text"] (text-only) in pi's loader
// (model-registry.ts:621), so every platform model showed "does not support
// images" regardless of which one the user picked. Stamping the correct
// `input` here fixes that.
//
// Why an EXACT-ID Set, not a prefix table (the sibling model-context-window.mjs
// uses prefixes): image capability is NOT consistent within a model family on
// the platform deployment. qwen3.7-max-2026-06-08 supports images but bare
// qwen3.7-max does not; the whole glm-* family is text-only while
// claude-*/kimi-* of similar vintage are vision-capable. A prefix match would
// mislabel the text-only siblings. Exact ids are the only honest mapping.
//
// Default for UNKNOWN ids (incl. future upstream additions we haven't probed):
// ["text"]. Rationale: defaulting to text fails safe — pi silently omits a
// dropped image. Defaulting to image would send an illegal multimodal request
// to a text-only model and trigger a hard upstream 400.
//
// How this table was built (authoritative): each id was probed by POSTing a
// real 48×48 RGB PNG to legacy-gateway.sessiondae.invalid. HTTP 200 → image-capable; HTTP 400
// "not a VLM" / "only supports text modality" → text-only. Do NOT trust pi's
// bundled opencode-go.models.ts — that table describes opencode.ai's
// deployment, whose model capabilities differ from our platform.
//
// To probe a NEW model id, send a small valid PNG to the upstream and read the
// status (200 = add it below; 400 capability error = leave it off):
//   curl -sS -o /dev/null -w '%{http_code}\n' "$ANTHROPIC_BASE_URL/v1/messages" \
//     -H "x-api-key: $ANTHROPIC_AUTH_TOKEN" -H 'anthropic-version: 2023-06-01' \
//     -H 'content-type: application/json' -d '{"model":"<id>","max_tokens":16,
//     "messages":[{"role":"user","content":[{"type":"image","source":{"type":
//     "base64","media_type":"image/png","data":"<base64-png>"}},{"type":"text",
//     "text":"hi"}]}]}'

/**
 * Model ids confirmed (by live probe against legacy-gateway.sessiondae.invalid) to accept
 * image input. Anything NOT in this set is treated as text-only.
 */
export const IMAGE_CAPABLE_IDS = Object.freeze(
  new Set([
    "claude-opus-4.6-vertex",
    "claude-opus-4.7-vertex",
    "claude-opus-4.8-vertex",
    "claude-sonnet-4.6-vertex",
    "claude-haiku-4-5",
    "gpt-5.4",
    "gpt-5.5",
    "claude-gpt-5.4-high",
    "claude-gpt-5.5-high",
    "kimi-k2.5",
    "kimi-k2.6",
    "kimi-k2.7-code",
    "qwen3.7-plus",
    "qwen3.7-max-2026-06-08",
  ]),
);

/**
 * Resolve the `input` capability array for a model id. Returns
 * ["text", "image"] for known image-capable ids, ["text"] otherwise
 * (including unknown / unprobed ids — fail safe to text-only).
 *
 * @param {string} model_id
 * @returns {("text"|"image")[]}
 */
export function ImageInputForModelId(model_id) {
  const id = String(model_id || "");
  return IMAGE_CAPABLE_IDS.has(id) ? ["text", "image"] : ["text"];
}
