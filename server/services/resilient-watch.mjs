// sessionDae/server/services/resilient-watch.mjs
//
// 容错文件监听包装：对 chokidar 监听失败/目录变化做重启与退避。

import { EventEmitter } from "node:events";
import chokidar from "chokidar";

// Keep subscriptions and later additions when the OS runs out of watch handles.
export function WatchWithFallback(paths, options, watch = chokidar.watch) {
  const events = new EventEmitter();
  const roots = new Set(Array.isArray(paths) ? paths : [paths]);
  let active;
  let closed = false;
  const closing = [];

  function start(poll) {
    const w = watch([...roots], poll ? { ...options, usePolling: true, interval: 80 } : options);
    active = w;
    w.on("all", (event, ...args) => {
      if (!closed && active === w) events.emit(event, ...args);
    });
    w.on("error", (err) => {
      if (closed || active !== w) return;
      if (poll || !["EMFILE", "ENFILE", "ENOSPC"].includes(err.code)) {
        events.emit("error", err);
        return;
      }
      console.warn(`[watch] ${err.code}, switching to polling`);
      active = null;
      closing.push(w.close().catch(() => {}));
      try { start(true); } catch (error) { events.emit("error", error); }
    });
  }
  events.add = path => {
    if (closed) return;
    roots.add(path);
    active?.add(path);
  };
  events.close = async () => {
    if (!closed && active) {
      closed = true;
      closing.push(active.close());
    }
    await Promise.all(closing);
  };
  start(false);
  return events;
}
