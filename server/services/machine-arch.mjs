// web/server/services/machine-arch.mjs
//
// Machine-architecture detection (issue #74).
//
// Why not process.arch: on Apple Silicon the whole install can run under
// Rosetta — x64 `bin/node` executing on arm64 hardware reports
// process.arch === "x64". Using that to pick a release artifact makes the
// client download macos-x64 forever (self-locking: the x64 node keeps
// reporting x64), even though an arm64 build exists.
//
// Machine truth on macOS is `sysctl -n hw.optional.arm64`:
//   "1"  → Apple Silicon (accurate even under Rosetta)
//   err  → Intel Mac (the oid does not exist)
// On Linux/containers there is no Rosetta equivalent, `uname -m` suffices.

import { spawnSync } from "node:child_process";

/** Run a command, returning { status, stdout }. Injected in tests. */
export function RunCommand_(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf-8", timeout: 5000, windowsHide: true });
  return { status: r.status === null ? 1 : r.status, stdout: (r.stdout || "").trim() };
}

/** Detect the machine's real architecture: "arm64" | "x64".
 *
 *  Deps are injectable for tests: { platform, run }.
 *  Never throws — any probe failure downgrades to "x64", which keeps the
 *  client on the runnable (Rosetta-compatible) artifact rather than
 *  rejecting updates entirely.
 */
export function DetectMachineArch_(deps = {}) {
  const platform = deps.platform || process.platform;
  const run = deps.run || RunCommand_;
  try {
    if (platform === "darwin") {
      const r = run("sysctl", ["-n", "hw.optional.arm64"]);
      return r.status === 0 && String(r.stdout).trim() === "1" ? "arm64" : "x64";
    }
    if (platform === "win32") {
      // Only win-x64 artifacts are published; ARM Windows runs them under
      // x64 emulation. Report x64 so artifact selection keeps working.
      return "x64";
    }
    const r = run("uname", ["-m"]);
    const m = String(r.stdout || "").toLowerCase();
    return m.includes("aarch64") || m.includes("arm64") ? "arm64" : "x64";
  } catch {
    return "x64";
  }
}