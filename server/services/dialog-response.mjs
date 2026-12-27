// web/server/services/dialog-response.mjs
//
// Structured dialog-response translation (bubble UI spec §5.3 / D8, plan s-9):
// the single centralized key-sequence table (OQ2) mapping native web dialog
// answers to PTY write-op sequences. Pure module — no ctx, no PTY writes;
// HandleDialogRespond (task s-12) owns the validation chain (request_id match
// against the tap's dialog_ state, IsAlive) and writes each op to the PTY
// ({data, submit:false} → pty_manager.Write; submit:true text segments →
// SubmitText_ paste-split semantics).
//
// Why server-side and table-driven (spec §5.3): one home for key-sequence
// knowledge (concentrated error-mapping principle), zero TUI knowledge in the
// client, behavior testable without any UI. The dialog payload carries the
// full option table — >9-option navigation needs it (the server has it; the
// response's index alone does not).
//
// OQ2 rows implemented here (s-9 + s-10 + s-11 scope):
//   - select, non-input, ≤9 options: [String(index+1)]
//     numeric direct-select (use-select-input.ts:255-281)
//     — payload.numeric_direct_select === false (preview 型 AUQ 标记,
//     CLI dialogStatusEmit 按 QuestionView.tsx:236 公式盖章)时:
//     [String(index+1), '\r'] — 数字仅导航聚焦 (PreviewQuestionView.tsx:
//     222-227),Enter 选择 (:211-213);与 >9 行 down×N+Enter 同语义族
//     (导航到目标 + Enter 提交)。absent = 数字直选,老 CLI 零变化。
//   - select, non-input, >9 options: ['\x1b[B'.repeat(index), '\r']
//     initial focus = first option (use-select-navigation.ts
//     createDefaultState), down × index steps + Enter submits the focused item
//   - select, input-type, input === initialValue (non-empty): down×index
//     focus + '\r' — Enter submits the focused pre-filled item. NEVER the
//     numeric key: `use-select-input.ts:265-277` makes a digit mean
//     auto-submit / focus-only depending on state the server cannot see, and
//     `use-select-input.ts:187-231` routes digits into the option's TextInput
//     once an input option holds focus (typed feedback came back as "ok4").
//   - select, input-type, input non-empty ≠ initialValue: down×index focus +
//     '\t' (Tab enters input mode, use-select-input.ts:171-175) + text segment
//     (submit:true — SubmitText_ semantics) + '\r'
//   - select, input-type, input empty/missing: [] (Y4 — protocol validation
//     layer drops it, zero keystrokes; the web UI disables empty submit)
//   - abort: kind-forked (inline-dialog-card spec §4.4) — elicitation and
//     prompt → ['\x03'] (today's interrupt semantics, zero regression: the
//     elicitation url-waiting exit button is a cancel-waiting interrupt and
//     the old-client Esc→abort path is unchanged; prompt's CLI-native cancel
//     IS ctrl+c → app:interrupt → onAbort → item.reject, a dialog-level
//     close — bare ESC there would leak to Chat chat:cancel, killing the
//     turn WITHOUT closing the dialog, R3); every other kind → ['\x1b']
//     (bare ESC = the CLI terminal user pressing Esc in a dialog:
//     confirm:no / select:cancel — a soft cancel of THIS request, the turn
//     survives). The pre-2026-09-16 note "Esc is double-tap-exit in
//     dialogs, unreliable" was factually WRONG (spec §3.4 reversal): the
//     double-tap-exit arm is ctrl+c/d (useExitOnCtrlCD, Dialog.tsx:45) —
//     a second \x03 inside the 800ms window exits the whole CLI process
//     and kills the session; the 500ms client respond cooldown cannot
//     cover that window. Bare ESC carries no such arm (BubbleInput's Esc
//     passthrough already sends '\x1b', precedent live).
//   - form accept (s-11, elicitation — payload.form.requestedSchema): per
//     field: value ops + '\x1b[B' (arrow-down is the dialog's only forward
//     key), then '\r' on the focused accept button. Field rows: text/number/
//     integer (incl. date/datetime formats) = raw text write, backspacing a
//     differing pre-filled default away first (typing appends to the prefill);
//     boolean = 'y'/'n' typeahead (sets, idempotent); single-select enum =
//     '\x1b[C' expand at the current value's index + vertical arrows + ' '
//     select-in-place; multi-select = '\x1b[C' expand at index 0 + per
//     symmetric-difference item: arrows + ' ' toggle, exited by a down-walk
//     to the last option (Enter would re-check a just-unchecked item).
//   - form decline (s-11, Y5): ['\x1b[B'.repeat(fields+1), '\r'] — each down
//     steps one slot through fields → accept → decline, Enter responds.
//     Decline is pure navigation; values are never consulted.
//
//   Plan-text deviation (recorded for review — same discipline as the Y4
//   correction above): plan OQ2 lines 26-27 specify per-field '\t' navigation,
//   a '\t'-based multi-select trailer, and enum-by-typing-the-value-text.
//   ElicitationDialog.tsx has NO Tab handler (0 /tab/i matches across the
//   component) — navigation is arrow-key only (handleNavigation :632-643;
//   left/right switch accept↔decline :646-648). Enum typeahead matches
//   LABELS, not values (:599), so oneOf schemas with title ≠ const would
//   never match value text. The rows above use the source-verified keys; the
//   keystroke COUNTS (one advance per field, fields+1 steps to decline)
//   match the plan exactly.
//
// A response kind with no table row translates to [] (dropped) — a half-built
// row must never emit partial keystrokes.

