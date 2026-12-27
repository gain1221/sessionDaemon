// sessionDae/server/services/skills.mjs
//
// 应用自有技能（skills）目录：<data_dir>/skills（默认 ~/.sessionDae/skills，
// 可用 SESSIONDAE_SKILLS_DIR 覆盖）。
//
// 与 Claude Code 的 skill 目录格式兼容：每个技能一个目录，目录内放 SKILL.md
// （可选 YAML frontmatter：name / description；正文即技能说明/步骤）。
// 用户可以直接把 ~/.claude/skills 下的技能文件夹复制到 ~/.sessionDae/skills 下。
//
// 边界：
//   - 只读扫描用户目录，不写用户技能文件（启动时只创建空的 skills 目录）；
//   - 不读写 ~/.claude/skills 或远程技能服务；
//   - 只依赖 Node 内置模块，CLI 与服务端共用同一套解析逻辑。

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const SKILLS_DIRNAME = "skills";
export const SKILL_FILE_MAX_BYTES = 256 * 1024;
export const SKILLS_MAX_COUNT = 200;

/** 解析技能目录配置：SESSIONDAE_SKILLS_DIR > config.skills_dir > <data_dir>/skills。 */
export function ResolveSkillsPaths_(config = {}, env = process.env) {
  const data_dir = typeof config?.data_dir === "string" && config.data_dir.trim()
    ? resolve(config.data_dir)
    : (typeof config?.effective_home === "string" && config.effective_home.trim()
      ? resolve(config.effective_home, ".sessionDae")
      : resolve(homedir(), ".sessionDae"));
  const explicit = typeof env?.SESSIONDAE_SKILLS_DIR === "string" ? env.SESSIONDAE_SKILLS_DIR.trim() : "";
  const skills_dir = explicit
    ? resolve(explicit)
    : (typeof config?.skills_dir === "string" && config.skills_dir.trim()
      ? resolve(config.skills_dir)
      : resolve(data_dir, SKILLS_DIRNAME));
  return { data_dir, skills_dir };
}

/** 解析 YAML-ish frontmatter（只取 name / description 等简单字符串键）。 */
export function ParseSkillFrontmatter_(text) {
  const raw = String(text ?? "").replace(/^\uFEFF/, "");
  const m = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { frontmatter: {}, body: raw.trim() };
  const lines = m[1].split(/\r?\n/);
  const fm = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) { i++; continue; }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) { i++; continue; }
    const key = kv[1].trim();
    let val = kv[2].trim();
    if (/^[|>][+-]?$/.test(val)) {
      const folded = val.startsWith(">");
      const parts = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === "")) {
        parts.push(lines[i].replace(/^\s{1,2}/, ""));
        i++;
      }
      val = folded ? parts.filter(Boolean).join(" ").trim() : parts.join("\n").trim();
    } else {
      if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
        try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
      } else {
        val = val.replace(/\s+#.*$/, "").trim();
      }
      i++;
    }
    if (val !== "") fm[key] = val;
  }
  return { frontmatter: fm, body: raw.slice(m[0].length).trim() };
}

function FallbackDescription_(body) {
  for (const line of String(body || "").split(/\r?\n/)) {
    const t = line.trim().replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
    if (t) return t.length > 300 ? `${t.slice(0, 297)}…` : t;
  }
  return "";
}

function ParseBoolFrontmatter_(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
}

function ParseToolList_(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean);
  if (typeof value !== "string") return [];
  return value.split(",").map((x) => x.trim()).filter(Boolean);
}

function ParseArgumentNames_(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter((x) => x && !/^\d+$/.test(x));
  if (typeof value === "string") return value.split(/\s+/).map((x) => x.trim()).filter((x) => x && !/^\d+$/.test(x));
  return [];
}

function ParsePathsFrontmatter_(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map((x) => x.trim()).filter(Boolean);
  return [];
}

