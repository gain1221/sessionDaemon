// web/server/services/standby-egress-auth.mjs — the owner's GitLab token as a git call's credential (M2 design §6.1).
//
// One place decides when the owner's token may ride a git call, used by the egress (push) and by the mirror fetch
// (the baseline of a private repo, 2026-12-09): only for a repo the egress maps, only over https, only to the
// egress's own GitLab host — and only as this one call's environment (http.extraHeader via GIT_CONFIG_*), never in
// argv, never in a config file, never in a worker's session. No dependencies beyond node: the egress, the dispatch
// service and the config validation all import it without a cycle.

import { devNull } from "node:os"; // core.hooksPath: the platform null device, said explicitly (Git for Windows maps "/dev/null" to nul itself — M8)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Fixed git flags for every git call the egress and the mirror fetch make (one table, review 810 #39 — it was copied
 * into each module and had to be kept in step by hand): no hooks run, no fsmonitor daemon starts under a server, and
 * the ext:: transport (which runs an arbitrary command) is never allowed.
 */
export const EGRESS_GIT_FLAGS = Object.freeze(["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never"]);

/** The host an address points at (https/http/ssh URL or scp-like user@host:path), lowercased; null otherwise. */
export function AddressHost(address) {
  const a = String(address ?? "");
  try {
    if (/^(https?|ssh):\/\//i.test(a)) return new URL(a).hostname.toLowerCase();
  } catch {
    return null;
  }
  const scp = /^[^@\s/]+@([^:\s/]+):/.exec(a);
  return scp ? scp[1].toLowerCase() : null;
}

/** host[:port] of an https URL, lowercased, the default port dropped; null otherwise.
 *
 * Exported because the config-side gates (ValidateAgentConfig, the egress's pre-push check) must compare
 * by the SAME criterion the token attach uses: a port is part of the host the token belongs to, and a
 * same-host different-port push target passes a hostname-only check only to push tokenless forever. */
export function HttpsAuthority(u) {
  try {
    const url = new URL(String(u ?? ""));
    return url.protocol === "https:" ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Whether the owner's token may be attached to a git call against `address`: ONLY an https address on the egress's
 * own host AND port (review fix: the hostname alone let base_url https://h:8443 hand the token to https://h).
 * The egress's own address check and the mirror fetch ask this same question here, in one place.
 */
export function IsTokenAddress(address, base_url) {
  const authority = HttpsAuthority(address);
  return authority != null && authority === HttpsAuthority(base_url);
}

/**
 * The config entries a git call that carries the owner's token runs with: the token as git's HTTP auth header —
 * only for an address IsTokenAddress accepts — and NO redirect following (review fix, security, verified against
 * git 2.55: a 30x to another host is followed by default, and git's own follow-up request to that host then
 * carries http.extraHeader). A redirect is an error instead; the address is the egress's own GitLab or nothing.
 */
export function GitAuthConfig(address, token, base_url) {
  if (!IsTokenAddress(address, base_url)) return [];
  return [
    ["http.extraHeader", `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`],
    ["http.followRedirects", "false"],
  ];
}

/**
 * The config entries a git call against `address` for `repo_cfg` may carry: the owner's token header when the repo
 * is mapped by the egress and the address is on its host over https; [] otherwise — including when the token file
 * is missing or empty (the call then runs without, and fails the way it always did).
 */
export function EgressGitAuth(paths, agent_config, repo_cfg, address) {
  const eg = agent_config?.egress?.gitlab ?? null;
  if (eg == null || repo_cfg == null || eg.projects?.[repo_cfg.repo] == null) return [];
  let token = "";
  try {
    token = readFileSync(paths.secret(eg.token_secret), "utf8").trim();
  } catch {
    return [];
  }
  if (token === "") return [];
  return GitAuthConfig(address, token, eg.base_url);
}

/** The env entries for a list of git config entries (GIT_CONFIG_COUNT / KEY_n / VALUE_n). */
export function GitConfigEnv(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return {};
  const env = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/**
 * The environment of a git call that carries the owner's token (the egress's push, the mirror's fetch of a mapped
 * repo — review fix 2026-12-09: the fetch had the header but not this isolation): no inherited GIT_* variable, no
 * system config, an EMPTY global config — no credential helper answering with some other stored login or prompting,
 * no url.insteadOf sending the header to another host —, no terminal prompt; only `config_entries` apply.
 */
export function IsolatedGitEnv(base_env, empty_global, config_entries = []) {
  const env = {};
  for (const [k, v] of Object.entries(base_env ?? {})) {
    if (/^GIT_/.test(k)) continue;
    env[k] = v;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = empty_global;
  return { ...env, ...GitConfigEnv(config_entries) };
}

/** The empty global config file under `dir` (the null device is not a readable config on every platform). */
export function EnsureEmptyGitConfig(dir) {
  const f = join(dir, "empty-gitconfig");
  // Rewritten EMPTY before every use (review fix, security): a file trusted to be empty but never re-checked is a
  // config anything that can write there controls (an insteadOf would carry the token header to another host).
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, "");
  return f;
}
