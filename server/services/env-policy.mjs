// sessionDae/server/services/env-policy.mjs
//
// 环境变量策略：定义允许从父进程透传给子会话的 CLAUDE_* 白名单等规则。

const ALLOWED_CLAUDE_ENV = new Set([
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_SONNET_MODEL",
  "CLAUDE_CODE_SUBAGENT_HAIKU_MODEL",
]);

export function IsAllowedClaudeEnv(key) {
  return ALLOWED_CLAUDE_ENV.has(key);
}
