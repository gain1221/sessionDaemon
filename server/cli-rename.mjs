// web/server/cli-rename.mjs
//
// CLI entrypoint: sessionDae rename <name>
//
// One-shot rename of this machine's displayName in the relay server's machine
// registry. Reads machine-id + machine-key from the same paths as
// relay-machine-client.mjs (~/.sessionDae/machine-id, ~/.sessionDae/machine-key),
// obtains a relay device token via EnsureRelayDeviceToken, then POSTs
// /v1/machines with metadata where displayName = the new name. The relay
// treats this as found→UPDATE (same idempotent semantics as the initial
// registration POST: 200/201 = created/updated, 409 = already-registered
// with identical payload — both treated as success here).
//
// This is a one-shot CLI. It does NOT start the web server, does NOT spawn
// any PTY, does NOT open a Socket.IO connection, does NOT touch publicKey /
// dataEncryptionKey envelopes (those are managed by relay-machine-client.mjs
// during normal server runtime — see relay-machine-client.mjs:386 comment
// "POST /v1/machines never nulls an existing key").
//
// Why standalone (not via NewMachineSyncClient): relay-machine-client.mjs's
// CreateRelayMachineClient/NewMachineSyncClient starts a Socket.IO connection
// + RPC handlers + session multiplexer. None of that is needed for a one-shot
// rename. m2-t5 will later add a RenameMachine method to that file; until
// then this CLI re-implements the minimal POST using the exported surface
// (EnsureRelayDeviceToken, RelayDeviceCredentialStore) + mirrors the
// machine metadata shape (_BuildMachineMetadata at line ~655-689).
//
// Usage: node web/server/cli-rename.mjs <name>
// Run:   sessionDae rename <name>

import { homedir as OsHomedir, hostname as OsHostname } from "node:os";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join as PathJoin } from "node:path";
import { randomBytes, createCipheriv } from "node:crypto";
import { fileURLToPath } from "node:url";

import { EnsureRelayDeviceToken } from "./services/relay-device-auth.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./services/relay-device-flow.mjs";

const TAG = "sessionDae rename";
const FETCH_TIMEOUT_MS = 15000;
// Mirror relay-machine-client.mjs:62. Bumping independently would diverge
// from the server's HTTP behaviour for no benefit.
const NAME_MAX_LEN = 64;

// ---------- State file paths (mirror relay-machine-client.mjs:197,356,377) ----------

function HappyDir_(home_dir) {
  // Mirrors relay-machine-client.mjs:_HappyDir (line 197). Same env override.
  return process.env.SESSIONDAE_WEB_HOME_DIR || PathJoin(home_dir || OsHomedir(), ".sessionDae");
}

function MachineIdPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-id");
}

function MachineKeyPath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-key");
}

// 2026-10-25 rename fix: persist the new name locally (same file the running
// server's relay-machine-client reads — mirror of its _MachineDisplayNamePath).
// Without this, a rename done via CLI while the server is down (or running)
// never shows in /api/node-list's self entry, and the next server boot's
// re-register reverts the relay row to the hostname default.
function MachineDisplayNamePath_(home_dir) {
  return PathJoin(HappyDir_(home_dir), "machine-display-name");
}

function PersistDisplayName_(home_dir, name) {
  try {
    const dir = HappyDir_(home_dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(MachineDisplayNamePath_(home_dir), name, { mode: 0o600 });
  } catch (e) {
    // Best-effort (mirror relay-machine-client's soft-write): the relay row
    // is already updated at this point; warn that a boot re-register could
    // revert it, but don't fail the command.
    console.error(
      `${TAG}: local persist failed (relay updated; the name may revert on the next server re-register): ${e?.message || e}`
    );
  }
}

function LoadMachineId_(home_dir) {
  const p = MachineIdPath_(home_dir);
  if (!existsSync(p)) return null;
  try {
    const id = readFileSync(p, "utf8").trim();
    return id.length ? id : null;
  } catch {
    return null;
  }
}

function LoadMachineKey_(home_dir) {
  // Mirrors _LoadOrCreateMachineKey (line 393) READ-only branch — rename
  // must NEVER create a new DEK; if the machine-key file is missing the
  // machine was never registered (or was reset) and rename would orphan the
  // metadata envelope on the relay. Bail out with a clear error instead.
  const p = MachineKeyPath_(home_dir);
  if (!existsSync(p)) return null;
  try {
    const key = Buffer.from(readFileSync(p, "utf8").trim(), "base64");
    if (key.length !== 32) return null;
    return key;
  } catch {
    return null;
  }
}

// ---------- AES-256-GCM (mirror relay-machine-client.mjs:_EncryptWithDataKey line 236) ----------

// Bundle format (matches encryption.ts:encryptWithDataKey):
//   [version=0](1 byte) + nonce(12) + ciphertext + authTag(16)
// Returns base64 string. Kept in sync with relay-machine-client.mjs to avoid
// coupling to that file's non-exported internals; if the bundle format ever
// changes upstream, this must change too.
function EncryptWithDataKey_(plainBytes, dek) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dek, nonce);
  const encrypted = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const bundle = Buffer.alloc(1 + 12 + encrypted.length + 16);
  bundle[0] = 0;
  nonce.copy(bundle, 1);
  encrypted.copy(bundle, 13);
  authTag.copy(bundle, 13 + encrypted.length);
  return bundle.toString("base64");
}

