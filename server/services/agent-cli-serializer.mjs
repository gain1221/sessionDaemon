// web/server/services/agent-cli-serializer.mjs
//
// Step A — Web AgentDef → CLI BaseAgentDefinition JSON serializer.
// Spec §10.1. Synchronous (no await) — see §10.2.1: two consecutive
// session_store.Update calls must not be split by a microtask edge,
// otherwise LazyRespawn could read partial state.
//
// All caps live here so spec / tests / impl share one source of truth.

export const DESC_MAX_BYTES = 4 * 1024;       // 4KB
export const PROMPT_MAX_BYTES = 32 * 1024;    // 32KB
export const MODEL_MAX_LEN = 128;             // characters
export const TOOL_MAX_LEN = 64;               // characters per tool name
export const TOOLS_LEN_MAX = 100;             // tools[] length
export const TOTAL_MAX_BYTES = 64 * 1024;     // serialized def total — protects sessions.json from poison records

export class SerializeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "SerializeError";
  }
}

/**
 * Strip control characters except \n \r \t.
 * Range: U+0000 – U+0008, U+000B, U+000C, U+000E – U+001F, U+007F.
 * Sanitization runs on description / prompt / model / tool names so a poisoned
 * client cache cannot smuggle ANSI / control bytes into argv → CLI Zod.
 */
export function SanitizeText(s) {
  return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/**
 * Web AgentDef → plain object suitable for `--agents '{"<name>": <obj>}'`.
 *
 * Field map (web → CLI):
 *   description       → description
 *   body              → prompt
 *   model             → model               (omitted when falsy)
 *   allowed_tools     → tools               (snake_case → camelCase)
 *   disallowed_tools  → disallowedTools
 *   custom_instructions / source / scope → dropped
 *
 * MUST stay synchronous (no Promise, no await). Two consecutive
 * session_store.Update calls (agent_def_json then pid) cannot be split by a
 * microtask edge — see spec §10.2.1.
 */
/**
 * Validate + sanitize a client-cache agent snapshot (untrusted shape).
 *
 * Spec §8.3:
 *   - Reject any non-object / array / null input.
 *   - Reject when description / body missing or empty / oversize / wrong type.
 *   - Reject when model wrong type or > MODEL_MAX_LEN.
 *   - Reject when allowed_tools / disallowed_tools length > TOOLS_LEN_MAX.
 *   - Reject when a single tool name > TOOL_MAX_LEN.
 *   - Whitelist field rebuild — drops `__proto__` / unknown extras to defeat
 *     prototype pollution and field smuggling.
 *
 * Returns sanitized snapshot OR null on any validation failure (caller treats
 * null exactly like "no cache").
 *
 * MUST stay synchronous for the same reason as SerializeAgentForCli — see §10.2.1.
 */
export function ValidateAndSanitizeSnapshot_(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  if (typeof s.description !== "string" || s.description.length === 0) return null;
  if (Buffer.byteLength(s.description, "utf8") > DESC_MAX_BYTES) return null;
  if (typeof s.body !== "string" || s.body.length === 0) return null;
  if (Buffer.byteLength(s.body, "utf8") > PROMPT_MAX_BYTES) return null;
  if (s.model !== undefined && s.model !== null) {
    if (typeof s.model !== "string" || s.model.length > MODEL_MAX_LEN) return null;
  }
  for (const k of ["allowed_tools", "disallowed_tools"]) {
    const v = s[k];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.length > TOOLS_LEN_MAX) return null;
    if (!v.every((x) => typeof x === "string" && x.length <= TOOL_MAX_LEN)) return null;
  }
  // Whitelist field rebuild — drops any other property (incl. __proto__).
  return {
    description: s.description,
    body: s.body,
    model: s.model ?? null,
    allowed_tools: s.allowed_tools ?? null,
    disallowed_tools: s.disallowed_tools ?? null,
  };
}

export function SerializeAgentForCli(agent_def) {
  if (!agent_def) {
    throw new SerializeError("NULL_DEF", "agent_def is null");
  }

  const description = SanitizeText(agent_def.description ?? "");
  const prompt = SanitizeText(agent_def.body ?? "");

  if (description.length === 0) {
    throw new SerializeError(
      "EMPTY_DESCRIPTION",
      `Agent ${agent_def.name}: description 不能为空`,
    );
  }
  if (Buffer.byteLength(description, "utf8") > DESC_MAX_BYTES) {
    throw new SerializeError(
      "DESC_TOO_LARGE",
      `Agent ${agent_def.name}: description 超过 ${DESC_MAX_BYTES} 字节`,
    );
  }
  if (prompt.length === 0) {
    throw new SerializeError(
      "EMPTY_BODY",
      `Agent ${agent_def.name}: body 不能为空`,
    );
  }
  if (Buffer.byteLength(prompt, "utf8") > PROMPT_MAX_BYTES) {
    throw new SerializeError(
      "PROMPT_TOO_LARGE",
      `Agent ${agent_def.name}: body 超过 ${PROMPT_MAX_BYTES} 字节`,
    );
  }

  const out = { description, prompt };

  // model: sanitize + length cap. Client-cache path may submit stray
  // \u0000 / huge string that pollutes argv → CLI Zod blow-up. The lower-case
  // `inherit` sentinel means "use the session model", so do not serialize it
  // into the inline agent definition.
  if (agent_def.model) {
    const model = SanitizeText(agent_def.model).trim();
    if (model.length > MODEL_MAX_LEN) {
      throw new SerializeError(
        "MODEL_TOO_LARGE",
        `Agent ${agent_def.name}: model 超过 ${MODEL_MAX_LEN} 字符`,
      );
    }
    if (model.length > 0 && model !== "inherit") out.model = model;
  }

  // tools: map snake_case → camelCase. Web side stores allowed_tools /
  // disallowed_tools; CLI BaseAgentDefinition expects tools / disallowedTools.
  for (const [src, dst] of [
    ["allowed_tools", "tools"],
    ["disallowed_tools", "disallowedTools"],
  ]) {
    const arr = agent_def[src];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    if (arr.length > TOOLS_LEN_MAX) {
      throw new SerializeError(
        "TOOLS_TOO_MANY",
        `Agent ${agent_def.name}: ${src} 超过 ${TOOLS_LEN_MAX} 项`,
      );
    }
    const cleaned = arr.map((t) => SanitizeText(String(t)));
    if (cleaned.some((t) => t.length > TOOL_MAX_LEN)) {
      throw new SerializeError(
        "TOOL_NAME_TOO_LARGE",
        `Agent ${agent_def.name}: 某个 ${src} 名超过 ${TOOL_MAX_LEN} 字符`,
      );
    }
    out[dst] = cleaned;
  }

  // Final guardrail: serialized def must fit a sane upper bound so a single
  // poison record can't blow up sessions.json.
  const total = Buffer.byteLength(JSON.stringify(out), "utf8");
  if (total > TOTAL_MAX_BYTES) {
    throw new SerializeError(
      "DEF_TOO_LARGE",
      `Agent ${agent_def.name}: serialized def 超过 ${TOTAL_MAX_BYTES} 字节`,
    );
  }

  return out;
}