import { PASTE_THRESHOLD } from "./pty-submit.mjs";

// Numeric direct-select ceiling: with more than 9 options the number keys
// cannot reach item 10+ — navigation switches to arrow-down stepping from
// the initially-focused first option.
const SELECT_NUMERIC_MAX_ = 9;

const DOWN_ = "\x1b[B"; // arrow-down
const UP_ = "\x1b[A"; // arrow-up (enum accordion, toward earlier options)
const RIGHT_ = "\x1b[C"; // arrow-right (expands a collapsed enum/multi-select accordion)
const ENTER_ = "\r";
const TAB_ = "\t";
const ABORT_INTERRUPT_ = "\x03"; // Ctrl-C — elicitation/prompt abort arm (§4.4 fork)
const ABORT_ESCAPE_ = "\x1b"; // bare ESC — every other kind's abort arm (soft cancel)
const BS_ = "\x7f"; // backspace (clears a pre-filled text field one char at a time)
const SPACE_ = " "; // space (accordion toggle / select-in-place)

function Op_(data, submit = false) {
  return { data, submit };
}

function TranslateAbort_(kind) {
  if (kind === "elicitation" || kind === "prompt") return [Op_(ABORT_INTERRUPT_)];
  return [Op_(ABORT_ESCAPE_)];
}

// >9 focus ops: the first option is already focused, so reaching `index`
// takes exactly `index` arrow-down presses; a zero-length op (index 0) is
// dropped — an empty PTY write is a no-op either way.
function DownFocusOps_(index) {
  const down = DOWN_.repeat(index);
  return down.length > 0 ? [Op_(down)] : [];
}

// The op-emitting twin of SubmitText_ (pty-submit.mjs): the text segment
// carries submit:true (the s-12 consumer routes it through the paste-split
// write path); the trailing '\r' is immediate for short text and deferred
// 150ms for paste-split text — a '\r' in the same write as >800 text gets
// absorbed into the paste buffer ('\n', no submit; see pty-submit.mjs).
function EmitSubmitText_(text, emit_op, setTimeout_) {
  emit_op(Op_(text, true));
  if (text.length <= PASTE_THRESHOLD) {
    emit_op(Op_(ENTER_));
    return;
  }
  setTimeout_(() => emit_op(Op_(ENTER_)), 150);
}

/**
 * Build a submit_text_fn for TranslateDialogResponse_ (text segment emitter).
 * Mirrors SubmitText_'s injectable-timer pattern (pty-submit.mjs): tests
 * inject a fake timer to pin the 150ms deferred-'\r' split; the s-12 caller
 * uses the default (global setTimeout).
 *
 * @param {(fn: () => void, delay: number) => unknown} [setTimeout_]
 * @returns {(text: string, emit_op: (op: {data: string, submit: boolean}) => void) => void}
 */
