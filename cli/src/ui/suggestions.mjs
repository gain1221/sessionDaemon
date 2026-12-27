// sessionDae/cli/src/ui/suggestions.mjs
//
// 斜杠命令补全的纯函数层（参考 Claude Code 的 commandSuggestions）：
//   - 输入以 "/" 开头且尚未输入空格时，按 精确名 > 前缀名 > 包含名 > 子序列 > 描述包含 排序候选；
//   - 光标在行尾且首个候选以当前输入为前缀时给出内联 ghost 后缀（如 /eff → ort）；
//   - Tab / Enter 将选中候选补全为 "/name "（保留尾随空格，便于继续输入参数）。
// 交互状态（选中索引、Esc 关闭、渲染与按键处理）在 interactive.mjs。

export const SLASH_COMMANDS_ = Object.freeze([
  { name: "help", args: "", description: "显示帮助与可用命令" },
  { name: "clear", args: "", description: "清空对话历史" },
  { name: "model", args: "[id]", description: "查看或切换模型" },
  { name: "effort", args: "[level]", description: "查看或切换 effort 档位" },
  { name: "thinking", args: "<on|off>", description: "开启或关闭思考模式" },
  { name: "permissions", args: "[mode]", description: "查看或切换权限模式" },
  { name: "skills", args: "", description: "列出已安装技能" },
  { name: "skill", args: "<name> [args]", description: "加载并执行技能" },
  { name: "compact", args: "", description: "压缩对话历史，释放上下文" },
  { name: "cost", args: "", description: "查看累计用量与费用" },
  { name: "status", args: "", description: "查看会话状态" },
  { name: "exit", args: "", description: "退出 CLI" },
  { name: "quit", args: "", description: "退出 CLI（同 /exit）" },
]);

/** needle 作为 haystack 的子序列时返回跳过的字符数（越小越接近），否则 -1。 */
function SubsequenceGap_(haystack, needle) {
  let from = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of needle) {
    const idx = haystack.indexOf(ch, from);
    if (idx < 0) return -1;
    if (last >= 0) gaps += idx - last - 1;
    last = idx;
    from = idx + 1;
  }
  return gaps;
}

function ScoreCommand_(cmd, query) {
  const name = cmd.name.toLowerCase();
  const desc = String(cmd.description || "").toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 10 + (name.length - query.length);
  if (name.includes(query)) return 100 + name.indexOf(query);
  const gaps = SubsequenceGap_(name, query);
  if (gaps >= 0) return 200 + gaps;
  const desc_idx = desc.indexOf(query);
  if (desc_idx >= 0) return 300 + desc_idx;
  return Number.POSITIVE_INFINITY;
}

/**
 * 返回当前输入对应的斜杠命令候选（已排序）。
 * 仅在输入以 "/" 开头且命令名部分不含空白时给出候选；带参数（如 "/effort high"）时返回空。
 */
export function CommandSuggestions_(text) {
  const s = String(text ?? "");
  if (!s.startsWith("/")) return [];
  if (/\s/.test(s)) return [];
  const query = s.slice(1).toLowerCase();
  if (query === "") {
    // 空查询：/help 置顶（避免 `/` + Enter 误触破坏性命令），其余按字母序
    const help = SLASH_COMMANDS_.find((c) => c.name === "help");
    const rest = SLASH_COMMANDS_
      .filter((c) => c.name !== "help")
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
    return [help, ...rest].map((c) => ({ ...c }));
  }
  const scored = [];
  for (const cmd of SLASH_COMMANDS_) {
    const score = ScoreCommand_(cmd, query);
    if (Number.isFinite(score)) scored.push({ cmd, score });
  }
  scored.sort((a, b) => a.score - b.score || a.cmd.name.localeCompare(b.cmd.name));
  return scored.map((x) => ({ ...x.cmd }));
}

/** 首个候选以当前输入为前缀时返回补全后缀（ghost 文本），否则返回 ""。 */
export function GhostSuffix_(items, query) {
  if (!Array.isArray(items) || items.length === 0) return "";
  const q = String(query ?? "").toLowerCase();
  if (!q) return "";
  const name = String(items[0]?.name || "");
  if (!name.toLowerCase().startsWith(q)) return "";
  return name.slice(q.length);
}

/** 把命令名补全成 "/name "（带尾随空格，方便继续输入参数）。 */
export function CompleteCommandText_(name) {
  return `/${String(name || "").replace(/^\/+/, "")} `;
}

export const _Internal = { SLASH_COMMANDS_, ScoreCommand_, SubsequenceGap_ };