// ---------- Machine metadata builder (mirror relay-machine-client.mjs:_BuildMachineMetadata line 655-689) ----------

// The relay-app's MachineMetadataSchema (Zod) requires the full object shape;
// a partial object fails safeParse and the metadata decrypts to null,
// rendering the machine as an unreadable machine-id forever. So we mirror the
// shape _BuildMachineMetadata would send on the next server boot, with only
// `displayName` overridden to the new name.
function DetectOsType_() {
  const platform = process.platform;
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "win";
  if (platform === "linux") {
    // Container detection mirrors relay-machine-client.mjs:662.
    return (existsSync("/.dockerenv") || existsSync("/home/caros")) ? "container" : "linux";
  }
  return platform;
}

function BuildRenameMetadata_({ hostname, new_display_name, home_dir, happy_home_dir, rpc_available }) {
  const now = Date.now();
  return {
    host: hostname,
    displayName: new_display_name,
    homeDir: OsHomedir(),
    happyHomeDir: happy_home_dir,
    platform: process.platform,
    happyCliVersion: "sessionDae/1.0",
    cliAvailability: { claude: true, codex: false, gemini: false, openclaw: false, detectedAt: now },
    resumeSupport: {
      rpcAvailable: rpc_available,
      requiresSameMachine: true,
      requiresHappyAgentAuth: false,
      happyAgentAuthenticated: false,
      detectedAt: now,
    },
  };
}

function IsValidName_(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > NAME_MAX_LEN) return false;
  return true;
}

// ---------- Main: pure async, returns { ok, exitCode, message, stream } ----------