export function MakeSubmitTextEmitter_(setTimeout_ = setTimeout) {
  return (text, emit_op) => EmitSubmitText_(text, emit_op, setTimeout_);
}

// Input-type select row (s-10 — R1/Y4).
//
// Focus is ALWAYS arrow-down stepping, never the numeric direct-select key.
// The numeric key is only safe for plain options: `use-select-input.ts:265-277`
// gives an input-type option three different behaviours depending on state the
// web server cannot see (pre-filled → auto-submit; allowEmptySubmitToCancel →
// auto-submit; otherwise focus-only), and `use-select-input.ts:187-231` routes
// EVERY key — digits included — to the option's TextInput once an input option
// holds focus. So a digit sent at an input option either submits an answer the
// user never typed, or lands inside the text field and corrupts the feedback
// (observed: the user typed "ok", the model received "ok4"). Arrow-down is
// unambiguous in both states (`use-select-input.ts:199-211` moves focus even
// while an input option is focused) and is the same mechanism the >9 row has
// always used.
function TranslateSelectInput_(index, option, response, submit_text_fn) {
  const input = response?.input;
  // Y4 (DoD ③): empty/missing input is dropped at the protocol validation
  // layer — zero keystrokes, never a PTY write. The web dialog disables
  // empty submit (c-10); this is the server's double-guard. No over-broad
  // allow rule: any keystroke would move the TUI's focus state.
  if (typeof input !== "string" || input.length === 0) return [];
  const focus_ops = DownFocusOps_(index);
  // Wire shape (§5.2, s-12): the input subtype rides NESTED on the option as
  // `option.input = { placeholder, initialValue, allowEmptySubmitToCancel }`
  // — the f-1 emitter contract, f-8 FlattenOptions_ output, c-5 store and
  // c-10 dialog all consume this shape. The TUI-internal FLAT shape
  // (`option.type === 'input'` + sibling fields) never appears on the wire.
  const initial = typeof option.input?.initialValue === "string" ? option.input.initialValue : "";
  if (input === initial) {
    // DoD ①: resubmitting the pre-filled value — focus it and let Enter
    // submit the focused item (the same submit-on-focused-item semantics the
    // >9 non-input row uses).
    return [...focus_ops, Op_(ENTER_)];
  }
  // DoD ②/④: focus the option, Tab into input mode, then the text segment
  // via the submit emitter — short text gets its '\r' inline, >800 text
  // splits ('\r' deferred 150ms).
  const emit = submit_text_fn ?? MakeSubmitTextEmitter_();
  const ops = [...focus_ops, Op_(TAB_)];
  emit(input, (op) => ops.push(op));
  return ops;
}

function TranslateSelect_(kind, payload, response, submit_text_fn) {
  const options = Array.isArray(payload?.options) ? payload.options : [];
  if (options.length === 0) return []; // no option table → index unverifiable → drop
  const index = response?.index;
  if (!Number.isInteger(index) || index < 0 || index >= options.length) return [];
  const option = options[index];
  // Input-option detection reads the WIRE nested shape (s-12): `option.input`
  // — an object present only on input-type rows. The previous flat check
  // (`option?.type === "input"`) matched the TUI-internal CustomSelect shape
  // that never travels on the wire, silently mis-translating every input-type
  // answer into a plain numeric select (typed text never reached the PTY).
  if (option?.input) {
    return TranslateSelectInput_(index, option, response, submit_text_fn);
  }
  if (options.length <= SELECT_NUMERIC_MAX_) {
    if (payload?.numeric_direct_select === false) {
      // preview-type AUQ (2026-09-22 spec §4.3): digit keys only navigate
      // (PreviewQuestionView.tsx:222-227), Enter selects (:211-213) — digit
      // focus + Enter, the same semantic family as the >9 row below
      // (navigate-to-target + Enter submit). Strict === false: absent / true /
      // any other value stays digit-only (absent = direct-select contract).
      return [Op_(String(index + 1)), Op_(ENTER_)];
    }
    return [Op_(String(index + 1))];
  }
  return [...DownFocusOps_(index), Op_(ENTER_)];
}

