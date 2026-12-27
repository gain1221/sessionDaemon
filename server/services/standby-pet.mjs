// web/server/services/standby-pet.mjs
//
// The assistant's desktop companion window (personal-assistant desktop-pet design §5): whether this node has the
// desktop program, starting it for an agent, knowing whether it is running, and keeping it on the desktop.
//
// The companion is a separate process: a window program that lives on the machine the owner is sitting at, started
// by that machine's sessionDae web. There is ONE companion per machine, and it shows ONE assistant: the one the owner
// showed it for — the assistant of this machine's own sessionDae web, or, while the owner is looking at another node's
// page, the assistant on that node (its interface is reached through this machine's /node/<id>/ proxy).
//
// It needs credentials of its own. This machine's instance token opens this machine's interface (the assistant's
// data when the assistant is this machine's own, and the proxy to another node). Another node's assistant also
// wants its owner token — the page the owner clicked holds that token and sends it with the request; it reaches the
// program ONCE through a private file (0600, removed by the program as soon as it has read it) — never on a command
// line. The program keeps what it read in memory only; this server never stores it.
//
// "Running" is what the program reports: it calls back (check-in) with every poll it makes, and is considered gone
// when the calls stop for PET_SILENT_MS.
//
// "On the desktop" (for this machine's own assistants) is kept per assistant in the assistant's own directory:
// shown from the page → on; hidden → off. While it is on, the service brings the companion back whenever it is
// missing (after a reboot, a crash). An assistant on another node is not brought back by itself: its owner token
// is not kept here, so the owner shows it again from that node's page.
//
// "Shown" — which assistant the companion on the desktop is showing — is kept for the machine as what was last
// asked of it ({ node_id, agent }, no credential), and cleared when the owner hides the companion. The companion
// outlives the server, so after a server restart it is the companion's own check-in that says it is still there;
// then it is the one shown again, whoever asked for it before the restart.
//
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { WriteFileAtomic_ } from "./standby-blobs.mjs";

/** A companion that has not called back for this long is treated as not running. */
export const PET_SILENT_MS = 30_000;
/** How often the service looks for a companion that should be on the desktop and is not. */
export const PET_RESIDENT_MS = 15_000;
/** After a launch that did not succeed, this long passes before the next attempt (nothing spins on a broken install). */
export const PET_RETRY_MS = 5 * 60_000;
/** How long the companion's waiting request is held before it is answered with "nothing" (it asks again at once).
 *  It must stay clearly below the companion's own request timeout (8 s, shell_http in the companion program):
 *  held longer, every waiting request ended by the COMPANION's timeout instead of this answer — "later", a
 *  3 s pause, then a new wait — and the server kept each abandoned waiter until its own timer. */
export const PET_WAIT_MS = 5_000;
/** A launched companion that leaves before this is a second launch handing over to the one on the desktop. */
export const PET_LIVE_MS = 5_000;
/** A companion that was up and went away this many times inside PET_RETRY_MS is relaunch-waited for one PET_RETRY_MS. */
export const PET_CRASH_LAUNCHES = 2;
/** What the program is called in the suite's bin directory, beside the sessionDae CLI. */
const PET_EXE = process.platform === "win32" ? "sessionDae-pet.exe" : "sessionDae-pet";

/**
 * The companion program's path on this node: SESSIONDAE_PET_PATH, or `sessionDae-pet` beside the sessionDae CLI
 * (`cli_path` is what the server was configured with — config.cli_paths.sessionDae, where the installer put the CLI).
 */
export function PetShellPath({ env = process.env, cli_path = null, exists = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
} } = {}) {
  const candidates = [typeof env.SESSIONDAE_PET_PATH === "string" && env.SESSIONDAE_PET_PATH !== "" ? env.SESSIONDAE_PET_PATH : null, typeof cli_path === "string" && cli_path !== "" ? join(dirname(cli_path), PET_EXE) : null];
  for (const c of candidates) {
    if (c != null && exists(c)) return c;
  }
  return null;
}

/** What a page may name as the address the companion talks to: this server's own loopback names, nothing else. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The page named an address that is not this server's own (PetBaseUrl). */
export class PetBaseUrlError extends Error {}

