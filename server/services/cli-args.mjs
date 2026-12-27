// web/server/services/cli-args.mjs
//
// Top-level argv guard for the sessionDae server entrypoint.
//
// Problem: the launcher only recognizes a few subcommands; every
// other argument (including `--version`, `--help`, `-v`, `-h`, typos) falls
// through to `exec node index.mjs`, which has NO argv parsing and unconditionally
// boots the whole server. That means `sessionDae --version` starts a server
// (and can clash with the port of an already-running one) instead of printing
// the version and exiting.
//
// This guard runs as the very first thing in index.mjs and short-circuits the
// common "query, don't start" intents before any heavy startup logic runs.
//
// Exposed as pure functions so they can be unit-tested without booting a server.

import { readFileSync as ReadFileSync, existsSync as ExistsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

// Build a short usage string. Kept dependency-free (no env/config) so the help
// path can run even when the install is half-broken.
export function UsageText_() {
  return [
    "Usage: sessionDae [subcommand] [options]",
    "",
    "Subcommands:",
    "  (no args)            Start the multi-session web server (default).",
    "  login                Log in via Canon (authenticate this machine).",
    "  sync [--refresh] [--json]",
    "                       Pull the latest gateway model list into the codex",
    "                       catalog and the sessionDae model cache.",
    "  logs --email <email> --start YYYY-MM-DD --end YYYY-MM-DD",
    "                       Query one user's AI conversation history from the",
    "                       history-api (<=7 days). Options: --level 1|2|3,",
    "                       --include-dept, --page-size N, --all, --out FILE, --json.",
    "  rename <name>        Rename this machine's displayName on the relay (one-shot).",
    "",
    "Options:",
    "  -v, --version    Print the installed suite version and exit.",
    "  -h, --help       Show this help and exit.",
    "",
    "Any other flag is passed through to the server. If you meant to query",
    "something, this CLI has no other introspection flags — start the server",
    "with no arguments and use the browser UI.",
  ].join("\n");
}

// Extract a usable version string from a VERSION file's contents.
// The VERSION file looks like:
//   suite: 0.0.135
//   cli: 2.1.87
//   ...
// The whole block is small and human-useful, so we surface it trimmed.
export function ParseVersionFile_(contents) {
  if (typeof contents !== "string") return null;
  const trimmed = contents.trim();
  return trimmed.length ? trimmed : null;
}

// Resolve the VERSION file path. server_dir is the web/server directory at
// runtime; the VERSION file lives two levels up (install root).
//
// The trap (2026-11-26, real 1.0.121 win-x64: `sessionDae -v` printed
// "version unknown"): callers default server_dir to import.meta.dirname,
// which is web/server/services — one level deeper than the parameter name
// implies. Anchoring on the module's own dir and walking up one gives the
// true server root, so the default and an explicit server_dir agree.
const SERVER_DIR_FROM_MODULE = resolve(import.meta.dirname, ".."); // web/server

export function ResolveVersionPath_(server_dir) {
  const base = server_dir ? resolve(server_dir) : SERVER_DIR_FROM_MODULE;
  return resolve(base, "..", "..", "VERSION");
}

// Resolve the cli-rename.mjs entry-script path. server_dir is web/server at
// runtime (or services/ — both resolve to the same file because cli-rename.mjs
// lives at web/server/cli-rename.mjs, one level up from services/).
export function ResolveCliRenamePath_(server_dir) {
  // import.meta.dirname in this file = web/server/services/. cli-rename.mjs
  // lives at web/server/cli-rename.mjs (sibling of canon-login-cli.mjs),
  // one level up. resolve handles both the explicit
  // server_dir=web/server and the default services/ dirname correctly.
  const base = server_dir ?? import.meta.dirname;
  return resolve(base, "..", "cli-rename.mjs");
}

// Default spawnSync wrapper — kept as a named export so tests can swap it
// without depending on node:child_process internals.
export function DefaultSpawnSync_(cmd, args, opts) {
  return spawnSync(cmd, args, opts);
}

// Decide whether `argv` is a version/help intent that should short-circuit boot.
// Returns one of:
//   { handled: false }                          — not an introspection flag, proceed to boot
//   { handled: true, exitCode, output, stream } — caller writes `output` to the
//       named stream ("stdout" | "stderr") and exits with exitCode.
//
// `deps` (all optional, for testing):
//   deps.argv        — string[] (default process.argv.slice(2))
//   deps.server_dir  — dir of web/server (default import.meta.dirname)
//   deps.exists      — (path) => bool (default: fs.existsSync)
//   deps.read_file   — (path) => string (default: fs.readFileSync utf8)
export function HandleVersionHelpArg_(deps = {}) {
  const argv = deps.argv ?? process.argv.slice(2);
  // Only the FIRST positional arg is considered (`sessionDae logs --version`
  // is a pass-through, not a version query).
  const first = argv[0];

  if (first === "-v" || first === "--version") {
    const server_dir = deps.server_dir ?? import.meta.dirname;
    const exists = deps.exists ?? ExistsSync;
    const read_file = deps.read_file ?? ((p) => ReadFileSync(p, "utf-8"));
    const path = ResolveVersionPath_(server_dir);
    if (exists(path)) {
      const v = ParseVersionFile_(read_file(path));
      if (v) return { handled: true, exitCode: 0, output: v, stream: "stdout" };
    }
    // VERSION file missing/unreadable — still exit 0 so scripts checking the
    // flag don't hang on a server boot, but say so honestly.
    return { handled: true, exitCode: 0, output: "sessionDae (version unknown)", stream: "stdout" };
  }

  if (first === "-h" || first === "--help") {
    return { handled: true, exitCode: 0, output: UsageText_(), stream: "stdout" };
  }

  // Cross-node-access m2-t8: `sessionDae rename <name>` subcommand.
  //
  // The rename work is async (HTTP POST to relay-server, device-token ensure,
  // machine metadata read + encrypt), but the existing caller in index.mjs
  // treats HandleVersionHelpArg_ as a sync function (it does NOT await). We
  // bridge sync→async by spawnSyncing cli-rename.mjs as a child node process:
  // the child runs HandleRenameSubcommand, captures its own stdout/stderr,
  // and exits with the right code. The parent captures the child's streams
  // and returns the standard {handled, exitCode, output, stream} shape so
  // the caller writes the captured output and exits — identical to the
  // --version/--help path.
  //
  // Why not call HandleRenameSubcommand directly inline? It's async, and
  // making HandleVersionHelpArg_ return a Promise would silently break the
  // existing sync caller (a Promise's `.handled` is undefined → guard falls
  // through → server boots → process.exit kills the in-flight rename POST).
  // spawnSync avoids touching index.mjs (off-limits for this task).
  //
  // deps.spawn_sync is injectable so the m2-t10 test can stub the subprocess
  // without spawning a real node child.
  if (first === "rename") {
    const rest = argv.slice(1);
    const server_dir = deps.server_dir ?? import.meta.dirname;
    const cli_rename_path = ResolveCliRenamePath_(server_dir);
    const spawn_sync = deps.spawn_sync ?? DefaultSpawnSync_;
    const result = spawn_sync(process.execPath, [cli_rename_path, ...rest], {
      stdio: "pipe",
      encoding: "utf8",
    });
    const status = (result && typeof result.status === "number") ? result.status : 1;
    const stdout = (result && typeof result.stdout === "string") ? result.stdout.replace(/\n+$/, "") : "";
    const stderr = (result && typeof result.stderr === "string") ? result.stderr.replace(/\n+$/, "") : "";
    if (status === 0) {
      return {
        handled: true,
        exitCode: 0,
        output: stdout,
        stream: "stdout",
      };
    }
    return {
      handled: true,
      exitCode: status,
      // Prefer stderr (the rename CLI writes errors there); fall back to
      // stdout for unexpected subprocess shapes that wrote only to stdout.
      output: stderr || stdout,
      stream: "stderr",
    };
  }

  return { handled: false };
}