// spec 2026-09-24 §5 — select-multi row. Model: port of the elicitation
// MultiSelectFieldOps_ symmetric-difference (three deltas: no RIGHT_
// expand — SelectMulti is the mounted view itself; the diff walks digits /
// down-walk instead of accordion arrows; the trailer is the Submit-button
// path, not a collapse down-walk).
function TranslateSelectMulti_(kind, payload, response) {
  const options = Array.isArray(payload?.options) ? payload.options : [];
  if (options.length === 0) return []; // 校验:空表 → drop
  const indexes = response?.indexes;
  if (!Array.isArray(indexes)) return [];
  if (!indexes.every((i) => Number.isInteger(i) && i >= 0 && i < options.length)) return [];
  if (new Set(indexes).size !== indexes.length) return []; // 重复 → drop
  // 对称差分(value 口径——label-keyed 直配;__other__ 等非表内值自然滤除)
  const initial = new Set(
    (Array.isArray(payload?.selected_values) ? payload.selected_values : [])
      .map((v) => options.findIndex((o) => o?.value === v))
      .filter((i) => i >= 0),
  );
  const final = new Set(indexes);
  const diff = [];
  for (let i = 0; i < options.length; i++) {
    if (final.has(i) !== initial.has(i)) diff.push(i);
  }
  const ops = [];
  if (options.length <= SELECT_NUMERIC_MAX_) {
    for (const index of diff) ops.push(Op_(String(index + 1))); // digit toggle 升序(幂等由对称差分保证)
  } else {
    let prev = 0; // >9:down-walk + space(初始焦点第一项;§5.8 承袭焦点基线假设)
    for (const index of diff) {
      if (index - prev > 0) ops.push(Op_(DOWN_.repeat(index - prev)));
      ops.push(Op_(SPACE_));
      prev = index;
    }
  }
  // OQ-1 裁决 (i)-HOLDS(2026-09-24,spec §12):焦点规整尾拍——DOWN 家族,
  // 禁超发。TUI 列表 = wire options + 1(__other__ 尾项无条件追加,
  // QuestionView.tsx :166-235):≤9 族 digit 不动焦点(仍初始项 0);>9 族
  // walk 止于最后 SPACE 项 j(diff 空 j=0)。从 TUI 索引 i 到 Submit 聚焦 =
  // (len − i) 个 DOWN 到末项 + 1 个 DOWN 触发 setIsSubmitFocused
  // (use-multi-select-state.ts :303-309)→ 总数 len + 1 − i。
  // 硬约束:Submit 聚焦后再 DOWN → isFooterFocused(:301-302)→ footer 的
  // ENTER 误触 onRespondToClaude(QuestionView.tsx :118-151)——DOWN 计数
  // 必须不多不少(锚点 @ sessionDae ae7b43b)。
  const focus = options.length > SELECT_NUMERIC_MAX_ && diff.length > 0 ? diff[diff.length - 1] : 0;
  ops.push(Op_(DOWN_.repeat(options.length + 1 - focus)), Op_(ENTER_)); // ENTER 在 Submit 聚焦 → onSubmit → nextQuestion(:362-366)
  return ops; // diff 空 → 只发尾拍(§5.6 幂等收敛;两族 DOWN 计数同为 len+1)
}

// ---------------------------------------------------------------------------
// Elicitation form row (s-11). The dialog payload carries the whole
// ElicitRequestParams under `form` (spec §5.2): { message, requestedSchema:
// { properties, required } }. Field order = Object.entries(properties)
// insertion order — the same order the TUI builds schemaFields from
// (ElicitationDialog.tsx:200-207). All form ops are submit:false plain
// writes: text never shares an op with '\r' (the leave key is arrow-down),
// so the paste-split path is never needed here — unlike the select input row.
// ---------------------------------------------------------------------------

// Schema predicates — mirrors of elicitationValidation.ts (isEnumSchema:43,
// isMultiSelectEnumSchema:52) and ElicitationDialog.tsx:26/252 (isTextField
// minus the enum exclusion). Ported, not imported: this module is
// dependency-free server JS.
function IsEnumSchema_(schema) {
  return schema?.type === "string" && (Array.isArray(schema?.enum) || Array.isArray(schema?.oneOf));
}

function IsMultiSelectSchema_(schema) {
  return (
    schema?.type === "array" &&
    schema?.items !== null &&
    typeof schema?.items === "object" &&
    (Array.isArray(schema.items.enum) || Array.isArray(schema.items.anyOf))
  );
}

