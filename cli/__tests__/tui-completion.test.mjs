// sessionDae/cli/__tests__/tui-completion.test.mjs
// 交互模式斜杠命令补全集成测试（子进程 stdin/stdout + 伪模型网关）。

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

async function StartCli_(gw) {
  const tmp = MakeTempDir_();
  const env = {
    ANTHROPIC_BASE_URL: gw.base_url,
    ANTHROPIC_AUTH_TOKEN: "sk-completion-123456",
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
    get err() { return err; },
    mark() { return out.length; },
    since(mark) { return StripAnsi_(out.slice(mark)); },
    async waitSince(mark, needle, timeout_ms = 8000) {
      await waitFor_(() => StripAnsi_(out.slice(mark)).includes(needle), timeout_ms);
    },
    write(s) { child.stdin.write(s); },
    async close() {
      try { child.stdin.write("\x15\x04"); } catch { /* ignore */ } // 清空残留输入后 Ctrl-D 退出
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
    WriteSse_(res, BuildAnthropicSse_({ text: "收到", input_tokens: 10, output_tokens: 4 }));
  });
  try {
    return await fn(gw);
  } finally {
    await gw.Close();
  }
}

test("补全：/eff 显示 ghost 与候选 → 光标左移隐藏 ghost → Tab 补全为 /effort （不执行）→ Enter 执行 /effort", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      let mark = cli.mark();
      cli.write("/eff");
      await cli.waitSince(mark, "❯ /effort"); // typed /eff + dim ghost ort
      await cli.waitSince(mark, "/effort [level]");
      await cli.waitSince(mark, "Tab 补全");
      assert.equal(cli.since(mark).includes("当前 effort："), false, "候选显示时不应执行命令");

      // 光标左移：不在行尾时不显示 ghost，候选列表保留
      mark = cli.mark();
      cli.write("\x1b[D");
      await cli.waitSince(mark, "❯ /eff");
      await sleep_(60);
      assert.equal(cli.since(mark).includes("❯ /effort"), false, "光标不在行尾不应显示 ghost");
      // 增量渲染只改写变化的输入行，不整帧清屏 → 候选列表行仍保留在屏幕上
      assert.equal(cli.out.slice(mark).includes("\x1b[J"), false, "光标左移不应整帧清屏（候选列表应保留）");

      // 光标右移回行尾：ghost 恢复
      mark = cli.mark();
      cli.write("\x1b[C");
      await cli.waitSince(mark, "❯ /effort");

      // Tab 补全为 "/effort "，不执行命令，候选列表关闭
      mark = cli.mark();
      cli.write("\t");
      await cli.waitSince(mark, "❯ /effort ");
      await sleep_(60);
      assert.equal(cli.since(mark).includes("当前 effort："), false, "Tab 不应执行命令");
      assert.equal(cli.since(mark).includes("Tab 补全"), false, "Tab 后候选列表应关闭");

      // Enter 执行 /effort
      mark = cli.mark();
      cli.write("\r");
      await cli.waitSince(mark, "当前 effort：");
    } finally {
      await cli.close();
    }
  });
});

test("补全：/com 显示 /compact ghost 与候选，Enter 直接执行 /compact", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      let mark = cli.mark();
      cli.write("/com");
      await cli.waitSince(mark, "❯ /compact");
      await cli.waitSince(mark, "压缩对话历史");
      mark = cli.mark();
      cli.write("\r");
      await cli.waitSince(mark, "消息太少，无需压缩。");
    } finally {
      await cli.close();
    }
  });
});

test("补全：/ 空查询候选 13 条滚动窗口（6 条 + 下方还有 7 项），Enter 执行 /help", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      let mark = cli.mark();
      cli.write("/");
      await cli.waitSince(mark, "❯ /help");
      await cli.waitSince(mark, "显示帮助与可用命令");
      await cli.waitSince(mark, "↓ 还有 7 项");
      mark = cli.mark();
      cli.write("\r");
      await cli.waitSince(mark, "交互命令:");
      await cli.waitSince(mark, "技能目录:");
    } finally {
      await cli.close();
    }
  });
});

test("补全：/c 方向键在候选中切换选中项，↓↓ 选中 /compact 后 Enter 执行", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      let mark = cli.mark();
      cli.write("/c");
      await cli.waitSince(mark, "查看累计用量与费用");
      // 首项 /cost 选中；↓↓ 依次切换到 /clear、/compact
      mark = cli.mark();
      cli.write("\x1b[B");
      await cli.waitSince(mark, "❯ /clear");
      mark = cli.mark();
      cli.write("\x1b[B");
      await cli.waitSince(mark, "❯ /compact");
      mark = cli.mark();
      cli.write("\r");
      await cli.waitSince(mark, "消息太少，无需压缩。");
    } finally {
      await cli.close();
    }
  });
});

test("补全：Esc 关闭候选并保留输入，Enter 提交原始 /eff 提示未知命令；继续输入候选恢复；第二次 Esc 清空输入", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      let mark = cli.mark();
      cli.write("/eff");
      await cli.waitSince(mark, "❯ /effort");
      await cli.waitSince(mark, "/effort [level]");

      // 第一次 Esc：仅关闭候选与 ghost，输入保留
      mark = cli.mark();
      cli.write("\x1b");
      await cli.waitSince(mark, "❯ /eff");
      await sleep_(60);
      assert.equal(cli.since(mark).includes("❯ /effort"), false, "Esc 后不应显示 ghost");
      assert.equal(cli.since(mark).includes("/effort [level]"), false, "Esc 后应关闭候选列表");

      // 关闭状态下 Enter 提交原始输入
      mark = cli.mark();
      cli.write("\r");
      await cli.waitSince(mark, "未知命令：/eff");

      // 关闭后继续输入字符，候选重新出现
      mark = cli.mark();
      cli.write("/eff");
      await cli.waitSince(mark, "❯ /effort");
      mark = cli.mark();
      cli.write("\x1b");
      await cli.waitSince(mark, "❯ /eff");
      mark = cli.mark();
      cli.write("o");
      await cli.waitSince(mark, "❯ /effort"); // typed /effo + ghost rt
      await cli.waitSince(mark, "/effort [level]");

      // 第二次 Esc：清空输入回到占位提示
      mark = cli.mark();
      cli.write("\x1b");
      await cli.waitSince(mark, "❯ /effo");
      mark = cli.mark();
      cli.write("\x1b");
      await cli.waitSince(mark, "输入消息，或输入 / 查看命令");

      // 无候选时 Tab 无副作用
      mark = cli.mark();
      cli.write("hello");
      await cli.waitSince(mark, "❯ hello");
      mark = cli.mark();
      cli.write("\t");
      await sleep_(80);
      assert.equal(cli.since(mark).includes("❯ hello"), false, "无候选时 Tab 不应重绘/改动输入");
    } finally {
      await cli.close();
    }
  });
});

test("补全：普通消息提交不受影响", async () => {
  await WithGateway_(async (gw) => {
    const cli = await StartCli_(gw);
    try {
      const mark = cli.mark();
      cli.write("你好\r");
      await cli.waitSince(mark, "收到");
      assert.equal(cli.since(mark).includes("Tab 补全"), false, "普通文本不应出现补全候选");
    } finally {
      await cli.close();
    }
  });
});
