// sessionDae/server/services/plugin-discovery.mjs
//
// 插件目录发现：扫描已安装插件目录并生成 --plugin-dir 参数列表。

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Discovery is cached per canonical home and revalidated against the
// installed_plugins.json stat signature on every call. Install/uninstall is
// performed by the CLI rewriting that file, so a changed signature drops the
// cached result and the next session spawn sees the new plugin set without a
// server restart.
const cached_plugin_dirs_by_home_ = new Map();

function StatSignature_(path) {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch {
    return "missing";
  }
}

/**
 * Discover installed plugins from ~/.claude/plugins/installed_plugins.json.
 * Returns absolute paths suitable for --plugin-dir.
 *
 * Installed plugins live in the cache/ directory and are referenced by
 * installPath in installed_plugins.json — the same source the CLI's normal
 * non-bare plugin loader reads.
 */
export function GetInstalledPluginDirs_(canonical_home) {
  const home = resolve(canonical_home || homedir());
  const installed_json = join(home, ".claude", "plugins", "installed_plugins.json");
  const signature = StatSignature_(installed_json);
  const cached = cached_plugin_dirs_by_home_.get(home);
  if (cached && cached.signature === signature) return cached.dirs;

  const plugin_dirs = [];
  try {
    const data = JSON.parse(readFileSync(installed_json, "utf-8"));
    const plugins = data && data.plugins;
    if (plugins && typeof plugins === "object") {
      const already = new Set(plugin_dirs);
      for (const entries of Object.values(plugins)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          const install_path = entry && entry.installPath;
          if (typeof install_path !== "string") continue;
          const resolved = resolve(install_path);
          if (already.has(resolved)) continue;
          const manifest = join(resolved, ".claude-plugin", "plugin.json");
          if (existsSync(manifest)) {
            plugin_dirs.push(resolved);
            already.add(resolved);
          }
        }
      }
    }
  } catch {
    // Ignore errors — plugins are optional.
  }

  cached_plugin_dirs_by_home_.set(home, { signature, dirs: plugin_dirs });
  return plugin_dirs;
}