function IsTextSchema_(schema) {
  return ["string", "number", "integer"].includes(schema?.type) && !IsEnumSchema_(schema);
}

// Option lists in accordion order (getEnumValues / getMultiSelectValues,
// elicitationValidation.ts:67-112) — the accordion indexes options by this
// exact order, so index math here is index math there.
function EnumValues_(schema) {
  if (Array.isArray(schema?.oneOf)) {
    return schema.oneOf.map((item) => (item !== null && typeof item === "object" ? item.const : undefined));
  }
  if (Array.isArray(schema?.enum)) return schema.enum;
  return undefined;
}

function MultiSelectValues_(schema) {
  const items = schema?.items;
  if (Array.isArray(items?.anyOf)) {
    return items.anyOf.map((item) => (item !== null && typeof item === "object" ? item.const : undefined));
  }
  if (Array.isArray(items?.enum)) return items.enum;
  return undefined;
}

// Per-field value ops. Contract: null = the value cannot be driven safely →
// drop the whole response; {ops, leaves} = the ops that set the field, and
// whether those ops already moved focus off the field (the multi-select
// toggle walk exits through its own collapse-down, ElicitationDialog.tsx:509-
// 516 — an extra down after it would overshoot into decline).
function TextFieldOps_(schema, value) {
  if (value === undefined || value === "") return { ops: [], leaves: false }; // optional + unanswered → leave as-is
  if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) return null;
  const text = String(value);
  const has_default = schema?.default !== undefined && schema?.default !== null && typeof schema?.default !== "object";
  const initial = has_default ? String(schema.default) : undefined;
  if (initial !== undefined && text === initial) return { ops: [], leaves: false }; // the prefill already IS the answer
  const ops = [];
  // The focused TextInput starts holding the default (syncTextInput,
  // ElicitationDialog.tsx:209-218/260-273) and typing APPENDS to it — a
  // different answer must backspace the prefill away first.
  if (initial !== undefined && initial.length > 0) ops.push(Op_(BS_.repeat(initial.length)));
  ops.push(Op_(text));
  return { ops, leaves: false };
}

function BooleanFieldOps_(schema, value) {
  if (value === undefined) return { ops: [], leaves: false };
  if (typeof value !== "boolean") return null;
  // y/n typeahead SETS the value (ElicitationDialog.tsx:672-674) — an
  // idempotent set, unlike the space toggle, so defaults need no special case.
  return { ops: [Op_(value ? "y" : "n")], leaves: false };
}

function EnumFieldOps_(schema, value) {
  const list = EnumValues_(schema);
  if (list === undefined || list.length === 0) return null; // no option table → target index unverifiable → drop
  if (value === undefined) return { ops: [], leaves: false };
  if (typeof value !== "string" || !list.includes(value)) return null;
  if (value === schema?.default) return { ops: [], leaves: false }; // already selected
  // Right expands the accordion focused on the current value's index (or the
  // first option) — startIdx semantics, ElicitationDialog.tsx:693-706; arrows
  // step to the target (down :570-576 / up :562-568 — never past an end: down
  // at the last option or up at the first collapses instead of stepping);
  // space selects and collapses in place (:580-586). Index navigation, not
  // typeahead: typeahead matches LABELS (:599), so oneOf schemas with
  // title ≠ const would never match the value text.
  const start = typeof schema?.default === "string" ? Math.max(0, list.indexOf(schema.default)) : 0;
  const target = list.indexOf(value);
  const ops = [Op_(RIGHT_)];
  if (target > start) ops.push(Op_(DOWN_.repeat(target - start)));
  else if (target < start) ops.push(Op_(UP_.repeat(start - target)));
  ops.push(Op_(SPACE_));
  return { ops, leaves: false };
}

