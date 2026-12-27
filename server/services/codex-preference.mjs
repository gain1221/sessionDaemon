// sessionDae/server/services/codex-preference.mjs
//
// Codex 偏好：个人账号 / 平台服务商模式的读取与判定（配合 codex-model / config.toml 投影）。

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Shared by the web server, login and standalone sync. Don"t cache across processes.
export function PersonalCodexPath_(home = homedir()) {
  return join(home, ".canon", "personal-codex");
}

export function UsesPersonalCodex_(home) {
  return existsSync(PersonalCodexPath_(home));
}
