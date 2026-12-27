// sessionDae/cli/__tests__/modes.test.mjs
// 单次模式（text/json/stream-json）与交互模式 OSC 协议测试。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ParseArgs_ } from "../src/args.mjs";
import { BuildCliConfig_ } from "../src/config.mjs";
import { RunPrint_ } from "../src/app/print.mjs";
import { StripAnsi_ } from "../src/ui/claude-tui.mjs";
import { MakeTempDir_, StartFakeGateway_, BuildAnthropicSse_, WriteSse_ } from "./helpers.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(__dirname, "../index.mjs");

function FakeOut_() {
  let data = "";
  return {
    write(s) { data += String(s); },
    get text() { return data; },
  };
}

async function EnvFor_(tmp, gateway_url) {
  const env = {
    ANTHROPIC_BASE_URL: gateway_url,
    ANTHROPIC_AUTH_TOKEN: "sk-print-123456",
    ANTHROPIC_MODEL: "deepseek-v4-flash",
    SESSIONDAE_WEB_DATA_DIR: join(tmp.dir, "data"),
    SESSIONDAE_CONFIG: join(tmp.dir, "no-config.json"),
    SESSIONDAE_SKILLS_DIR: join(tmp.dir, "skills"),
  };
  return env;
}

test("RunPrint_：text / json / stream-json 输出", async () => {
  const tmp = MakeTempDir_();
  const gw = await StartFakeGateway_((rec, res) => {
    if (req_is_models(rec)) return;
    WriteSse_(res, BuildAnthropicSse_({ text: "单次回答内容", input_tokens: 10, output_tokens: 5 }));
  });
  function req_is_models(rec) { return rec.method === "GET" && rec.url === "/v1/models"; }
  try {
    const env = await EnvFor_(tmp, gw.base_url);
    // text
    {
      const args = ParseArgs_(["-p", "你好", "--dangerously-skip-permissions"]);
      const config = BuildCliConfig_(args, { env, cwd: tmp.dir });
      const stdout = FakeOut_(); const stderr = FakeOut_();
      const code = await RunPrint_(config, args, { stdout, stderr });
      assert.equal(code, 0);
      assert.equal(stdout.text.trim(), "单次回答内容");
      assert.equal(stderr.text, "");
    }
    // json
    {
      const args = ParseArgs_(["-p", "你好", "--output-format", "json", "--no-session-persistence", "--dangerously-skip-permissions"]);
      const config = BuildCliConfig_(args, { env, cwd: tmp.dir });
      const stdout = FakeOut_(); const stderr = FakeOut_();
      const code = await RunPrint_(config, args, { stdout, stderr });
      assert.equal(code, 0);
      const obj = JSON.parse(stdout.text);
      assert.equal(obj.type, "result");
      assert.equal(obj.subtype, "success");
      assert.equal(obj.is_error, false);
      assert.equal(obj.result, "单次回答内容");
      assert.equal(obj.num_turns, 1);
      assert.ok(obj.total_cost_usd > 0);
      assert.equal(obj.usage.input_tokens, 10);
      assert.equal(obj.usage.output_tokens, 5);
      assert.ok(typeof obj.session_id === "string" && obj.session_id.length > 0);
    }
    // stream-json
    {
      const args = ParseArgs_(["-p", "你好", "--output-format", "stream-json", "--no-session-persistence", "--dangerously-skip-permissions"]);
      const config = BuildCliConfig_(args, { env, cwd: tmp.dir });
      const stdout = FakeOut_(); const stderr = FakeOut_();
      const code = await RunPrint_(config, args, { stdout, stderr });
      assert.equal(code, 0);
      const lines = stdout.text.trim().split(/\r?\n/).map((l) => JSON.parse(l));
      assert.equal(lines[0].type, "system");
      assert.equal(lines[0].subtype, "init");
      assert.ok(lines[0].tools.includes("Read"));
      const assistant = lines.find((l) => l.type === "assistant");
      assert.ok(assistant);
      assert.ok(assistant.message.content.some((b) => b.type === "text" && b.text.includes("单次回答内容")));
      const result = lines[lines.length - 1];
      assert.equal(result.type, "result");
      assert.equal(result.result, "单次回答内容");
    }
    // 错误输出（401）
    {
      const gw2 = await StartFakeGateway_((rec, res) => {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "bad key" }));
      });
      try {
        const env2 = await EnvFor_(tmp, gw2.base_url);
        const args = ParseArgs_(["-p", "hi", "--output-format", "json", "--no-session-persistence", "--dangerously-skip-permissions"]);
        const config = BuildCliConfig_(args, { env: env2, cwd: tmp.dir });
        const stdout = FakeOut_(); const stderr = FakeOut_();
        const code = await RunPrint_(config, args, { stdout, stderr });
        assert.equal(code, 1);
        const obj = JSON.parse(stdout.text);
        assert.equal(obj.is_error, true);
        assert.match(obj.result, /HTTP 401/);
        const args_t = ParseArgs_(["-p", "hi", "--no-session-persistence", "--dangerously-skip-permissions"]);
        const config_t = BuildCliConfig_(args_t, { env: env2, cwd: tmp.dir });
        const out_t = FakeOut_(); const err_t = FakeOut_();
        assert.equal(await RunPrint_(config_t, args_t, { stdout: out_t, stderr: err_t }), 1);
        assert.match(err_t.text, /HTTP 401/);
      } finally { await gw2.Close(); }
    }
  } finally {
    await gw.Close();
    tmp.Cleanup();
  }
});