/** 解析单个 SKILL.md，返回技能元数据与正文；失败返回 null。 */
export function ParseSkillFile_(file_path, fallback_name = "") {
  try {
    const st = statSync(file_path);
    if (!st.isFile() || st.size > SKILL_FILE_MAX_BYTES) return null;
    const raw = readFileSync(file_path, "utf8");
    const { frontmatter, body } = ParseSkillFrontmatter_(raw);
    const name = String(frontmatter.name || fallback_name || basename(dirname(file_path)) || "").trim() || "skill";
    const description = String(frontmatter.description || FallbackDescription_(body) || "（无描述）").trim();
    const when_to_use = String(frontmatter.when_to_use || frontmatter.whenToUse || "").trim();
    return {
      name,
      description,
      when_to_use,
      body: body || "",
      path: file_path,
      dir: dirname(file_path),
      allowed_tools: ParseToolList_(frontmatter["allowed-tools"] ?? frontmatter.allowed_tools),
      argument_hint: String(frontmatter["argument-hint"] ?? frontmatter.argument_hint ?? "").trim(),
      arguments: ParseArgumentNames_(frontmatter.arguments),
      user_invocable: ParseBoolFrontmatter_(frontmatter["user-invocable"] ?? frontmatter.user_invocable, true),
      disable_model_invocation: ParseBoolFrontmatter_(frontmatter["disable-model-invocation"] ?? frontmatter.disable_model_invocation, false),
      context: String(frontmatter.context || "").trim().toLowerCase() === "fork" ? "fork" : "inline",
      agent: String(frontmatter.agent || "").trim(),
      model: String(frontmatter.model || "").trim(),
      effort: String(frontmatter.effort || "").trim(),
      shell: String(frontmatter.shell || "").trim().toLowerCase(),
      paths: ParsePathsFrontmatter_(frontmatter.paths),
    };
  } catch {
    return null;
  }
}

/**
 * 列出 skills 目录下的有效技能（每个技能一个子目录，含 SKILL.md / skill.md）。
 * 目录不存在或不可读返回 []，永不抛。
 */
export function ListSkills_(skills_dir, { max_skills = SKILLS_MAX_COUNT } = {}) {
  if (typeof skills_dir !== "string" || !skills_dir.trim()) return [];
  let entries;
  try {
    entries = readdirSync(skills_dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  const sorted = entries
    .filter((ent) => !ent.name.startsWith("."))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const ent of sorted) {
    if (out.length >= max_skills) break;
    const dir = join(skills_dir, ent.name);
    try {
      const st = statSync(dir);
      if (!st.isDirectory()) continue;
    } catch {
      continue;
    }
    let skill = null;
    for (const filename of ["SKILL.md", "skill.md"]) {
      const candidate = join(dir, filename);
      if (!existsSync(candidate)) continue;
      skill = ParseSkillFile_(candidate, ent.name);
      if (skill) break;
    }
    if (!skill) continue;
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    out.push(skill);
  }
  return out;
}

/** 按名称查找技能（精确 → 大小写不敏感）；找不到返回 null。 */
export function FindSkill_(skills, name) {
  const want = String(name ?? "").trim();
  if (!want) return null;
  const list = Array.isArray(skills) ? skills : [];
  const exact = list.find((s) => s && s.name === want);
  if (exact) return exact;
  const lower = want.toLowerCase();
  return list.find((s) => s && String(s.name).toLowerCase() === lower) || null;
}

/** 生成给模型的技能清单提示（只含名称与描述，禁用模型调用的技能不列出）；没有技能时返回 ""。 */
export function BuildSkillsPrompt_(skills) {
  const all = Array.isArray(skills) ? skills.filter((s) => s && s.name) : [];
  const list = all.filter((s) => !s.disable_model_invocation);
  if (list.length === 0) return "";
  const lines = [
    "## 可用技能（Skills）",
    "以下技能保存在应用自有技能目录中，按需提供专门的工作流程。当用户任务与某个技能的描述匹配时，先调用 `Skill` 工具（参数 `skill` 为技能名，可选 `args`）加载它的完整说明，再严格按说明执行；不确定时不要凭空猜测技能内容，可以先用 Skill 查看。",
    "",
  ];
  for (const s of list) {
    const desc = s.when_to_use ? `${s.description} - ${s.when_to_use}` : s.description;
    const shown = desc.length > 250 ? desc.slice(0, 249) + "…" : desc;
    lines.push(`- \`${s.name}\`: ${shown}`);
  }
  return lines.join("\n");
}

/** 按 shell 规则切分参数文本（支持单/双引号与反斜杠转义）；失败回退空白切分。 */
export function ParseArgumentString_(args) {
  const text = String(args ?? "");
  if (!text.trim()) return [];
  const tokens = [];
  let cur = "";
  let quote = "";
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < text.length) { cur += text[++i]; continue; }
      if (c === quote) { quote = ""; continue; }
      cur += c;
      has = true;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === "\\" && i + 1 < text.length) { cur += text[++i]; has = true; continue; }
    if (/\s/.test(c)) {
      if (has || cur) { tokens.push(cur); cur = ""; has = false; }
      continue;
    }
    cur += c;
    has = true;
  }
  if (has || cur) tokens.push(cur);
  return tokens;
}

