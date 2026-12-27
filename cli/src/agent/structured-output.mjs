// sessionDae/cli/src/agent/structured-output.mjs
//
// StructuredOutput 合成工具（对齐 Claude Code --json-schema 的 SyntheticOutputTool）：
//   - 当 --json-schema 提供时，把 schema 作为 StructuredOutput 工具的 input_schema；
//   - 模型调用该工具时校验入参，校验通过则记录 structured_output 并结束本轮；
//   - 内置一个覆盖常用 JSON Schema 关键字的轻量校验器（不引入第三方依赖）。

export const STRUCTURED_OUTPUT_TOOL_NAME = "StructuredOutput";
export const STRUCTURED_OUTPUT_PROMPT =
  "Use this tool to return your final response in the requested structured format. " +
  "You MUST call this tool exactly once at the end of your response to provide the structured output.";

export const STRUCTURED_OUTPUT_TOOL_DEFINITION = Object.freeze({
  name: STRUCTURED_OUTPUT_TOOL_NAME,
  description: "Return structured output in the requested format",
});

export const STRUCTURED_OUTPUT_SUCCESS_TEXT = "Structured output provided successfully";

function IsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function DeepEqual_(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!DeepEqual_(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!DeepEqual_(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function TypeName_(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

export function MatchesJsonType_(value, type) {
  const t = String(type || "");
  if (t === "any") return true;
  if (t === "integer") return typeof value === "number" && Number.isInteger(value);
  if (t === "number") return typeof value === "number" && Number.isFinite(value);
  if (t === "object") return IsPlainObject(value);
  if (t === "array") return Array.isArray(value);
  if (t === "string") return typeof value === "string";
  if (t === "boolean") return typeof value === "boolean";
  if (t === "null") return value === null;
  return true;
}

function ResolveRef_(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
  let cur = root;
  for (const raw_part of ref.slice(2).split("/")) {
    const part = raw_part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!IsPlainObject(cur) && !Array.isArray(cur)) return null;
    cur = cur[part];
    if (cur === undefined) return null;
  }
  return cur;
}

function ValidateNode_(root, schema, value, path, errors, depth) {
  if (errors.length >= 50 || depth > 40) return;
  if (schema === true || schema === null || schema === undefined) return;
  if (schema === false) {
    errors.push(`${path}: 不允许任何值`);
    return;
  }
  if (!IsPlainObject(schema)) return;

  if (typeof schema.$ref === "string") {
    const target = ResolveRef_(root, schema.$ref);
    if (target === null) errors.push(`${path}: 无法解析 $ref ${schema.$ref}`);
    else ValidateNode_(root, target, value, path, errors, depth + 1);
  }

  if (schema.nullable === true && value === null) return;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length > 0 && !types.some((t) => MatchesJsonType_(value, t))) {
      errors.push(`${path}: 期望类型 ${types.join("|")}，实际为 ${TypeName_(value)}`);
      return;
    }
  }

  if (Object.prototype.hasOwnProperty.call(schema, "const") && !DeepEqual_(value, schema.const)) {
    errors.push(`${path}: 必须等于 ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((v) => DeepEqual_(value, v))) {
    errors.push(`${path}: 必须是 ${schema.enum.map((v) => JSON.stringify(v)).join(" / ")} 之一`);
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: 字符串长度不能小于 ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${path}: 字符串长度不能大于 ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: 不匹配模式 ${schema.pattern}`);
      } catch { /* 无效 pattern 忽略 */ }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: 不能小于 ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: 不能大于 ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: 必须大于 ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      errors.push(`${path}: 必须小于 ${schema.exclusiveMaximum}`);
    }
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      const q = value / schema.multipleOf;
      if (Math.abs(q - Math.round(q)) > 1e-9) errors.push(`${path}: 必须是 ${schema.multipleOf} 的倍数`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: 数组元素不能少于 ${schema.minItems} 个`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${path}: 数组元素不能多于 ${schema.maxItems} 个`);
    }
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (DeepEqual_(value[i], value[j])) {
            errors.push(`${path}: 数组元素必须唯一`);
            i = value.length;
            break;
          }
        }
      }
    }
    if (schema.items !== undefined) {
      if (Array.isArray(schema.items)) {
        for (let i = 0; i < value.length; i++) {
          const sub = schema.items[i];
          if (sub !== undefined) ValidateNode_(root, sub, value[i], `${path}[${i}]`, errors, depth + 1);
        }
      } else {
        for (let i = 0; i < value.length; i++) {
          ValidateNode_(root, schema.items, value[i], `${path}[${i}]`, errors, depth + 1);
        }
      }
    }
  }

  if (IsPlainObject(value)) {
    const props = IsPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push(`${path}.${key}: 缺少必填字段`);
        }
      }
    }
    if (typeof schema.minProperties === "number" && Object.keys(value).length < schema.minProperties) {
      errors.push(`${path}: 字段数量不能少于 ${schema.minProperties}`);
    }
    if (typeof schema.maxProperties === "number" && Object.keys(value).length > schema.maxProperties) {
      errors.push(`${path}: 字段数量不能多于 ${schema.maxProperties}`);
    }
    for (const [key, v] of Object.entries(value)) {
      const key_path = `${path}.${key}`;
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        ValidateNode_(root, props[key], v, key_path, errors, depth + 1);
      } else if (schema.additionalProperties === false) {
        errors.push(`${key_path}: 不允许出现未定义字段`);
      } else if (IsPlainObject(schema.additionalProperties)) {
        ValidateNode_(root, schema.additionalProperties, v, key_path, errors, depth + 1);
      }
    }
  }

  if (schema.allOf !== undefined && Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) ValidateNode_(root, sub, value, path, errors, depth + 1);
  }
  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((sub) => {
      const sub_errors = [];
      ValidateNode_(root, sub, value, path, sub_errors, depth + 1);
      return sub_errors.length === 0;
    });
    if (!ok) errors.push(`${path}: 不满足 anyOf 中的任何一项`);
  }
  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const sub of schema.oneOf) {
      const sub_errors = [];
      ValidateNode_(root, sub, value, path, sub_errors, depth + 1);
      if (sub_errors.length === 0) matches++;
    }
    if (matches !== 1) errors.push(`${path}: 必须且只能满足 oneOf 中的一项（当前匹配 ${matches} 项）`);
  }
  if (schema.not !== undefined) {
    const sub_errors = [];
    ValidateNode_(root, schema.not, value, path, sub_errors, depth + 1);
    if (sub_errors.length === 0) errors.push(`${path}: 不能匹配 not 指定的 schema`);
  }
}

