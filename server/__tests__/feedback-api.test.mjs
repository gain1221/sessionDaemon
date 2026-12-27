// sessionDae/server/__tests__/feedback-api.test.mjs
// 反馈接口：目标仓库解析、模型 id 去后缀、日志尾兼容两套文件名、URL 预填与无 token 降级。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RegisterFeedbackRoutes, _Internal } from "../routes/feedback-api.mjs";
import { MakeFakeRes_, MakeJsonReq_, WaitFor_ } from "./helpers.mjs";

async function WithEnv_(patch, fn) {
  const saved = {};
  const keys = Object.keys(patch);
  for (const k of keys) saved[k] = process.env[k];
  try {
    for (const k of keys) {
      if (patch[k] === undefined) delete process.env[k];
      else process.env[k] = patch[k];
    }
    return await fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("ResolveFeedbackRepo_：默认 gain1221/sessionDaemon，可用 SESSIONDAE_FEEDBACK_REPO 覆盖并校验 owner/repo 格式", async () => {
  await WithEnv_({ SESSIONDAE_FEEDBACK_REPO: undefined }, () => {
    assert.equal(_Internal.ResolveFeedbackRepo_(), "gain1221/sessionDaemon");
  });
  await WithEnv_({ SESSIONDAE_FEEDBACK_REPO: "foo/bar" }, () => {
    assert.equal(_Internal.ResolveFeedbackRepo_(), "foo/bar");
  });
  await WithEnv_({ SESSIONDAE_FEEDBACK_REPO: "bad repo;;" }, () => {
    assert.equal(_Internal.ResolveFeedbackRepo_(), "gain1221/sessionDaemon");
  });
});

test("CleanModelId_：去掉 [1M]/[200k] 等上下文档位后缀", () => {
  assert.equal(_Internal.CleanModelId_("deepseek-v4-pro[1M]"), "deepseek-v4-pro");
  assert.equal(_Internal.CleanModelId_("deepseek-v4-flash[200k]"), "deepseek-v4-flash");
  assert.equal(_Internal.CleanModelId_("deepseek-v4-flash"), "deepseek-v4-flash");
  assert.equal(_Internal.CleanModelId_("  claude-sonnet-4-6  "), "claude-sonnet-4-6");
  assert.equal(_Internal.CleanModelId_(""), "");
  assert.equal(_Internal.CleanModelId_(undefined), "");
});

test("GetServerLogTail_：兼容 server.{out,err}.log 与 sessionDae.{out,err}.log，缺失时 (no log file)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sd-feedback-logs-"));
  try {
    assert.match(_Internal.GetServerLogTail_(dir), /\(no log file\)/);
    writeFileSync(join(dir, "server.out.log"), "SERVER-OUT-LINE\n", "utf8");
    writeFileSync(join(dir, "server.err.log"), "SERVER-ERR-LINE\n", "utf8");
    const both = _Internal.GetServerLogTail_(dir);
    assert.match(both, /### stdout[^\n]*\n[\s\S]*SERVER-OUT-LINE/);
    assert.match(both, /### stderr[^\n]*\n[\s\S]*SERVER-ERR-LINE/);
    // 两套命名都存在时优先 sessionDae.*
    writeFileSync(join(dir, "sessionDae.out.log"), "LEGACY-OUT-LINE\n", "utf8");
    const legacy = _Internal.GetServerLogTail_(dir);
    assert.ok(legacy.includes("LEGACY-OUT-LINE"));
    assert.ok(!legacy.includes("SERVER-OUT-LINE"));
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("BuildGithubNewIssueUrl_：预填 title/body；超长 body 截断并保证 URL 不超过上限", () => {
  const url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "Fix: 标题&测试", "正文 #1\n第二行");
  assert.ok(url.startsWith("https://github.com/gain1221/sessionDaemon/issues/new?title="));
  assert.ok(!/\s/.test(url), "URL 内不应有未编码空白");
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("title"), "Fix: 标题&测试");
  assert.equal(parsed.searchParams.get("body"), "正文 #1\n第二行");

  // 单引号也要编码（避免嵌入命令行/脚本时被误解）
  const quote_url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "Fix: it's broken", "don't panic");
  assert.equal(quote_url.includes("'"), false, "URL 不应包含未编码的单引号");
  assert.equal(new URL(quote_url).searchParams.get("title"), "Fix: it's broken");
  assert.equal(new URL(quote_url).searchParams.get("body"), "don't panic");

  const long_url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "长正文", "中".repeat(12000));
  assert.ok(_Internal.GITHUB_NEW_ISSUE_MAX_URL <= 6500, "上限需低于 GitHub 实测约 6900 的 500 阈值");
  assert.ok(long_url.length <= _Internal.GITHUB_NEW_ISSUE_MAX_URL, `URL 应不超过 ${_Internal.GITHUB_NEW_ISSUE_MAX_URL}，实际 ${long_url.length}`);
  const long_parsed = new URL(long_url);
  assert.equal(long_parsed.searchParams.get("title"), "长正文");
  assert.ok(long_parsed.searchParams.get("body").includes("已截断"));

  // 中文全角 + 含 Server Meta/日志的典型长正文：URL 仍须落在上限内且保留正文开头
  const mixed = "## Steps to Reproduce\n1. 复现步骤\n" + "日志行 abcdef\n".repeat(800);
  const mixed_url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "Fix: 复现步骤", mixed);
  assert.ok(mixed_url.length <= _Internal.GITHUB_NEW_ISSUE_MAX_URL, `混合长正文 URL 超限：${mixed_url.length}`);
  assert.ok(new URL(mixed_url).searchParams.get("body").includes("复现步骤"));
});