function MultiSelectFieldOps_(schema, value) {
  const list = MultiSelectValues_(schema);
  if (list === undefined || list.length === 0) return null;
  if (value === undefined) return { ops: [], leaves: false };
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && list.includes(item))) return null;
  // The answer array is the FINAL selected set; the TUI starts at the schema
  // default. Space toggles both ways (ElicitationDialog.tsx:518-535), so the
  // toggles are the symmetric difference between the two, visited in
  // ascending index order. The exit is a down-walk to the last option — one
  // more down there collapses and advances (:509-516). Enter is NOT a safe
  // exit: it re-checks a just-unchecked item (:536-544).
  const initial = Array.isArray(schema?.default)
    ? new Set(schema.default.filter((item) => typeof item === "string" && list.includes(item)))
    : new Set();
  const final = new Set(value);
  const diff = [];
  for (let i = 0; i < list.length; i++) {
    if (final.has(list[i]) !== initial.has(list[i])) diff.push(i);
  }
  if (diff.length === 0) return { ops: [], leaves: false };
  const ops = [Op_(RIGHT_)]; // expand — multi-select startIdx is always 0 (:699-702)
  let prev = 0;
  for (const index of diff) {
    if (index - prev > 0) ops.push(Op_(DOWN_.repeat(index - prev)));
    ops.push(Op_(SPACE_));
    prev = index;
  }
  ops.push(Op_(DOWN_.repeat(list.length - prev))); // walk to the last option; the final down collapses + advances
  return { ops, leaves: true };
}

// Field dispatch mirrors the dialog's own branches: boolean (:658),
// enum/multi-select (:680), text via isTextField-minus-enum (:252). Any other
// schema type has no TUI branch to drive → drop.
const FIELD_TABLE_ = {
  boolean: BooleanFieldOps_,
  enum: EnumFieldOps_,
  multi: MultiSelectFieldOps_,
  text: TextFieldOps_,
};

function ClassifyField_(schema) {
  if (IsMultiSelectSchema_(schema)) return "multi";
  if (IsEnumSchema_(schema)) return "enum";
  if (schema?.type === "boolean") return "boolean";
  if (IsTextSchema_(schema)) return "text";
  return undefined;
}

function TranslateFormAccept_(fields, required, values) {
  if (values === null || typeof values !== "object" || Array.isArray(values)) return [];
  // Mirror of validateRequired (ElicitationDialog.tsx:731-743): a required
  // field with no value can never pass the TUI's accept gate (:608) — the
  // response is dropped at the protocol layer instead (Y4 double-guard).
  for (const name of required) {
    if (typeof name !== "string") continue;
    const value = values[name];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return [];
  }
  const ops = [];
  for (const field of fields) {
    const row = FIELD_TABLE_[ClassifyField_(field.schema)];
    if (row === undefined) return [];
    const result = row(field.schema, values[field.name]);
    if (result === null) return [];
    ops.push(...result.ops);
    // Arrow-down is the universal leave key: it navigates off any focused
    // field — including one being text-edited (:486/:632-643) — and from the
    // last field it focuses accept (:324).
    if (!result.leaves) ops.push(Op_(DOWN_));
  }
  ops.push(Op_(ENTER_)); // focus sits on accept — Enter submits (:607)
  return ops;
}

function TranslateFormDecline_(fields) {
  // From the initial focus (first field :208, or the accept button on
  // zero-field forms :160) each down steps one slot through fields → accept →
  // decline (:314-327); Enter on decline responds (:627-628). fields+1 downs
  // from field[0]; the same formula yields exactly 1 down from the
  // initially-focused accept button when there are no fields.
  return [Op_(DOWN_.repeat(fields.length + 1)), Op_(ENTER_)];
}

function TranslateForm_(kind, payload, response, submit_text_fn) {
  const requested = payload?.form?.requestedSchema;
  if (requested === null || typeof requested !== "object" || Array.isArray(requested)) return [];
  const properties = requested.properties;
  if (properties === null || typeof properties !== "object" || Array.isArray(properties)) return [];
  const fields = Object.entries(properties).map(([name, schema]) => ({ name, schema }));
  if (response?.action === "decline") return TranslateFormDecline_(fields); // decline is pure navigation — values are never consulted
  if (response?.action !== "accept") return []; // 'cancel' travels as the abort kind (Ctrl-C for elicitation under the §4.4 fork), not a form action
  const required = Array.isArray(requested.required) ? requested.required : [];
  return TranslateFormAccept_(fields, required, response?.values);
}

// The OQ2 key-sequence table — single source (review focus: no inline
// per-branch duplication of key logic; every row lives here).
const RESPONSE_TABLE_ = {
  abort: TranslateAbort_,
  select: TranslateSelect_,
  "select-multi": TranslateSelectMulti_,
  form: TranslateForm_,
};