/** 校验结构化输出值；返回 { ok, errors }。 */
export function ValidateStructuredOutput_(schema, value) {
  const errors = [];
  ValidateNode_(schema || {}, schema || {}, value, "$", errors, 0);
  return { ok: errors.length === 0, errors };
}

/** 校验根 JSON Schema 是否可用于 StructuredOutput 工具。返回错误信息或空字符串。 */
export function CheckStructuredOutputSchema_(schema) {
  if (!IsPlainObject(schema)) return "JSON Schema 必须是对象";
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.includes("object")) return "JSON Schema 根类型必须为 object";
  }
  if (schema.properties !== undefined && !IsPlainObject(schema.properties)) {
    return "JSON Schema properties 必须是对象";
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((x) => typeof x !== "string")) {
      return "JSON Schema required 必须是字符串数组";
    }
  }
  return "";
}

export function CreateStructuredOutputToolDefinition_(schema) {
  const input_schema = {
    ...(IsPlainObject(schema) ? schema : {}),
    type: "object",
  };
  if (!IsPlainObject(input_schema.properties)) input_schema.properties = {};
  return {
    ...STRUCTURED_OUTPUT_TOOL_DEFINITION,
    input_schema,
  };
}

export const _Internal = { DeepEqual_, ResolveRef_ };
