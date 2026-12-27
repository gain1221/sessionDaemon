// sessionDae/server/services/codex-subscription.mjs
//
// Codex 订阅状态检测：判断本机 Codex 登录方式，决定是否保留/移除平台服务商配置。

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { _Internal as Files } from "./client-configs-apply.mjs";
import { PersonalCodexPath_, UsesPersonalCodex_ } from "./codex-preference.mjs";
import { DecodeBytes_, EncodeBytes_, ScanCodexToml_, StripBom_, TopLevelString_ } from "./codex-toml-edit.mjs";
import { ConvergeCodexEndpoint_ } from "./endpoint-converge.mjs";
import { WriteCodexModel_ } from "./codex-model-projection.mjs";

// Detach the catalog rather than deleting it: it can contain user-added models.
// Work in byte offsets so unrelated settings, BOM and line endings survive.
function DetachProvider_(body, dir) {
  const cuts = [];
  const provider = TopLevelString_(body, "model_provider");
  let table = "";
  let providerStart = null;
  const scan = ScanCodexToml_(body, (key, offset) => {
    if (providerStart !== null) cuts.push([providerStart, offset]);
    table = key;
    providerStart = /^model_providers\.sessionDae(?:\.|$)/.test(key) ? offset : null;
  }, (text, start, end) => {
    if (table || !/^\s*(model|model_provider|model_catalog_json)\s*=/.test(text)) return;
    const match = /^\s*(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(text);
    if (!match) throw new Error("无法安全修改 config.toml 中的模型配置，请检查后重试");
    const value = match[2] ?? match[3];
    if ((match[1] === "model" && (!provider || provider === "sessionDae")) || (match[1] === "model_provider" && value === "sessionDae") ||
        (match[1] === "model_catalog_json" && resolve(dir, value) === join(dir, "model-catalog.json"))) {
      cuts.push([start, end]);
    }
  });
  if (scan.open_string) throw new Error("config.toml 中有未闭合的字符串");
  if (providerStart !== null) cuts.push([providerStart, body.length]);
  for (const [start, end] of cuts.reverse()) body = body.slice(0, start) + body.slice(end);
  return body;
}

function Logout_(dir, body) {
  const store = TopLevelString_(body, "cli_auth_credentials_store");
  if (store === "keyring" || store === "auto") {
    try {
      execFileSync(process.env.SESSIONDAE_CODEX_CLI || "codex", ["logout"], {
        env: { ...process.env, CODEX_HOME: dir }, cwd: dir, stdio: "ignore", timeout: 10000,
      });
    } catch {
      throw new Error("无法退出 Codex 系统凭据，请检查 Codex CLI 后重试");
    }
  }
  rmSync(join(dir, "auth.json"), { force: true });
}

export function SaveCodexSettings_(home, personal, model) {
  const active = UsesPersonalCodex_(home);
  if (personal === active) {
    return active ? { ok: true, model: "", personal: true } : WriteCodexModel_(home, model);
  }
  const marker = PersonalCodexPath_(home);
  const dir = join(home, ".codex");
  const config = join(dir, "config.toml");
  const target = existsSync(config) ? realpathSync(config) : config;
  const raw = existsSync(target) ? readFileSync(target) : null;
  const { bom, body } = StripBom_(raw ? DecodeBytes_(raw) : "");
  if (personal) {
    const next = DetachProvider_(body, dir);
    if (next !== body) {
      Files.WriteFile_(join(Files.CreateBackupRoot_(home), "codex", "config.toml"), raw, 0o600);
    }
    Files.WriteAtomic_(marker, Buffer.from("1\n"), 0o600);
    try {
      Logout_(dir, body);
      if (next !== body) Files.WriteAtomic_(target, EncodeBytes_(bom + next), statSync(target).mode & 0o777);
    } catch (err) {
      rmSync(marker, { force: true });
      throw err;
    }
    return { ok: true, model: "", personal: true };
  }

  // Never send the personal account's credentials to the gateway on switch-back.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  Logout_(dir, body);
  rmSync(marker);
  try {
    const written = WriteCodexModel_(home, model);
    if (!written.ok) throw new Error(written.error);
    const endpoint = ConvergeCodexEndpoint_(home);
    if (!endpoint.ok) throw new Error(endpoint.error);
    return written;
  } catch (err) {
    Files.WriteAtomic_(marker, Buffer.from("1\n"), 0o600);
    throw err;
  }
}
