// sessionDae/server/services/runtime-roots.mjs
//
// 运行时根目录解析：canonical/effective home、data_dir（~/.sessionDae）、~/.claude、teams、projects、workspace 等路径。

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const ROOT_CONTAINER_WORKSPACE = "/home/caros";

function DefaultIsDir_(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function NormalizeAbs_(p) {
  return (typeof p === "string" && p) ? resolve(p) : "";
}

export function ShouldUseRootContainerWorkspace({
  uid = process.getuid?.(),
  is_dir = DefaultIsDir_,
  root_container_workspace = ROOT_CONTAINER_WORKSPACE,
} = {}) {
  return uid === 0 && is_dir(root_container_workspace);
}

export function BuildRuntimeRoots({
  home_dir,
  uid = process.getuid?.(),
  env = process.env,
  is_dir = DefaultIsDir_,
  root_container_workspace = ROOT_CONTAINER_WORKSPACE,
}) {
  const canonical_home = resolve(home_dir);
  // Data-dir override (operator/test class, same trust level as SESSIONDAE_LOG_DIR):
  // an absolute SESSIONDAE_WEB_DATA_DIR relocates ~/.sessionDae so an isolated
  // second instance (repro / e2e) never shares sessions.json or PTY state with
  // the live server. Unset → historical <home>/.sessionDae.
  const data_dir = env.SESSIONDAE_WEB_DATA_DIR
    ? resolve(env.SESSIONDAE_WEB_DATA_DIR)
    : resolve(canonical_home, ".sessionDae");
  const claude_config_dir = resolve(canonical_home, ".claude");
  const resolved_root_workspace = resolve(root_container_workspace);
  const factory_workspace_cwd = ShouldUseRootContainerWorkspace({ uid, is_dir, root_container_workspace })
    ? resolved_root_workspace
    : canonical_home;

  return {
    canonical_home,
    home_dir: canonical_home,
    effective_home: canonical_home,
    data_dir,
    claude_config_dir,
    projects_dir: resolve(claude_config_dir, "projects"),
    teams_root: resolve(claude_config_dir, "teams"),
    workspace_bucket_root: resolve(data_dir, "workspaces"),
    factory_workspace_cwd,
    default_workspace_root: factory_workspace_cwd,
    deprecated_sessionDae_home_hint: NormalizeAbs_(env.SESSIONDAE_HOME),
  };
}

export function HasLegacyState(home) {
  return existsSync(resolve(home, ".sessionDae")) || existsSync(resolve(home, ".claude"));
}

export function LegacyHomeCandidates({
  canonical_home,
  env_home_hint = "",
  explicit_hints = [],
  is_dir = DefaultIsDir_,
  has_legacy_state = HasLegacyState,
  root_container_workspace = ROOT_CONTAINER_WORKSPACE,
}) {
  const out = [];
  const seen = new Set([resolve(canonical_home)]);
  const add = (p) => {
    const normalized = NormalizeAbs_(p);
    if (!normalized || seen.has(normalized)) return;
    if (!is_dir(normalized)) return;
    if (!has_legacy_state(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };

  add(root_container_workspace);
  add(env_home_hint);
  for (const hint of explicit_hints) add(hint);
  return out;
}