/**
 * Translate a native dialog response into a PTY write-op sequence.
 *
 * @param {string}  kind            dialog kind from the tui_dialog payload;
 *                                  forwarded to rows (rows are payload- and
 *                                  response-driven, not dialog-kind-driven)
 * @param {object}  payload         the open dialog's content payload (option
 *                                  table; ElicitRequestParams under form)
 * @param {object}  response        client answer per §5.3:
 *                                  {kind:'select', index, input?}
 *                                  | {kind:'form', action:'accept'|'decline',
 *                                    values?}
 *                                  | {kind:'abort'}
 * @param {Function} [submit_text_fn] long-text paste-split hook
 *                                  (SubmitText_ semantics; consumed by the
 *                                  select input row)
 * @returns {Array<{data: string, submit: boolean}>} exact write sequence;
 *          [] = dropped (malformed / unknown / undrivable)
 */
export function TranslateDialogResponse_(kind, payload, response, submit_text_fn) {
  if (response === null || typeof response !== "object") return [];
  const row = RESPONSE_TABLE_[response.kind];
  if (row === undefined) return [];
  return row(kind, payload, response, submit_text_fn);
}

// ---------------------------------------------------------------------------
// Semantic respond arm (spec 2026-10-04 §3.2/§5.1, plan b-1) — the OSC 9996
// frame builder consumed by the b-3 input-handlers fork (dialog_.payload
// .semantic_respond === true → frame instead of the keystroke table above;
// the fallback translation chain stays frozen, zero logic change above).
//
// Y-B: rid/action come from the respond ENVELOPE (request_id + kind), never
// from response payload fields. Frame shape (§3.2):
// \x1b]9996;<base64(JSON)>\x07, JSON = {rid, qi, values, action, seq, text?}
// — one atomic PTY write, no 150ms followup drain (that is the fallback
// path's). text (§5.3, spec 2026-10-08) rides ONLY when a non-empty string
// and NEVER on abort (builder-side defensive discard); empty/absent = the
// five-field form, old-CLI byte-identical.
// ---------------------------------------------------------------------------

export const SEMANTIC_RESPOND_OSC_CODE = 9996;
const SEMANTIC_RESPOND_ACTION_TABLE_ = new Map([
  ["select", "answer"], ["select-multi", "answer"], ["abort", "abort"],
]);
export function ResolveSemanticRespondAction_(kind) {
  return SEMANTIC_RESPOND_ACTION_TABLE_.get(kind) ?? null;
}
export function BuildSemanticRespondFrame_({ rid, qi, values, action, seq, text }) {
  // §5.3 (spec 2026-10-08): text rides the frame ONLY when a non-empty
  // string (empty/absent = the five-field form, old-CLI byte-identical),
  // and NEVER on abort (caller contract: abort carries no text — builder-
  // side defensive discard, the non-empty check does not exempt abort).
  const json = JSON.stringify(
    typeof text === "string" && text !== "" && action !== "abort"
      ? { rid, qi, values, action, seq, text }
      : { rid, qi, values, action, seq },
  );
  return `\x1b]${SEMANTIC_RESPOND_OSC_CODE};${Buffer.from(json, "utf8").toString("base64")}\x07`;
}

// ---------------------------------------------------------------------------
// dispatch reply 响应归一化（spec 2026-12-14 §4.1）。
//
// 主会话经 session_dispatch_reply 传进来的 response 没有任何类型约束（CLI 侧
// schema 是 z.record(z.string(), z.unknown())），实测模型传的是 index:"0"
// 字符串 —— 落到 TranslateSelect_ 的 Number.isInteger 守卫上被静默丢弃，
// 调用方却回 ok:true（issue #77）。这里把「能不能翻译」前置成一次显式判定：
// 归一化成功才有资格写 PTY，失败一律 invalid_response，由调用方回 ok:false。
//
// 宽容边界：接受纯数字字符串（向前兼容正在运行的旧主会话），新 CLI schema
// 收紧后不再产生。
// ---------------------------------------------------------------------------

const RESPONSE_KINDS_ = new Set(["select", "select-multi", "abort", "form"]);
const MAX_INPUT_TEXT_LEN_ = 2000;

