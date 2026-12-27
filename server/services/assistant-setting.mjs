// services/assistant-setting.mjs — the node's "assistant on/off" switch (personal-assistant M1, §10 item 2:
// off by default, the user turns it on in the settings).
//
// The assistant needs two services that load ONCE at boot from the environment: form one (SESSIONDAE_LONG_TASKS)
// and standby (SESSIONDAE_STANDBY). The switch is a file under the data dir that the boot reads to fill those two
// when the environment does not set them — so an operator's explicit env still wins (and the page says it is
// locked), and flipping the switch takes effect on the next start (the page offers the existing restart).
//
//   <data_dir>/assistant-setting.json  { "enabled": true|false, "at": ISO, "by": "<email, local or null>" }
//
// `by` is the email of the node owner whose login saved the switch: the route saves it for the owner's browser
// only (routes/assistant-setting-api.mjs) — a merely local caller reads the switch and never writes it.
//
// Turning it ON asks for both services; turning it OFF asks only standby to stay off — form one is a feature of
// its own, an operator may run it without the assistant, and the switch never takes it away.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WriteFileAtomic_ } from "./standby-blobs.mjs";

export const ASSISTANT_SETTING_FILE = "assistant-setting.json";

export function AssistantSettingPath(data_dir) {
  return join(data_dir, ASSISTANT_SETTING_FILE);
}

/** The saved switch: true / false, or null when never set (or unreadable — the default then applies: off). */
export function ReadAssistantSetting(data_dir) {
  try {
    const v = JSON.parse(readFileSync(AssistantSettingPath(data_dir), "utf8"));
    return typeof v?.enabled === "boolean" ? v.enabled : null;
  } catch {
    return null;
  }
}

/** Persist the switch (atomic, 0600). Returns the saved value. */
export function WriteAssistantSetting(data_dir, enabled, { by = null, now = () => new Date().toISOString() } = {}) {
  if (typeof enabled !== "boolean") throw new TypeError("enabled must be true or false");
  WriteFileAtomic_(AssistantSettingPath(data_dir), `${JSON.stringify({ enabled, at: now(), ...(by != null ? { by } : {}) }, null, 2)}\n`, 0o600);
  return enabled;
}

const EXPLICIT = (v) => v === "1" || v === "0";

/**
 * The environment the boot reads for the two services, with the saved switch filling what the environment leaves
 * unset. Pure. `locked` names the variables the environment set explicitly ("1"/"0") — those beat the switch.
 */
export function AssistantFeatureEnv(env, saved) {
  const out = { ...env };
  const locked = { standby: EXPLICIT(env.SESSIONDAE_STANDBY), long_tasks: EXPLICIT(env.SESSIONDAE_LONG_TASKS) };
  if (saved === true) {
    if (!locked.standby) out.SESSIONDAE_STANDBY = "1";
    if (!locked.long_tasks) out.SESSIONDAE_LONG_TASKS = "1";
  } else if (saved === false) {
    if (!locked.standby) out.SESSIONDAE_STANDBY = "0";
  }
  return { env: out, locked };
}

function WillRun_(env, saved, portal) {
  const { env: eff } = AssistantFeatureEnv(env, saved);
  return !portal && eff.SESSIONDAE_STANDBY === "1" && eff.SESSIONDAE_LONG_TASKS === "1";
}

/**
 * What the settings page shows: the saved switch, what the boot will do with it, what runs now, and whether a
 * restart stands between the two. `running` = this process has the standby service loaded; `boot_saved` = the
 * switch as THIS process booted with it (M1 review round 2, P3-5): when this very boot should have run the
 * assistant and did not, a restart changes nothing — the page says "it did not start, see the log" instead of
 * offering restart after restart.
 */
export function AssistantSettingView({ env, saved, boot_saved = undefined, running, portal }) {
  const { locked } = AssistantFeatureEnv(env, saved);
  const will_run = WillRun_(env, saved, portal);
  // Unknown boot value (a caller that does not track it): never claim a failed start.
  const failed_to_start = boot_saved !== undefined && !portal && will_run && !running && WillRun_(env, boot_saved, portal);
  return {
    supported: !portal,
    saved,
    enabled: saved === true,
    locked,
    // The environment forces a value the switch cannot change.
    env_forces: locked.standby ? (env.SESSIONDAE_STANDBY === "1" ? "on" : "off") : null,
    long_tasks_forced_off: locked.long_tasks && env.SESSIONDAE_LONG_TASKS === "0",
    running,
    will_run,
    failed_to_start,
    restart_needed: !portal && !failed_to_start && will_run !== running,
  };
}
