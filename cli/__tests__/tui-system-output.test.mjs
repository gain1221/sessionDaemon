// sessionDae/cli/__tests__/tui-system-output.test.mjs
// 系统输出块：斜杠命令结果与模型回答/用户消息之间的空行分隔、`⎿` 分支符与灰色样式、多行对齐。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StripAnsi_, TUI_COLORS } from "../src/ui/claude-tui.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(__dirname, "../index.mjs");
const HAS_COLOR = !(process.env.NO_COLOR && process.env.FORCE_COLOR !== "1") && process.env.FORCE_COLOR !== "0";

const sleep_ = (ms) => new Promise((r) => setTimeout(r, ms));

async function StartCli_(gw) {
  const tmp = MakeTempDir_();
  const env = {
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-sysout-123456",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
    SESSIONDAE_CLI_SESSIONS_DIR: join(tmp.dir, "data", "cli", "sessions"),
  };
  const child = spawn(process.execPath, [CLI_ENTRY], {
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
    since(mark) { return StripAnsi_(out.slice(mark)); },
    async waitSince(mark, needle, timeout_ms = 8000) {
      await waitFor_(() => StripAnsi_(out.slice(mark)).includes(needle), timeout_ms);
    },
    async waitRaw(mark, re, timeout_ms = 8000) {
      await waitFor_(() => re.test(out.slice(mark)), timeout_ms);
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

async function WithGateway_(fn) {
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    WriteSse_(res, BuildAnthropicSse_({ text: "模型回答内容ABC", input_tokens: 10, output_tokens: 4 }));
  });
  try {
    return await fn(gw);
  } finally {
    await gw.Close();
  }
}

/** 取最后一次清 live 区（ESC[J）之后的系统块片段（原始字节）。 */
function BlockTail_(raw) {
  return raw.slice(raw.lastIndexOf("\x1b[J"));
}

test("系统输出块：模型回答后执行 /effort 有空行分隔、⎿ 前缀与灰色样式；连续系统块之间无空行", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      // 先完成一轮模型回答
      const m0 = cli.mark();
      cli.write("你好\r");
      await cli.waitSince(m0, "模型回答内容ABC");
      await cli.waitRaw(m0, /\x1b\]9998;status=idle;[^\x07]*run_rev=2;[^\x07]*\x07/);

      // 模型回答后的 /effort：空行 + `  ⎿  当前 effort：…` 灰色样式
      const m1 = cli.mark();
      cli.write("/effort\r");
      await cli.waitSince(m1, "当前 effort：");
      const raw1 = BlockTail_(cli.rawSince(m1));
      const clean1 = StripAnsi_(raw1);
      assert.ok(clean1.startsWith("\r\n  ⎿  当前 effort："), `应有空行分隔且以分支符开头，实际：${JSON.stringify(clean1.slice(0, 60))}`);
      if (HAS_COLOR) {
        assert.ok(raw1.includes("\x1b[2m  ⎿  \x1b[0m"), "分支符前缀应为暗色");
        assert.ok(raw1.includes("\x1b[38;2;153;153;153m"), `块内容应使用系统灰（inactive）样式；色值：${TUI_COLORS.inactive}`);
      }

      // 连续第二个系统块：不额外插入空行
      const m2 = cli.mark();
      cli.write("/effort max\r");
      await cli.waitSince(m2, "已切换 effort 为 max。");
      const clean2 = StripAnsi_(BlockTail_(cli.rawSince(m2)));
      assert.ok(clean2.startsWith("  ⎿  已切换 effort 为 max。"), `连续系统块之间不应有空行，实际：${JSON.stringify(clean2.slice(0, 60))}`);
    } finally {
      await cli.close();
    }
  });
});

test("系统输出块：启动后首个 /help 无前导空行，多行仅首行带 ⎿、后续行 5 空格缩进", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      const m = cli.mark();
      cli.write("/help\r");
      await cli.waitSince(m, "交互命令:");
      const clean = StripAnsi_(BlockTail_(cli.rawSince(m)));
      assert.ok(clean.startsWith("  ⎿  sessionDae CLI"), `首个系统块不应有前导空行，实际：${JSON.stringify(clean.slice(0, 60))}`);
      assert.ok(clean.includes("\r\n\r\n     用法:"), "多行输出应 5 空格缩进（空行保留）");
      assert.ok(clean.includes("\r\n     当前工具："), "多行输出后续行应缩进对齐");
      assert.equal(clean.includes("\r\n  ⎿  用法:"), false, "仅首行带分支符");
    } finally {
      await cli.close();
    }
  });
});

test("系统输出块：未知命令为系统块；系统块之后的普通消息块有空行分隔", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      // Esc 关闭候选后回车提交 /eff → 未知命令系统块
      const m1 = cli.mark();
      cli.write("/eff");
      await cli.waitSince(m1, "❯ /effort");
      cli.write("\x1b");
      await cli.waitSince(m1, "❯ /eff");
      const m2 = cli.mark();
      cli.write("\r");
      await cli.waitSince(m2, "未知命令：/eff");
      const clean2 = StripAnsi_(BlockTail_(cli.rawSince(m2)));
      assert.ok(clean2.startsWith("  ⎿  未知命令：/eff"), `未知命令应为系统块，实际：${JSON.stringify(clean2.slice(0, 60))}`);

      // 系统块之后发送普通消息：用户消息块前有空行分隔
      const m3 = cli.mark();
      cli.write("继续聊\r");
      await cli.waitSince(m3, "模型回答内容ABC");
      const raw3 = cli.rawSince(m3);
      // 取最后一次出现的「❯ 继续聊」（已提交的用户消息块，而非输入框实时回显）
      const user_idx = raw3.lastIndexOf("❯ 继续聊");
      assert.ok(user_idx >= 0, "用户消息块应正常输出");
      const border_idx = raw3.lastIndexOf("────", user_idx);
      const clear_idx = raw3.lastIndexOf("\x1b[J", border_idx);
      const clean3 = StripAnsi_(raw3.slice(clear_idx, user_idx));
      assert.ok(clean3.startsWith("\r\n"), `系统块之后应有空行分隔，实际：${JSON.stringify(clean3.slice(0, 40))}`);
    } finally {
      await cli.close();
    }
  });
});