/** semantic 通道门禁（CLI 能力握手 + win32 ConPTY 丢 9996 帧）。 */
export function ShouldUseSemanticRespond_(payload, is_win32) {
  return payload?.semantic_respond === true && !is_win32;
}

/** number（非负整数）或 /^\d+$/ 字符串 → 整数；其余 null。 */
function CoerceIndex_(v) {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
}

function Invalid_() {
  return { ok: false, reason: "invalid_response" };
}

/**
 * 校验 + 归一化一份 dispatch 形态的 dialog 响应（index / indexes 口径）。
 *
 * @param {object} payload 挂起 dialog 的 wire payload（options 表）
 * @param {unknown} response 主会话传来的响应
 * @returns {{ok:true, response:object} | {ok:false, reason:"invalid_response"}}
 */
export function NormalizeDialogResponse_(payload, response) {
  if (response === null || typeof response !== "object" || Array.isArray(response)) return Invalid_();
  const kind = response.kind;
  if (!RESPONSE_KINDS_.has(kind)) return Invalid_();

  const options = Array.isArray(payload?.options) ? payload.options : [];
  const out = { kind };

  if (kind === "select") {
    if (options.length === 0) return Invalid_(); // 无选项表 → index 不可判定
    const index = CoerceIndex_(response.index);
    if (index === null || index >= options.length) return Invalid_();
    out.index = index;
  } else if (kind === "select-multi") {
    if (!Array.isArray(response.indexes)) return Invalid_();
    const indexes = [];
    for (const raw of response.indexes) {
      const i = CoerceIndex_(raw);
      if (i === null || i >= options.length) return Invalid_();
      if (indexes.includes(i)) return Invalid_(); // 重复 → 语义不明
      indexes.push(i);
    }
    out.indexes = indexes;
  } else if (kind === "form") {
    const action = response.action;
    if (action !== "accept" && action !== "decline") return Invalid_();
    out.action = action;
    if (action === "accept") {
      const values = response.values;
      if (values === null || typeof values !== "object" || Array.isArray(values)) return Invalid_();
      out.values = values;
    }
  }
  // abort：不需要 index / values

  // escape hatch 自由文本：仅 answer 类（select / select-multi）可带 —— 与 WS
  // 路径的 `action === "answer"` 门同口径。abort 永不校验也永不携带；form 走
  // 按键臂不消费 input，多余字段直接忽略（不校验、不携带）。
  if (response.input !== undefined && (kind === "select" || kind === "select-multi")) {
    if (typeof response.input !== "string") return Invalid_();
    const trimmed = response.input.trim();
    if (trimmed.length > MAX_INPUT_TEXT_LEN_) return Invalid_();
    if (trimmed.length > 0) out.input = trimmed;
  }

  if (response.question_index !== undefined) {
    const qi = CoerceIndex_(response.question_index);
    if (qi === null) return Invalid_();
    out.question_index = qi;
  }

  return { ok: true, response: out };
}

/**
 * 归一化响应 → 语义帧的 values 数组（CLI 侧按 value 字符串匹配选项）。
 * 入参必须是 NormalizeDialogResponse_ 的产物：未归一化的 index（字符串等）
 * 一律 null，调用方据此回 invalid_response，绝不静默写空帧。
 *
 * @returns {string[] | null} null = 不可判定（选项缺 value / 响应未归一化）
 */
export function BuildSemanticRespondValues_(payload, response) {
  if (response === null || typeof response !== "object") return null;
  const options = Array.isArray(payload?.options) ? payload.options : [];
  const value_of = (i) => {
    const opt = options[i];
    return opt && typeof opt.value === "string" ? opt.value : null;
  };
  if (response.kind === "abort") return [];
  if (response.kind === "select") {
    if (!Number.isInteger(response.index)) return null;
    const v = value_of(response.index);
    return v === null ? null : [v];
  }
  if (response.kind === "select-multi") {
    if (!Array.isArray(response.indexes)) return null;
    const values = [];
    for (const i of response.indexes) {
      if (!Number.isInteger(i)) return null;
      const v = value_of(i);
      if (v === null) return null;
      values.push(v);
    }
    return values;
  }
  return null;
}