/** 按 Claude skill 规则替换 $ARGUMENTS / $ARGUMENTS[n] / $n / 命名参数。 */
export function SubstituteSkillArguments_(content, args, argument_names = [], append_if_no_placeholder = true) {
  if (args === undefined || args === null) return content;
  const args_text = String(args);
  const parsed = ParseArgumentString_(args_text);
  const original = content;
  let out = String(content);
  for (let i = 0; i < (argument_names || []).length; i++) {
    const name = String(argument_names[i] || "").trim();
    if (!name) continue;
    const safe = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\$${safe}(?![\\[\\w])`, "g"), parsed[i] ?? "");
  }
  out = out.replace(/\$ARGUMENTS\[(\d+)\]/g, (_, idx) => parsed[Number(idx)] ?? "");
  out = out.replace(/\$(\d+)(?!\w)/g, (_, idx) => parsed[Number(idx)] ?? "");
  out = out.replaceAll("$ARGUMENTS", args_text);
  if (out === original && append_if_no_placeholder && args_text) {
    out += `\n\nARGUMENTS: ${args_text}`;
  }
  return out;
}

/** 构造 Skill 工具返回文本：Base directory + 描述/正文（完成参数与目录变量替换）。 */
export function BuildSkillInvocation_(skill, { args, session_id = "" } = {}) {
  if (!skill) throw new Error("技能不存在");
  const dir = skill.dir ? String(skill.dir) : "";
  let body = SubstituteSkillArguments_(String(skill.body || ""), args, skill.arguments || [], true);
  if (dir) {
    const dir_slash = process.platform === "win32" ? dir.replace(/\\/g, "/") : dir;
    body = body.replace(/\$\{CLAUDE_SKILL_DIR\}/g, dir_slash);
  }
  if (session_id) body = body.replace(/\$\{CLAUDE_SESSION_ID\}/g, session_id);
  const header = [
    dir ? `Base directory for this skill: ${dir}` : "",
    `# Skill: ${skill.name}`,
    skill.description ? `> ${skill.description}` : "",
  ].filter(Boolean).join("\n");
  return `${header}\n\n${body || "（技能正文为空）"}`;
}

/** 启动时准备技能目录（不存在则创建空目录）并只读扫描；永不抛。 */
export function PrepareSkillsDir_(config = {}, env = process.env) {
  const { skills_dir } = ResolveSkillsPaths_(config, env);
  try { mkdirSync(skills_dir, { recursive: true }); } catch { /* best-effort */ }
  return { skills_dir, skills: ListSkills_(skills_dir) };
}

export const _Internal = { FallbackDescription_ };