/**
 * The address the companion talks to: this server's own. The hand-off file carries the node's instance token, so
 * that address is never left to the request — a loopback port is another program on this machine as far as the
 * token is concerned, and it must not be handed there. The page may say where it was opened (`origin`); that is
 * accepted only when it IS this server — a loopback name on the port this server listens on — and then only the
 * name is kept (a scheme other than http, a path, a query or user info in what was sent is dropped). No `origin`
 * (null or "") asks for the server's own address. Anything else throws PetBaseUrlError: the caller refuses the
 * request rather than guessing an address for the token.
 */
export function PetBaseUrl(origin, port) {
  const own = Number(port);
  if (!Number.isInteger(own) || own <= 0) throw new Error(`the server's own port is not known (${String(port)})`);
  if (origin == null || origin === "") return `http://127.0.0.1:${own}`;
  let u = null;
  try {
    u = new URL(typeof origin === "string" ? origin : String(origin));
  } catch {
    /* not an address: refused below */
  }
  const stated = u?.port === "" ? (u.protocol === "https:" ? 443 : 80) : Number(u?.port);
  if (u == null || (u.protocol !== "http:" && u.protocol !== "https:") || !LOOPBACK_HOSTS.has(u.hostname) || stated !== own) {
    throw new PetBaseUrlError("origin must be this server's own address (a loopback name on the server's port)");
  }
  return `http://${u.hostname}:${own}`;
}

/** Where the one-time hand-off file for `agent` lives (the agent's own directory is 0700). */
export function PetHandoffPath(dir) {
  return join(dir, "pet-handoff.json");
}

/** Writes the hand-off file: private to this user, and private to this user even over an older, wider mode. Its
 *  directory is made private too (0700), an existing one as well: it is the machine's own place for the companion
 *  when the assistant shown is not one of this machine's. */
export function WritePetHandoff(dir, config) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // An existing directory keeps the mode it was made with (mkdirSync's mode applies to a new one only).
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* platforms without chmod: a new directory was made with the mode */
  }
  const file = PetHandoffPath(dir);
  // the agent's own files' writer: private (0600) also over an older, wider mode, and never half-written
  WriteFileAtomic_(file, `${JSON.stringify({ ...config, nonce: randomBytes(8).toString("hex") })}\n`, 0o600);
  return file;
}

/** Where "the owner wants the companion on the desktop" is kept for one assistant. */
export function PetSettingPath(dir) {
  return join(dir, "pet-shell.json");
}

/** Where "what the companion was last asked to show" is kept for the machine ({ node_id, agent }), so that a
 *  companion that outlives a server restart is known after it as the one shown. */
export function PetShownPath(dir) {
  return join(dir, "pet-shown.json");
}

function read_shown_(file) {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"))?.shown;
    return typeof saved?.agent === "string" && saved.agent !== "" && typeof saved.node_id === "string" ? { node_id: saved.node_id, agent: saved.agent } : null;
  } catch {
    return null; // never shown, or unreadable: nothing is shown
  }
}

function read_wanted_(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))?.on === true;
  } catch {
    return false; // never asked, or unreadable: not on the desktop
  }
}

/** Written aside and renamed (the agent's own files' writer): a half-written file never replaces a good one, and
 *  two writes at once do not share one temp file. */
function write_json_(file, obj) {
  WriteFileAtomic_(file, `${JSON.stringify(obj)}\n`, 0o600);
}

function write_wanted_(file, on) {
  write_json_(file, { on });
}

/** The node's companion service, made once per server and kept on ctx. */
export function AttachPetShell(ctx) {
  if (ctx?.pet_shell != null) return ctx.pet_shell;
  const pet = CreatePetShellService({
    exe: PetShellPath({ cli_path: ctx?.config?.cli_paths?.sessionDae ?? ctx?.cli_paths?.sessionDae ?? ctx?.config?.cli_path ?? null }),
    // a private place for the hand-off file when the companion is shown for an assistant that is not on this machine
    handoff_dir: typeof ctx?.config?.data_dir === "string" && ctx.config.data_dir !== "" ? join(ctx.config.data_dir, "pet-shell") : undefined,
  });
  if (ctx != null) ctx.pet_shell = pet;
  return pet;
}

