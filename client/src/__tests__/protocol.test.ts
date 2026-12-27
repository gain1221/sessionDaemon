// sessionDae/client/src/__tests__/protocol.test.ts
// 协议常量与类型守卫的最小单测（vitest）。

import { describe, expect, it } from "vitest";
import { MSG } from "../protocol/messages.ts";
import { AssertNever_ } from "../protocol/types.ts";
import type { AuthStatusPayload, LocalConfigChangedMessage, StructuredEventRecord } from "../protocol/types.ts";

describe("protocol messages", () => {
  it("MSG 常量集合包含本地模式增量消息", () => {
    expect(MSG.LOCAL_CONFIG_CHANGED).toBe("local-config-changed");
    expect(MSG.SERVER_HELLO).toBe("server-hello");
    expect(MSG.SESSION_CREATE).toBe("session-create");
    expect(MSG.INPUT_SUBMIT).toBe("input-submit");
  });

  it("常量值唯一", () => {
    const values = Object.values(MSG);
    expect(new Set(values).size).toBe(values.length);
  });

  it("本地配置广播载荷形状", () => {
    const msg: LocalConfigChangedMessage = {
      type: "local-config-changed",
      ok: true,
      base_url: "https://api.deepseek.com/anthropic",
      key_alias: "sk-7…c14c",
      models_source: "local",
      config_error: null,
      changed_at: Date.now(),
    };
    expect(msg.type).toBe(MSG.LOCAL_CONFIG_CHANGED);
    expect(msg.key_alias).not.toContain("sk-7ab098d016d1423c822e200a0972c14c");
  });

  it("认证状态（本地模式）可携带配置字段", () => {
    const status: AuthStatusPayload = {
      authed: true,
      logged_in: true,
      provider: "local",
      mode: "local",
      auth_mode: "local",
      local_base_url: "https://api.deepseek.com/anthropic",
      config_path: "C:/Users/me/.claude/settings.json",
      config_ok: true,
      config_error: null,
      key_alias: "sk-7…c14c",
      models_count: 3,
    };
    expect(status.config_ok).toBe(true);
    expect(status.auth_mode).toBe("local");
  });

  it("结构化事件记录支持流式与终态", () => {
    const ev: StructuredEventRecord = {
      id: "e1", session_id: "s1", turn: "s1:0", time: 1, seq: 1,
      type: "assistant_message", message_id: "m1", status: "streaming",
      content: { text: "hi" }, metadata: { source: "claude_cli" },
    };
    expect(ev.status).toBe("streaming");
  });

  it("AssertNever_ 对非法值抛错", () => {
    expect(() => AssertNever_("oops" as never, "test")).toThrow(/Unexpected test/);
  });
});