// Never writes to stdout/stderr, never calls process.exit. Caller (entry-script
// guard or cli-args.mjs dispatcher) is responsible for writing `message` to
// `stream` and exiting with `exitCode`.
//
// deps (all optional, for testing):
//   deps.home_dir     — effective HOME for state files (default: process.env.HOME || os.homedir())
//   deps.server_url   — relay server base URL (default: RELAY_DEVICE_SERVER_URL)
//   deps.fetch_impl   — fetch implementation (default: globalThis.fetch)
//   deps.hostname     — () => string (default: os.hostname())
//   deps.ensure_token — ({ home_dir, server_url, fetch_impl }) => Promise<token|null>
//                       (default: EnsureRelayDeviceToken)
export async function HandleRenameSubcommand(argv, deps = {}) {
  if (!Array.isArray(argv)) argv = [];
  const name = argv[0];

  if (!IsValidName_(name)) {
    return {
      ok: false,
      exitCode: 1,
      message: "usage: sessionDae rename <name>",
      stream: "stderr",
    };
  }
  const trimmed = name.trim();

  const home_dir = deps.home_dir ?? (process.env.HOME || OsHomedir());
  const server_url = (deps.server_url ?? RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const fetch_impl = deps.fetch_impl ?? globalThis.fetch;
  const hostname_fn = deps.hostname ?? (() => OsHostname());
  const ensure_token = deps.ensure_token ?? EnsureRelayDeviceToken;

  // Read machine identity + DEK. Both must already exist (written by the
  // server's first successful Start() — relay-machine-client.mjs:_LoadOrCreateMachineId
  // / _LoadOrCreateMachineKey). If either is missing, the machine was never
  // registered on the relay; rename would create a fresh machine row with no
  // publicKey / DEK envelope, leaving it unusable until the server next boots
  // and re-POSTs. Refuse instead of silently corrupting.
  const machine_id = LoadMachineId_(home_dir);
  const machine_key = LoadMachineKey_(home_dir);
  if (!machine_id || !machine_key) {
    return {
      ok: false,
      exitCode: 1,
      message: `machine not registered yet — start "sessionDae" once to register, then retry rename`,
      stream: "stderr",
    };
  }

  // Obtain a relay device token. EnsureRelayDeviceToken returns null without
  // starting a console device flow when the node is unclaimed (v2 §5.2 branch
  // 4: an unclaimed node requires the browser's first device flow to claim
  // it; the CLI leg never auto-launches a flow). In that case the user must
  // run "sessionDae login" first.
  let token;
  try {
    token = await ensure_token({ home_dir, server_url, fetch_impl });
  } catch (e) {
    return {
      ok: false,
      exitCode: 1,
      message: `relay device token error: ${e?.message || e}`,
      stream: "stderr",
    };
  }
  if (!token) {
    return {
      ok: false,
      exitCode: 1,
      message: `not logged in — run "sessionDae login" first`,
      stream: "stderr",
    };
  }

  // Build the new metadata payload. We don't fetch the existing metadata
  // from the relay: it's encrypted with this same machine_key, but pulling
  // it would add round-trips + a decrypt dependency for marginal benefit
  // (the only field we want to preserve is the machine's host identity,
  // which we already know locally). found→UPDATE semantics means the
  // relay overwrites the stored metadata with this new bundle on POST.
  const new_meta = BuildRenameMetadata_({
    hostname: hostname_fn(),
    new_display_name: trimmed,
    home_dir: OsHomedir(),
    happy_home_dir: HappyDir_(home_dir),
    rpc_available: false, // rename CLI is one-shot, no PTY/RPC available right now
  });

  const body = {
    id: machine_id,
    metadata: EncryptWithDataKey_(Buffer.from(JSON.stringify(new_meta)), machine_key),
    // daemonState + dataEncryptionKey intentionally omitted on rename POST:
    //   - daemonState: rename doesn't change daemon status; relay keeps the
    //     prior envelope. Sending a fresh "running" state would lie about
    //     the daemon's actual status (it may not even be running right now).
    //   - dataEncryptionKey: the multi-recipient DEK envelope was sealed at
    //     initial registration; POST /v1/machines never nulls an existing
    //     envelope (relay-machine-client.mjs:386 comment), so omitting it
    //     keeps the prior envelope intact. Rename = metadata-only UPDATE,
    //     not a re-key.
  };

  const url = `${server_url}/v1/machines`;
  try {
    const resp = await fetch_impl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    // 200/201 = created/updated; 409 = already-registered with identical
    // payload (relay treats POST /v1/machines as idempotent upsert). All
    // three are success for rename.
    if (resp.status === 200 || resp.status === 201 || resp.status === 409) {
      PersistDisplayName_(home_dir, trimmed);
      return {
        ok: true,
        exitCode: 0,
        message: `renamed to ${trimmed}`,
        stream: "stdout",
      };
    }
    let detail = "";
    try { detail = `: ${(await resp.text()).slice(0, 200)}`; } catch {}
    if (resp.status === 401) {
      return {
        ok: false,
        exitCode: 1,
        message: `relay rejected token (401) — run "sessionDae login" again${detail}`,
        stream: "stderr",
      };
    }
    return {
      ok: false,
      exitCode: 1,
      message: `relay rejected rename (HTTP ${resp.status})${detail}`,
      stream: "stderr",
    };
  } catch (e) {
    return {
      ok: false,
      exitCode: 1,
      message: `rename fetch failed: ${e?.message || e}`,
      stream: "stderr",
    };
  }
}

// ---------------------------------------------------------------------------
// Executable guard — thin wrapper that writes message + exits.
// Only runs when this file is the entry script (node cli-rename.mjs ...),
// not when imported (cli-args.mjs imports HandleRenameSubcommand for tests).
// ---------------------------------------------------------------------------

if (
  typeof import.meta.url === "string" &&
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  HandleRenameSubcommand(process.argv.slice(2)).then((r) => {
    const stream = r.stream === "stderr" ? process.stderr : process.stdout;
    stream.write(r.message + "\n");
    process.exit(r.exitCode);
  }).catch((err) => {
    process.stderr.write(`${TAG}: ${err?.message || err}\n`);
    process.exit(1);
  });
}