test("IsAllowedFeedbackUrl_：仅允许本项目 GitHub 预填新建 Issue URL", () => {
  const ok_url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "Fix: 标题", "正文");
  assert.equal(_Internal.IsAllowedFeedbackUrl_(ok_url), true);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("https://github.com/gain1221/sessionDaemon/issues/new?title=x"), true);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("https://github.com/gain1221/sessionDaemon/issues/new"), false, "缺少预填参数");
  assert.equal(_Internal.IsAllowedFeedbackUrl_("https://github.com/gain1221/sessionDaemon/issues"), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("https://evil.example.com/gain1221/sessionDaemon/issues/new?title=x"), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("http://github.com/gain1221/sessionDaemon/issues/new?title=x"), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("https://github.com/other/repo/issues/new?title=x"), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_("javascript:alert(1)"), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_(""), false);
  assert.equal(_Internal.IsAllowedFeedbackUrl_(null), false);
});

test("POST /api/feedback/open-url：校验 URL 并用默认浏览器打开（测试禁用真实打开）", async () => {
  await WithEnv_({ SESSIONDAE_FEEDBACK_OPEN_BROWSER: "0", SESSIONDAE_FEEDBACK_REPO: undefined }, async () => {
    const handlers = new Map();
    RegisterFeedbackRoutes({ get: (p, h) => handlers.set(`GET ${p}`, h), post: (p, h) => handlers.set(`POST ${p}`, h) }, {
      config: { log_dir: tmpdir(), server_version: "test", is_container: false },
    });
    const ok_url = _Internal.BuildGithubNewIssueUrl_("gain1221/sessionDaemon", "Fix: 标题", "正文");

    let res = MakeFakeRes_();
    let req = MakeJsonReq_({ url: ok_url });
    req.socket = { remoteAddress: "127.0.0.1" };
    handlers.get("POST /api/feedback/open-url")(req, res);
    await WaitFor_(() => res.body !== null);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json(), { ok: false, opened: false });

    res = MakeFakeRes_();
    req = MakeJsonReq_({ url: "https://evil.example.com/x" });
    req.socket = { remoteAddress: "127.0.0.1" };
    handlers.get("POST /api/feedback/open-url")(req, res);
    await WaitFor_(() => res.body !== null);
    assert.equal(res.status, 400);
    assert.equal(res.json().error, "invalid url");
  });
});

test("POST /api/feedback/submit：无 token 时降级为返回 GitHub 预填 Issue URL，并附带 Server Meta 与日志尾", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sd-feedback-route-"));
  try {
    writeFileSync(join(dir, "server.out.log"), "SERVER-OUT-LOG-LINE\n", "utf8");
    await WithEnv_({
      GITHUB_FEEDBACK_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      SESSIONDAE_FEEDBACK_REPO: undefined,
      SESSIONDAE_FEEDBACK_OPEN_BROWSER: "0",
    }, async () => {
      const handlers = new Map();
      const router = {
        get: (p, h) => handlers.set(`GET ${p}`, h),
        post: (p, h) => handlers.set(`POST ${p}`, h),
      };
      RegisterFeedbackRoutes(router, {
        config: { log_dir: dir, server_version: "1.2.3", is_container: false },
      });
      const res = MakeFakeRes_();
      const req = MakeJsonReq_({ title: "Fix: 测试反馈", body: "## Steps to Reproduce\n1. 点击提交反馈" });
      req.socket = { remoteAddress: "127.0.0.1" };
      handlers.get("POST /api/feedback/submit")(req, res);
      await WaitFor_(() => res.body !== null);

      assert.equal(res.status, 200);
      const data = res.json();
      assert.equal(data.fallback, "browser");
      assert.equal(data.opened, false);
      const u = new URL(data.url);
      assert.equal(u.origin + u.pathname, "https://github.com/gain1221/sessionDaemon/issues/new");
      assert.equal(u.searchParams.get("title"), "Fix: 测试反馈");
      const body = u.searchParams.get("body");
      assert.ok(body.includes("点击提交反馈"));
      assert.ok(body.includes("## Server Meta"));
      assert.ok(body.includes(`"suite_version": "1.2.3"`));
      assert.ok(body.includes("SERVER-OUT-LOG-LINE"), "Server Logs 应读到 server.out.log");
    });
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("POST /api/feedback/submit：非 loopback 请求被 403 拒绝", async () => {
  await WithEnv_({ SESSIONDAE_FEEDBACK_OPEN_BROWSER: "0" }, async () => {
    const handlers = new Map();
    RegisterFeedbackRoutes({ get: (p, h) => handlers.set(`GET ${p}`, h), post: (p, h) => handlers.set(`POST ${p}`, h) }, {
      config: { log_dir: tmpdir(), server_version: "test", is_container: false },
    });
    const res = MakeFakeRes_();
    const req = MakeJsonReq_({ title: "t", body: "b" });
    req.socket = { remoteAddress: "192.168.1.50" };
    handlers.get("POST /api/feedback/submit")(req, res);
    await WaitFor_(() => res.body !== null);
    assert.equal(res.status, 403);
    assert.equal(res.json().error, "loopback only");
  });
});
