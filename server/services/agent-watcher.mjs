// web/server/services/agent-watcher.mjs
//
// External-write reconcile for the user-level agent registry. External tools
// (and manual edits / registry installs) rewrite
// ~/.claude/agents/*.md from OUTSIDE this process; without this watcher the
// web UI kept serving ctx.agent_cache from boot until a manual refresh or
// server restart — users read that as "the files weren't pulled".
//
// Mirrors the ui-prefs-store external-write pattern: chokidar watch →
// debounced refresh → broadcast a S→C message so open browsers re-fetch.
// The lazy mtime signature in agent-registry.mjs stays as the correctness
// backstop (watcher events are best-effort).
//
// Chokidar 5 does NOT emit events for a path that did not exist when the
// watcher started (verified empirically), so a missing agents directory gets
// a small creation watcher on its nearest existing ancestor; once the dir
// appears it is attached to the main watcher.

import { WatchWithFallback } from "./resilient-watch.mjs";
import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { MakeAgentsChangedMessage } from "../protocol.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { RefreshUserAgents, UserAgentDirs } from "./agent-registry.mjs";

export const AGENT_WATCHER_DEBOUNCE_MS = 200;

function NearestExistingAncestor_(target) {
  let cur = target;
  while (cur !== dirname(cur)) {
    if (existsSync(cur)) return cur;
    cur = dirname(cur);
  }
  return cur;
}

function DepthTo_(ancestor, target) {
  const rel = relative(ancestor, target);
  if (!rel) return 0;
  return rel.split(sep).filter(Boolean).length - 1;
}

export class AgentWatcher {
  constructor(ctx) {
    this.ctx_ = ctx;
    this.watcher_ = null;
    this.timer_ = null;
    this.dirs_ = [];
    this.creation_watchers_ = new Map(); // dir → FSWatcher (missing-dir detector)
    this.stopped_ = true;
  }

  StartWatcher() {
    if (this.watcher_) return;
    this.stopped_ = false;
    this.dirs_ = UserAgentDirs(this.ctx_).map((d) => resolve(d));
    const existing = this.dirs_.filter((dir) => existsSync(dir));
    this.watcher_ = WatchWithFallback(existing, {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
    });
    const handler = (path) => this.OnWatchEvent_(path);
    this.watcher_.on("add", handler);
    this.watcher_.on("change", handler);
    this.watcher_.on("unlink", handler);
    // A watched agents dir deleted then recreated (rm -rf + pull, atomic dir
    // swap) stops the direct watch — re-arm the creation detector so live
    // broadcasts resume. The signature backstop keeps GETs correct regardless.
    this.watcher_.on("unlinkDir", (p) => this.OnUnlinkDir_(p));
    this.watcher_.on("error", (err) => {
      console.warn(`[agent-watcher] watcher error: ${err.message}`);
    });
    for (const dir of this.dirs_) {
      if (!existsSync(dir)) this.WatchForCreation_(dir);
    }
  }

  async StopWatcher() {
    this.stopped_ = true;
    if (this.timer_) {
      clearTimeout(this.timer_);
      this.timer_ = null;
    }
    const w = this.watcher_;
    this.watcher_ = null;
    const tributaries = [...this.creation_watchers_.values()];
    this.creation_watchers_.clear();
    for (const tw of tributaries) {
      try {
        await tw.close();
      } catch {
        /* ignore */
      }
    }
    if (!w) return;
    try {
      await w.close();
    } catch {
      /* ignore */
    }
  }

  OnUnlinkDir_(dir_path) {
    const dir = resolve(dir_path);
    if (!this.dirs_.includes(dir)) return;
    this.WatchForCreation_(dir);
  }

  WatchForCreation_(dir) {
    if (this.creation_watchers_.has(dir)) return;
    const ancestor = NearestExistingAncestor_(dirname(dir));
    const tw = WatchWithFallback(ancestor, {
      persistent: true,
      ignoreInitial: true,
      depth: Math.max(0, DepthTo_(ancestor, dir)),
    });
    tw.on("addDir", (p) => {
      if (resolve(p) !== dir) return;
      this.creation_watchers_.delete(dir);
      try {
        // Not awaited: Promise rejection here would escape the listener's
        // try/catch; chokidar's add resolves in practice.
        this.watcher_.add(dir);
      } catch {
        /* ignore */
      }
      this.ScheduleRefresh_();
      tw.close().catch(() => {});
    });
    tw.on("error", (err) => {
      console.warn(`[agent-watcher] creation watcher error: ${err.message}`);
    });
    this.creation_watchers_.set(dir, tw);
  }

  IsAgentPath_(file_path) {
    if (!file_path.endsWith(".md")) return false;
    const abs = resolve(file_path);
    return this.dirs_.some((dir) => abs.startsWith(dir + sep));
  }

  OnWatchEvent_(file_path) {
    if (!this.IsAgentPath_(file_path)) return;
    this.ScheduleRefresh_();
  }

  ScheduleRefresh_() {
    if (this.stopped_) return;
    if (this.timer_) return; // 200ms debounce: burst writes collapse into one refresh
    this.timer_ = setTimeout(() => {
      this.timer_ = null;
      if (this.stopped_) return;
      this.RefreshAndBroadcast_();
    }, AGENT_WATCHER_DEBOUNCE_MS);
  }

  RefreshAndBroadcast_() {
    try {
      const count = RefreshUserAgents(this.ctx_);
      if (this.ctx_.wss) {
        Broadcast(this.ctx_, MakeAgentsChangedMessage(count));
      }
    } catch (err) {
      // Emitter-side must never take down the main path.
      console.warn(`[agent-watcher] refresh failed: ${err.message}`);
    }
  }
}