/**
 * What a companion launched on this node is handed: the address it talks to (the page's own, when it is a loopback
 * address, else the server's) and the node's instance token.
 */
export function PetLaunchConfig(ctx, origin = null) {
  const address = ctx?.http_server?.address?.();
  const port = typeof address === "object" && address != null ? address.port : Number(ctx?.config?.port);
  return { base_url: PetBaseUrl(origin, port), local_token: typeof ctx?.local_token === "string" ? ctx.local_token : "" };
}

/**
 * Keeps the companions the owner asked for on the desktop, from the moment the standby service starts. False when
 * there is nothing to keep: no standby, or no desktop program on this node.
 */
export function StartPetResident(ctx, deps = {}) {
  const pet = ctx?.pet_shell;
  const sb = ctx?.standby;
  if (pet == null || sb?.agents == null || typeof pet.StartResident !== "function") return false;
  pet.StartResident({
    agents: () => [...sb.agents.values()].map((rt) => ({ name: rt.name, dir: rt.paths.dir })),
    configFor: () => PetLaunchConfig(ctx),
    log: deps.log ?? console,
  });
  return true;
}

/** Stops keeping them (the server is going away); the companions themselves stay on the desktop. Each on its
 *  own: a stop that throws must not leave the companions' waiting requests unanswered (they would sit out their
 *  whole wait, and the HTTP server's close with them). */
export function StopPetResident(ctx) {
  try {
    ctx?.pet_shell?.StopResident?.();
  } catch {
    /* nothing was running */
  }
  try {
    ctx?.pet_shell?.releaseWaiters?.();
  } catch {
    /* nothing was waiting */
  }
}


/**
 * The companion service of one machine.
 *   PetShellPath()      — null on a machine without the desktop program
 *   running()           — the program called back within PET_SILENT_MS
 *   shown()             — the assistant the companion on the desktop is showing
 *   launch(config)      — starts the program for an assistant (or hands a new hand-off to the one already running:
 *                         the program is single-instance); returns { ok, reason }
 *   StartResident(...)  — until StopResident(): brings back this machine's wanted companion when it is missing
 */
