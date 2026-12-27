// web/server/services/bind-host.mjs
//
// Listen-host resolution (spec 2026-10-21-web-cookie-login-gate-design §4.6 G6):
// default 127.0.0.1, container 0.0.0.0 (port mapping needs a non-loopback bind),
// SESSIONDAE_BIND overrides both.

import { existsSync, readFileSync } from "node:fs";
import { IsLoopbackAddr } from "./headless-runner.mjs";

// Mirror scripts/installer/start.sh:50, stop.sh:33, package-all.sh:48, install.sh:75
// — `/.dockerenv` || `/run/.containerenv` || cgroup `(docker|lxc|kubepods|containerd)`.
// `podman` is added on top of the installer's set (plan §"Resolved details" 5):
// rootless podman usually only leaves `/run/.containerenv`, but cgroup-scope text
// like `podman-1234.scope` shows up on hosts where the cgroup namespace is off.
export function DetectContainer_({
  exists = existsSync,
  read_text = (p) => readFileSync(p, "utf8"),
  cgroup_path = "/proc/1/cgroup",
} = {}) {
  if (exists("/.dockerenv") || exists("/run/.containerenv")) return true;
  try {
    return /(docker|lxc|kubepods|containerd|podman)/.test(read_text(cgroup_path));
  } catch {
    return false;
  }
}

/** Resolve the host `listen()` should bind.
 *  → { host, source: "env"|"dockerenv"|"default", non_loopback }
 *  A trimmed non-empty `env_bind` always wins; otherwise containers get "0.0.0.0",
 *  everything else stays on loopback. `non_loopback` is the real
 *  `IsLoopbackAddr` verdict so ::1 / ::ffff:127.0.0.1 / localhost are not
 *  mistaken for exposed binds. */
export function ResolveBindHost_({ env_bind, is_container = DetectContainer_() } = {}) {
  const trimmed = typeof env_bind === "string" ? env_bind.trim() : "";
  if (trimmed) return { host: trimmed, source: "env", non_loopback: !IsLoopbackAddr(trimmed) };
  if (is_container) return { host: "0.0.0.0", source: "dockerenv", non_loopback: true };
  return { host: "127.0.0.1", source: "default", non_loopback: false };
}