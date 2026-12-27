// sessionDae/cli/__tests__/tui-shimmer.test.mjs
// 「思考中…」/「正在执行 <Tool>…」状态行的淡黄色渐变 shimmer（50ms 帧、无前置图标、无颜色退化）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StripAnsi_ } from "../src/ui/claude-tui.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(__dirname, "../index.mjs");

const sleep_ = (ms) => new Promise((r) => setTimeout(r, ms));

async function StartCli_(gw, { extra_env = {}, extra_args = [] } = {}) {
  const tmp = MakeTempDir_();
  const env = {
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-shimmer-123456",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "data", "cli", "sessions"),
    ...extra_env,
  };
  const child = spawn(process.execPath, [CLI_ENTRY, ...extra_args], {
    cwd: tmp.dir,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { err += String(d); });

  const waitFor_ = async (fn, timeout_ms = 8000) => {
    const start = Date.now();
    for (;;) {
      if (fn()) return;
      if (Date.now() - start > timeout_ms) throw new Error(`timeout; out tail:\n${out.slice(-1500)}\nerr:\n${err.slice(-500)}`);
      await sleep_(20);
    }
  };
  await waitFor_(() => out.includes("sessionDae CLI") && out.includes("❯"));

  return {
    child,
    get out() { return out; },
    mark() { return out.length; },
    rawSince(mark) { return out.slice(mark); },
    async waitRaw(mark, fn, timeout_ms = 8000) {
      await waitFor_(() => fn(out.slice(mark)), timeout_ms);
    },
    write(s) { child.stdin.write(s); },
    async close() {
      try { child.stdin.write("\x15\x04"); } catch { /* ignore */ }
      await new Promise((r) => {
        if (child.exitCode !== null) { r(); return; }
        child.once("exit", r);
        setTimeout(() => { try { child.kill(); } catch { /* ignore */ } r(); }, 2000);
      });
      tmp.Cleanup();
    },
  };
}

/** 断言每处「思考中…」前的文本只有空白（无旋转符号/图标前缀）。 */
function AssertNoLeadingGlyph_(raw, needle) {
  let idx = raw.indexOf(needle);
  assert.ok(idx >= 0, `应出现 ${needle}`);
  while (idx >= 0) {
    const prefix_raw = raw.slice(Math.max(0, raw.lastIndexOf("\n", idx) + 1), idx);
    const after_cr = prefix_raw.slice(prefix_raw.lastIndexOf("\r") + 1);
    const clean = StripAnsi_(after_cr);
    assert.equal(clean.trim(), "", `状态文本前应只有空白/无图标，实际前缀：${JSON.stringify(clean)}`);
    idx = raw.indexOf(needle, idx + needle.length);
  }
}

test("shimmer：等待模型响应期间输出淡黄色渐变多帧，高光逐字移动，无前置图标", async () => {
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    // 延迟响应，留出高光带扫过「思考中…」的最短时间（glimmer 0..3 在 500~650ms）
    setTimeout(() => {
      WriteSse_(res, BuildAnthropicSse_({ text: "延迟回答", input_tokens: 10, output_tokens: 4 }));
    }, 1100);
  });
  try {
    const cli = await StartCli_(gw, { extra_env: { FORCE_COLOR: "1", NO_COLOR: "" } });
    try {
      const m = cli.mark();
      cli.write("你好\r");
      await cli.waitRaw(m, (raw) => StripAnsi_(raw).includes("思考中…"));
      await cli.waitRaw(m, (raw) => StripAnsi_(raw).includes("延迟回答"));
      const raw = cli.rawSince(m);

      assert.ok(StripAnsi_(raw).includes(" 思考中…"), "去掉颜色后状态行应为单个空格 + 思考中…");
      assert.ok(raw.includes("\x1b[38;2;255;246;196m"), "应出现浅黄高光色 #FFF6C4");
      assert.ok(raw.includes("\x1b[38;2;234;210;134m"), "应出现柔和浅黄基色 #EAD286");
      // 高光带逐字移动：高光色后紧跟的字符至少出现 2 个不同字符
      const highlighted = new Set();
      const re = /\x1b\[38;2;255;246;196m([^\x1b])/g;
      let match;
      while ((match = re.exec(raw))) highlighted.add(match[1]);
      assert.ok(highlighted.size >= 2, `高光应沿文本移动，实际高亮字符：${JSON.stringify(Array.from(highlighted))}`);
      AssertNoLeadingGlyph_(raw, "思考中…");
    } finally {
      await cli.close();
    }
  } finally {
    await gw.Close();
  }
});

test("shimmer：工具执行状态「正在执行 Bash…」同样渐变", async () => {
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const msgs = rec.body?.messages || [];
    const last = msgs[msgs.length - 1];
    const has_tool_result = last?.role === "user" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result");
    if (!has_tool_result) {
      WriteSse_(res, BuildAnthropicSse_({
        text: "",
        tools: [{ id: "toolu_sleep_1", name: "Bash", input: { command: "node -e \"setTimeout(()=>{}, 900)\"" } }],
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "工具完成", input_tokens: 10, output_tokens: 4 }));
    }
  });
  try {
    const cli = await StartCli_(gw, { extra_env: { FORCE_COLOR: "1", NO_COLOR: "" }, extra_args: ["--dangerously-skip-permissions"] });
    try {
      const m = cli.mark();
      cli.write("跑一下\r");
      await cli.waitRaw(m, (raw) => StripAnsi_(raw).includes("正在执行 Bash…"));
      await cli.waitRaw(m, (raw) => StripAnsi_(raw).includes("工具完成"));
      const raw = cli.rawSince(m);
      assert.ok(StripAnsi_(raw).includes(" 正在执行 Bash…"), "去掉颜色后应为单个空格 + 正在执行 Bash…");
      assert.ok(raw.includes("\x1b[38;2;255;246;196m"), "工具执行状态同样应有浅黄高光");
      const highlighted = [];
      const re = /\x1b\[38;2;255;246;196m([^\x1b])/g;
      let match;
      while ((match = re.exec(raw))) highlighted.push(match[1]);
      assert.ok(highlighted.some((ch) => "正在执行Bash…".includes(ch)), `高光应扫过工具状态文本，实际高亮：${JSON.stringify(highlighted)}`);
      AssertNoLeadingGlyph_(raw, "正在执行 Bash…");
    } finally {
      await cli.close();
    }
  } finally {
    await gw.Close();
  }
});

test("shimmer：NO_COLOR 时退化为纯文本，无颜色转义、无旋转符号", async () => {
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    setTimeout(() => {
      WriteSse_(res, BuildAnthropicSse_({ text: "无颜色回答", input_tokens: 10, output_tokens: 4 }));
    }, 300);
  });
  try {
    const cli = await StartCli_(gw, { extra_env: { NO_COLOR: "1", FORCE_COLOR: "0" } });
    try {
      const m = cli.mark();
      cli.write("你好\r");
      await cli.waitRaw(m, (raw) => StripAnsi_(raw).includes("无颜色回答"));
      const raw = cli.rawSince(m);
      assert.ok(raw.includes(" 思考中…"), "应输出纯文本状态行");
      assert.equal(raw.includes("38;2;255;246;196"), false, "NO_COLOR 不应输出高光颜色");
      assert.equal(raw.includes("38;2;234;210;134"), false, "NO_COLOR 不应输出基色");
      AssertNoLeadingGlyph_(raw, "思考中…");
    } finally {
      await cli.close();
    }
  } finally {
    await gw.Close();
  }
});