export function CreatePetShellService({
  exe = PetShellPath(),
  now = Date.now,
  spawn_ = spawn,
  write_handoff = WritePetHandoff,
  remove = unlinkSync,
  set_timer = setTimeout,
  clear_timer = clearTimeout,
  handoff_dir = null,
  log = console,
} = {}) {
  let seen = null; // when the program last called back (ms)
  let retry_after = null; // when a failed launch may be tried again (ms)
  let early_exits = 0; // launches in a row that left within PET_LIVE_MS while no companion answered — or that never called back at all
  let last_launch_at = null; // when a launch last SUCCEEDED without a check-in since (the silent-hung window's anchor)
  const crashes = []; // when each launch that WAS the companion went away (ms), inside the last PET_RETRY_MS
  let hide_requested = false; // the companion is to close at its next check-in (asked from the page or its own menu)
  const waiters = new Set(); // the companion's waiting requests: each is answered the moment there is something to tell
  let shown = null; // { node_id, agent }: the assistant the companion on the desktop is showing
  // The hand-off files this process wrote and their reader has not been confirmed past (path → written-at ms —
  // review 810, round 3 #3, security): a hand-off carries the node's instance token, and for another node's
  // assistant that node's standby owner token too, so it must not sit on the disk for the companion's whole
  // life. It is taken away at the check-in that comes PET_LIVE_MS after it was written — the grace the
  // hand-over path already gives its reader before the file may be taken away at all (a launch while a
  // companion answers hands the file to it; that companion reads it at its own pace). A new show writes a
  // fresh file, as ever.
  const handoff_pending_ = new Map();
  let resident = null; // { timer, stop } while StartResident runs

  const running = () => seen != null && now() - seen < PET_SILENT_MS;

  /** A companion that was up (it lived past PET_LIVE_MS) has gone. PET_CRASH_LAUNCHES times inside PET_RETRY_MS is
   *  not "the owner closed it" but a program that keeps dying after its start (review 810 #11): the relaunch that
   *  brought it back on every check flashed a window on the desktop for good, each time writing a hand-off file
   *  with the node's token — so from there it waits PET_RETRY_MS between tries, like a start that fails, and says
   *  so. checkIn() does not clear this: a companion that answered once says nothing about the next minute. */
  const crashed_ = (at) => {
    crashes.push(at);
    while (crashes.length > 0 && at - crashes[0] > PET_RETRY_MS) crashes.shift();
    if (crashes.length < PET_CRASH_LAUNCHES) return;
    crashes.length = 0;
    retry_after = at + PET_RETRY_MS;
    try {
      log.warn?.(`[standby] the desktop companion went away ${PET_CRASH_LAUNCHES} times within ${Math.round(PET_RETRY_MS / 1000)}s; next try in ${Math.round(PET_RETRY_MS / 1000)}s`);
    } catch { /* a logger that throws does not end this watch */ }
  };

  /** What the companion was last asked to show is kept for the machine (its own private place; nothing is kept
   *  without one), so that a companion that outlives a server restart is known after it as the one shown. */
  const keep_shown_ = (what) => {
    if (typeof handoff_dir !== "string" || handoff_dir === "") return;
    try {
      write_json_(PetShownPath(handoff_dir), { shown: what });
    } catch { /* not kept: after a restart the companion is not known as shown until it is shown again */ }
  };

  const launch = ({ node_id = "", agent, dir = null, config }) => {
    if (exe == null) return { ok: false, reason: "pet_shell_unavailable" };
    // A pending hide is NOT cleared here (review 810 round 2): every failure path below (invalid_request,
    // handoff_failed, spawn_failed, the child's "error") returns with nothing having replaced the companion
    // on the desktop — the old one's next check-in must still read its pending hide. The clear moves to the
    // spawn's success, where the desktop's companion really IS the new one; what the desktop was left asking
    // for is taken here, so a start that fails ASYNC ("error": nothing was started) can put it back.
    const hide_was_pending = hide_requested;
    if (typeof agent !== "string" || agent === "") return { ok: false, reason: "invalid_request" };
    const where = typeof dir === "string" && dir !== "" ? dir : handoff_dir;
    if (typeof where !== "string" || where === "") return { ok: false, reason: "invalid_request" };
    // what the desktop shows now, as far as this server knows — put back if nothing comes up for this launch
    const before = shown;
    const is_this_launch = () => shown?.node_id === node_id && shown?.agent === agent;
    let file;
    try {
      file = write_handoff(where, { prefix: "", ...config, node_id, agent });
      handoff_pending_.set(file, now()); // taken away at the first check-in past PET_LIVE_MS (see the map's note)
    } catch (e) {
      // what the failed write may have left behind holds credentials, and nothing is left to read it
      try {
        remove(PetHandoffPath(where));
      } catch { /* nothing was written */ }
      return { ok: false, reason: "handoff_failed", detail: String(e?.message ?? e) };
    }
    try {
      const started = now();
      const child = spawn_(exe, [file], { stdio: "ignore", detached: true, windowsHide: true });
      // The resident pass's silent-hung window is anchored here (review 810, round 2): a launch that neither
      // calls back nor exits gets this long before the pass counts it silent and launches again.
      last_launch_at = started;
      // The companion outlives the server: a restart must not take it down, and its exit must not be the server's.
      child.on("error", () => {
        // nothing was started: nobody reads the file, so it must not stay with the token in it
        last_launch_at = null; // the silent-hung window's anchor: nothing is silently alive
        try {
          remove(file);
        } catch { /* already gone */ }
        handoff_pending_.delete(file);
        // ...and the desktop still shows what it showed before: this launch changed nothing — and a hide
        // the old companion has not read yet is not this failed start's to spend (review 810 round 2)
        if (hide_was_pending) hide_requested = true;
        if (is_this_launch()) {
          shown = before ?? null;
          keep_shown_(shown);
        }
      });
      // One that was there and has gone (a crash, closed from the task manager) is not "running" until the
      // silence timeout: it is forgotten as soon as its exit is seen, so the next check brings it back. A process
      // that leaves within moments is not that — it is a second launch handing its file to the companion already
      // on the desktop, which then says so itself with its next poll.
      child.on("exit", () => {
        last_launch_at = null; // it ended: not silent-hung — the exit curves below own the throttle
        if (now() - started >= PET_LIVE_MS) {
          // it was the companion on the desktop, and it is gone: nothing is shown any more
          if (is_this_launch()) {
            shown = null;
            keep_shown_(null);
          }
          seen = null;
          crashed_(now());
          return;
        }
        // It left within moments. With a companion answering, that was a hand-over to it (the single-instance
        // program: a second launch hands its file to the one already on the desktop): that companion is still to
        // read the file, so it stays. Without one answering there is no companion to hand it to — nobody is left
        // to read it, and it holds credentials: it is taken away (after the grace below). Nothing came up — twice
        // in a row — the
        // program does not stay up (a broken install): launching it again every check would spin.
        if (running()) {
          early_exits = 0;
          return;
        }
        // Not at once, though: right after a server restart the companion on the desktop has not called back yet
        // (up to one of its polls), and this launch may have been its hand-over — the file is taken away only if
        // none has answered by PET_SILENT_MS, the same silence after which a companion is gone for good.
        set_timer(() => {
          if (running()) return;
          try {
            remove(file);
          } catch { /* the companion took it */ }
          handoff_pending_.delete(file);
          // Nothing came up, and nothing answered: there is no companion on the desktop showing this assistant —
          // the pages must not be told there is one (still the launch's assistant if nobody asked another since).
          if (is_this_launch()) {
            shown = null;
            keep_shown_(null);
          }
        }, PET_SILENT_MS).unref?.();
        early_exits += 1;
        if (early_exits >= 2) {
          retry_after = now() + PET_RETRY_MS;
          early_exits = 0;
        }
      });
      child.unref?.();
      // shown again (perhaps for another assistant): anything asked of the companion that was there before does
      // not apply — and only NOW is that true: the spawn took, this launch really replaced the desktop's
      // companion, so the pending hide the old one has not read yet is spent (review 810 round 2).
      hide_requested = false;
      shown = { node_id, agent };
      keep_shown_(shown);
      return { ok: true, pid: child.pid ?? null };
    } catch (e) {
      try {
        remove(file);
      } catch { /* ignore */ }
        handoff_pending_.delete(file);
      return { ok: false, reason: "spawn_failed", detail: String(e?.message ?? e) };
    }
  };
  return {
    exe,
    available: exe != null,
    running,
    /** What the companion is told at a check-in: whether it is to close. A companion this server never launched —
     *  one that outlived a server restart — is the one the server before it asked to show. */
    checkIn() {
      seen = now();
      early_exits = 0;
      last_launch_at = null; // it called back: not silent-hung any more
      if (shown == null && typeof handoff_dir === "string" && handoff_dir !== "") shown = read_shown_(PetShownPath(handoff_dir));
      // The hand-off files' residence ends here (see handoff_pending_'s note): the check-in says the companion
      // is up and has read what it was handed — the file keeps the instance token (and a remote node's owner
      // token) no longer. PET_LIVE_MS of grace first: a hand-over the desktop's companion has not read yet
      // keeps its file until a later check-in, exactly as before.
      const t = now();
      for (const [file, at] of handoff_pending_) {
        if (t - at < PET_LIVE_MS) continue;
        handoff_pending_.delete(file);
        try {
          remove(file);
        } catch { /* its reader took it away first — even better */ }
      }
      return { hide: hide_requested };
    },
    /** The companion is gone as far as the pages are told, and nothing is shown any more — now, and over a
     *  restart: hidden is hidden. (The companion is told to close by requestHide(), which stays in force.) */
    forget() {
      seen = null;
      early_exits = 0;
      last_launch_at = null;
      shown = null;
      keep_shown_(null);
    },
    /** The owner hid the companion (from the page or its own menu): it is told so at its next check-in. Stays
     *  until the companion is shown again. */
    requestHide() {
      hide_requested = true;
      // told at once to a companion that is waiting — not only at its next check-in (up to 10 s later)
      for (const tell of waiters) tell({ hide: true });
      waiters.clear();
    },
    /** What the companion is to do now. Resolves at once when there is something; otherwise when there is, or
     *  after `timeout_ms` with nothing (the companion then asks again). */
    waitForCommand(timeout_ms = PET_WAIT_MS) {
      if (hide_requested) return Promise.resolve({ hide: true });
      return new Promise((resolve) => {
        const tell = (command) => {
          clear_timer(timer);
          waiters.delete(tell);
          resolve(command);
        };
        const timer = set_timer(() => tell({}), timeout_ms);
        waiters.add(tell);
      });
    },
    /** The server is going away: nothing is left waiting on it. */
    releaseWaiters() {
      for (const tell of waiters) tell({});
      waiters.clear();
    },
    hideRequested() {
      return hide_requested;
    },
    /** The assistant the companion on the desktop is showing ({ node_id, agent }; node_id "" = this machine). */
    shown() {
      return shown;
    },
    isWanted(dir) {
      return read_wanted_(PetSettingPath(dir));
    },
    remember(dir, on) {
      write_wanted_(PetSettingPath(dir), on === true);
    },
    launch,
    /**
     * Keeps THIS machine's assistants' companions on the desktop. `agents()` lists them ({ name, dir });
     * `configFor(name)` is what their companion is handed at launch. One pass after one interval, then one every
     * PET_RESIDENT_MS. It never displaces a companion that is showing another node's assistant: that one stays
     * until the owner hides it, and the wanted one is brought back at the next check after that.
     */
    StartResident({ agents, configFor, interval_ms = PET_RESIDENT_MS, log = console }) {
      if (resident != null) return resident;
      const pass = () => {
        if (running()) return;
        for (const a of agents()) {
          if (!read_wanted_(PetSettingPath(a.dir))) continue;
          if (retry_after != null && now() < retry_after) continue;
          // A launch still inside its callback window (PET_SILENT_MS since it succeeded): the program may be up
          // and simply not have called back yet — starting ANOTHER here put a second companion on the desktop on
          // every check (a launched-but-hung install — a broken start, a startup deadlock — used to be re-launched
          // roughly once per check, orphans accumulating on the desktop for as long as the node ran; review 810,
          // round 2 — the program's single-instance takeover cannot be relied on when the old one is hung).
          if (last_launch_at != null && now() - last_launch_at < PET_SILENT_MS) return;
          // Past the window with no check-in: the launch that was made is silent-hung. Counted like a launch that
          // left at once, so the SAME early-exit curve throttles it — a second one waits PET_RETRY_MS like a
          // program that does not stay up (the count is taken here, and the anchor spent, so a later pass does
          // not count the same silent window twice; checkIn resets the curve the moment one answers).
          if (last_launch_at != null) {
            last_launch_at = null;
            early_exits += 1;
            if (early_exits >= 2) {
              retry_after = now() + PET_RETRY_MS;
              early_exits = 0;
              try {
                log.warn?.(`[standby] the desktop companion started but never answered twice in a row; next try in ${Math.round(PET_RETRY_MS / 1000)}s`);
              } catch { /* a logger that throws does not end this watch */ }
              return;
            }
          }
          const out = launch({ node_id: "", agent: a.name, dir: a.dir, config: configFor(a.name) });
          if (out.ok) {
            retry_after = null;
            return;
          }
          if (out.reason !== "pet_shell_unavailable") log.warn?.(`[standby] the desktop companion for ${a.name} could not start (${out.reason}); next try in ${Math.round(PET_RETRY_MS / 1000)}s`);
          retry_after = now() + PET_RETRY_MS;
          return;
        }
      };
      const state = { timer: null, stop: false };
      const tick = () => {
        if (state.stop) return;
        try {
          pass();
        } catch (e) {
          log.warn?.(`[standby] desktop companion check failed: ${e?.message ?? e}`);
        }
        state.timer = set_timer(tick, interval_ms);
      };
      // The first pass waits a moment: a companion left from before a server restart says it is here with its next poll.
      state.timer = set_timer(tick, interval_ms);
      resident = state;
      return state;
    },
    StopResident() {
      if (resident == null) return;
      resident.stop = true;
      if (resident.timer != null) clear_timer(resident.timer);
      resident = null;
    },
  };
}
