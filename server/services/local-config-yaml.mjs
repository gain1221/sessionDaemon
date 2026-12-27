// sessionDae/server/services/local-config-yaml.mjs
//
// 零依赖的轻量 YAML 子集解析/序列化，供应用自有配置 ~/.sessiondae/.sedae-config.yaml 使用。
// 支持：块映射、块序列、嵌套映射/序列、流式数组/对象（JSON 兼容）、单双引号字符串、
// 注释、布尔/数字/null 标量、简单块标量；足够覆盖配置文件与手工编辑场景。
// 不支持锚点/别名/标签/多文档；遇到非法结构会抛出 Error（调用方转为 LOCAL_CONFIG_INVALID）。

function IsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function StripYamlComment_(text) {
  const s = String(text ?? "");
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (quote === '"' && c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function UnquoteKey_(raw) {
  const s = String(raw ?? "").trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/** 找 key: value 中未加引号且后接空白/行尾的冒号。 */
function SplitKeyValue_(content) {
  const s = String(content ?? "");
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (quote === '"' && c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ":") {
      const next = s[i + 1];
      if (next === undefined || /\s/.test(next)) {
        return { key: UnquoteKey_(s.slice(0, i)), value: s.slice(i + 1).trim() };
      }
    }
  }
  return null;
}

function SplitFlowItems_(inner) {
  const parts = [];
  let cur = "";
  let quote = "";
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      cur += c;
      if (quote === '"' && c === "\\" && i + 1 < inner.length) { cur += inner[++i]; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "[" || c === "{") { depth++; cur += c; continue; }
    if (c === "]" || c === "}") { depth = Math.max(0, depth - 1); cur += c; continue; }
    if (c === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim() || parts.length > 0) parts.push(cur.trim());
  return parts.filter((x) => x !== "");
}

function ParseScalar_(raw) {
  const text = StripYamlComment_(String(raw ?? "")).trim();
  if (text === "") return "";
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\"); }
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith("[") && text.endsWith("]")) {
    // 先尝试按 JSON 解析（支持带引号的字符串/嵌套对象）；失败再按逗号切分
    try { return JSON.parse(text); } catch { /* flow yaml subset */ }
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return SplitFlowItems_(inner).map((part) => ParseScalar_(part));
  }
  if (text.startsWith("{") && text.endsWith("}")) {
    try { return JSON.parse(text); } catch { /* flow yaml subset */ }
    const inner = text.slice(1, -1).trim();
    if (!inner) return {};
    const out = {};
    for (const part of SplitFlowItems_(inner)) {
      const kv = SplitKeyValue_(part);
      if (!kv) continue;
      out[kv.key] = ParseScalar_(kv.value);
    }
    return out;
  }
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  if (/^(null|Null|NULL|~)$/.test(text)) return null;
  if (/^[-+]?(?:0|[1-9]\d*)$/.test(text)) {
    const n = Number(text);
    if (Number.isSafeInteger(n)) return n;
  }
  if (/^[-+]?(?:\d+\.\d+|\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return Number(text);
  return text;
}

function ParseTokens_(source) {
  const text = String(source ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const tokens = [];
  let line_no = 0;
  for (const raw_line of text.split("\n")) {
    line_no++;
    if (!raw_line.trim()) continue;
    if (/^\s*#/.test(raw_line)) continue;
    if (/^[ \t]*---[ \t]*(?:#.*)?$/.test(raw_line)) continue;
    if (/^[ \t]*\.\.\.[ \t]*(?:#.*)?$/.test(raw_line)) break;
    const m = /^([ \t]*)(.*)$/.exec(raw_line);
    const indent_raw = m[1];
    if (indent_raw.includes("\t")) {
      const err = new Error(`YAML 第 ${line_no} 行缩进不能使用 Tab`);
      err.line = line_no;
      throw err;
    }
    const content = m[2].trimEnd();
    if (!content.trim()) continue;
    tokens.push({ indent: indent_raw.length, content, line: line_no });
  }
  return tokens;
}

function IsSeqItem_(content) {
  return content === "-" || content.startsWith("- ");
}

function ParseBlock_(tokens, start, indent) {
  if (start >= tokens.length) return [null, start];
  const first = tokens[start];
  if (first.indent < indent) return [null, start];
  if (IsSeqItem_(first.content)) {
    const arr = [];
    let i = start;
    while (i < tokens.length && tokens[i].indent === indent && IsSeqItem_(tokens[i].content)) {
      const rest = tokens[i].content === "-" ? "" : tokens[i].content.slice(2).trim();
      i++;
      if (rest === "") {
        if (i < tokens.length && tokens[i].indent > indent) {
          const [val, next] = ParseBlock_(tokens, i, tokens[i].indent);
          arr.push(val);
          i = next;
        } else {
          arr.push(null);
        }
        continue;
      }
      // 序列项为内联映射（"- key: value"）时，把后续更深的行合并进来
      const kv = SplitKeyValue_(rest);
      if (kv && !rest.startsWith("[") && !rest.startsWith("{")) {
        const obj = {};
        if (kv.value === "") {
          if (i < tokens.length && tokens[i].indent > indent + 2) {
            const [val, next] = ParseBlock_(tokens, i, tokens[i].indent);
            obj[kv.key] = val;
            i = next;
          } else {
            obj[kv.key] = null;
          }
        } else {
          obj[kv.key] = ParseScalar_(kv.value);
        }
        while (i < tokens.length && tokens[i].indent > indent && !IsSeqItem_(tokens[i].content)) {
          const more = SplitKeyValue_(tokens[i].content);
          if (!more) break;
          const item_indent = tokens[i].indent;
          i++;
          if (more.value === "") {
            if (i < tokens.length && tokens[i].indent > item_indent) {
              const [val, next] = ParseBlock_(tokens, i, tokens[i].indent);
              obj[more.key] = val;
              i = next;
            } else {
              obj[more.key] = null;
            }
          } else {
            obj[more.key] = ParseScalar_(more.value);
          }
        }
        arr.push(obj);
        continue;
      }
      arr.push(ParseScalar_(rest));
    }
    return [arr, i];
  }

  const obj = {};
  let i = start;
  while (i < tokens.length && tokens[i].indent === indent) {
    if (IsSeqItem_(tokens[i].content)) break;
    const kv = SplitKeyValue_(tokens[i].content);
    if (!kv) {
      const err = new Error(`YAML 第 ${tokens[i].line} 行格式无效（缺少 key: value）`);
      err.line = tokens[i].line;
      throw err;
    }
    if (!kv.key) {
      const err = new Error(`YAML 第 ${tokens[i].line} 行缺少键名`);
      err.line = tokens[i].line;
      throw err;
    }
    const item_indent = tokens[i].indent;
    i++;
    if (kv.value === "") {
      if (i < tokens.length && tokens[i].indent > item_indent) {
        const [val, next] = ParseBlock_(tokens, i, tokens[i].indent);
        obj[kv.key] = val;
        i = next;
      } else {
        obj[kv.key] = null;
      }
      continue;
    }
    if (/^[|>][+-]?$/.test(kv.value)) {
      const folded = kv.value.startsWith(">");
      const parts = [];
      while (i < tokens.length && tokens[i].indent > item_indent) {
        parts.push(tokens[i].content);
        i++;
      }
      obj[kv.key] = folded ? parts.join(" ").trim() : parts.join("\n");
      continue;
    }
    obj[kv.key] = ParseScalar_(kv.value);
  }
  return [obj, i];
}

/** 解析 YAML 文本为 JS 值；非法时抛 Error。 */
export function ParseYaml_(text) {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  if (!src.trim()) throw new Error("YAML 内容为空");
  const trimmed = src.trim();
  // JSON 是 YAML 的子集：整体为 JSON 对象/数组时直接解析（兼容旧 config.json 内容）
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try { return JSON.parse(trimmed); } catch { /* fall through to block YAML parser */ }
  }
  const tokens = ParseTokens_(src);
  if (tokens.length === 0) throw new Error("YAML 内容为空");
  const [value, next] = ParseBlock_(tokens, 0, tokens[0].indent);
  if (next < tokens.length) {
    const err = new Error(`YAML 第 ${tokens[next].line} 行缩进或结构无效`);
    err.line = tokens[next].line;
    throw err;
  }
  return value;
}

function FormatYamlScalar_(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  if (typeof value === "string") {
    const safe = /^[A-Za-z0-9_./:@?&=+%\-]+$/.test(value)
      && !/^(?:true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(value)
      && !value.startsWith("-")
      && !value.startsWith("?")
      && !value.startsWith(":");
    return safe ? value : JSON.stringify(value);
  }
  return JSON.stringify(String(value));
}

function EmitYaml_(value, indent, lines) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(`${pad}[]`);
      return;
    }
    for (const item of value) {
      if (item !== null && typeof item === "object") {
        if (Array.isArray(item)) {
          lines.push(`${pad}- ${JSON.stringify(item)}`);
        } else {
          const keys = Object.keys(item);
          if (keys.length === 0) { lines.push(`${pad}- {}`); continue; }
          // 嵌套对象用 JSON 流式写法保持单行且可被解析器读回
          lines.push(`${pad}- ${JSON.stringify(item)}`);
        }
      } else {
        lines.push(`${pad}- ${FormatYamlScalar_(item)}`);
      }
    }
    return;
  }
  if (IsPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      lines.push(`${pad}{}`);
      return;
    }
    for (const key of keys) {
      const key_text = /^[A-Za-z0-9_.\-]+$/.test(key) ? key : JSON.stringify(key);
      const v = value[key];
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        if (v.length === 0) lines.push(`${pad}${key_text}: []`);
        else {
          lines.push(`${pad}${key_text}:`);
          EmitYaml_(v, indent + 2, lines);
        }
      } else if (IsPlainObject(v)) {
        const vk = Object.keys(v);
        if (vk.length === 0) lines.push(`${pad}${key_text}: {}`);
        else {
          lines.push(`${pad}${key_text}:`);
          EmitYaml_(v, indent + 2, lines);
        }
      } else {
        lines.push(`${pad}${key_text}: ${FormatYamlScalar_(v)}`);
      }
    }
    return;
  }
  lines.push(`${pad}${FormatYamlScalar_(value)}`);
}

/** 序列化 JS 值为 YAML 文本（末尾带换行）。 */
export function StringifyYaml_(value) {
  const lines = [];
  EmitYaml_(value, 0, lines);
  return lines.join("\n") + "\n";
}

export const _Internal = { ParseTokens_, ParseScalar_, SplitKeyValue_, FormatYamlScalar_ };