test("交互模式：stdin 输入 → OSC 9998/9997/9999 帧 → 工具调用 → 最终回复 → Ctrl-D 退出", async () => {
  const tmp = MakeTempDir_();
  tmp.WriteSkill("greet", "---\nname: greet\ndescription: 打招呼技能\n---\n对 $ARGUMENTS 打招呼。");
  const gw = await StartFakeGateway_((rec, res) => {
    if (rec.method === "GET" && rec.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (rec.body.messages.length === 1) {
      WriteSse_(res, BuildAnthropicSse_({
        text: "先执行技能。",
        tools: [{ id: "toolu_g", name: "Skill", input: { skill: "greet", args: "世界" } }],
        input_tokens: 18, output_tokens: 7,
      }));
    } else {
      WriteSse_(res, BuildAnthropicSse_({ text: "完成：你好，世界", input_tokens: 22, output_tokens: 9 }));
    }
  });
  let child = null;
  try {
    const env = await EnvFor_(tmp, gw.base_url);
    env.SESSIONDAE_CLI_SESSIONS_DIR = join(tmp.dir, "data", "cli", "sessions");
    child = spawn(process.execPath, [CLI_ENTRY], {
      cwd: tmp.dir,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += String(d); });
    child.stderr.on("data", (d) => { err += String(d); });

    const waitFor_ = async (fn, timeout_ms = 10000) => {
      const start = Date.now();
      for (;;) {
        if (fn()) return;
        if (Date.now() - start > timeout_ms) throw new Error(`timeout; out tail:\n${out.slice(-1000)}\nerr:\n${err.slice(-500)}`);
        await new Promise((r) => setTimeout(r, 30));
      }
    };
    const decodeEvents_ = () => {
      const evs = [];
      const re = /\x1b\]9997;([^\x07]+)\x07/g;
      let m;
      while ((m = re.exec(out))) {
        try { evs.push(JSON.parse(Buffer.from(m[1], "base64").toString("utf8"))); } catch { /* ignore */ }
      }
      return evs;
    };

    await waitFor_(() => out.includes("sessionDae CLI") && out.includes("❯")); // banner + prompt
    child.stdin.write("你好\r");
    await waitFor_(() => {
      const evs = decodeEvents_();
      return evs.some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("完成：你好，世界"));
    }, 15000);
    await waitFor_(() => /\x1b\]9998;[^\x07]*status=idle;[^\x07]*run_rev=2[^\x07]*\x07/.test(out));
    // 再次确认最后一条 idle 在完成后出现且存在 running 帧
    assert.match(out, /\x1b\]9998;[^\x07]*status=running[^\x07]*process_nonce=/);
    assert.match(out, /\x1b\]9999;[^\x07]*limit=\d+;used=\d+;cost=[\d.]+;cr=\d+;cc=\d+;it=40;ot=16/);
    const evs = decodeEvents_();
    assert.ok(evs.some((e) => e.type === "user_message" && e.content?.text === "你好"));
    assert.ok(evs.some((e) => e.type === "tool_call" && e.content?.tool_name === "Skill"));
    assert.ok(evs.some((e) => e.type === "tool_result" && String(e.content?.tool_result || "").includes("Base directory for this skill")));
    assert.ok(evs.some((e) => e.type === "assistant_message" && e.status === "complete" && String(e.content?.text || "").includes("先执行技能")));
    // 系统提示/工具确实带技能
    assert.ok(String(gw.requests[0].body.system).includes("greet"));
    assert.ok(gw.requests[0].body.tools.some((t) => t.name === "Skill"));

    // Claude Code 风格布局 + 浅黄色像素皮卡丘主题：像素吉祥物、❯ 提示符、● 消息/工具、⎿ 结果
    const clean = StripAnsi_(out);
    assert.match(clean, /[▀▄█]/);
    assert.match(clean, /sessionDae CLI v1\.0\.0/);
    assert.ok(clean.includes("❯ 你好"));
    assert.match(clean, /─{20,}\r?\n❯ 你好\r?\n─{20,}/, "用户输入应被上下横线包围，与其它内容分隔");
    assert.ok(clean.includes("● Skill(greet)"));
    assert.ok(clean.includes("⎿"));
    assert.ok(clean.includes("? for shortcuts"));

    // /cost 命令有输出
    child.stdin.write("/cost\r");
    await waitFor_(() => out.includes("累计费用"), 5000);
    // 退出
    child.stdin.write("\x04");
    await new Promise((r) => { child.once("exit", r); setTimeout(() => { try { child.kill(); } catch {} r(); }, 2000); });
  } finally {
    try { child?.kill(); } catch { /* ignore */ }
    await gw.Close();
    tmp.Cleanup();
  }
});
