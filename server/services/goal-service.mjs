// One writer per node. The session row only carries a display projection.
// Never infer user decisions from transcript, CLI, dispatch or cron traffic.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { ledger, describe, projection, isOpen, runnable, due, parseUser } from "./goal-engine.mjs";
import { SubmitToSession_ } from "./pty-submit.mjs";
import { Broadcast } from "../utils/broadcast.mjs";
import { MakeStatusMessage } from "../protocol.mjs";
import { GoalAction } from "./goal-actions.mjs";

function view(g) {
  if (!g || g.status === "closed") return null;
  return {
    id: g.id,
    rev: g.rev,
    epoch: g.epoch,
    version: g.version,
    status: g.status,
    objective: g.objective.slice(0, 300),
    next: g.next,
    wake: g.status === "waiting" ? g.wake : null,
    grants: g.grants.map(({ action, quote, source }) => ({ action, quote, source })),
    checks: g.criteria.map((x) => ({ label: x.label.slice(0, 120), passed: !!x.evidence, version: x.version })),
    pending: g.pending?.action ?? null,
  };
}

export function CreateGoalService(ctx, root, opts = {}) {
  const store = ctx.session_store;
  const now = opts.now ?? Date.now;
  const submit = opts.submit ?? SubmitToSession_;
  const records = new Map();
  const ready = new Set();
  const inflight = new Set();
  const errors = new Map();
  const eligible = (s) =>
    s &&
    !s.parent_session_id &&
    !s.read_only &&
    !s.imported_from &&
    (!s.cli_backend_id || s.cli_backend_id === "sessionDae");
  function db(sid) {
    if (!eligible(store.Get(sid))) throw new Error("仅原始主会话可管理目标");
    if (!records.has(sid)) records.set(sid, ledger(root, sid, now));
    return records.get(sid);
  }
  function publish(sid, g) {
    const session = store.Get(sid);
    if (!session) return;
    const goal = view(g);
    store.Update(sid, { goal, goal_seq: g?.seq ?? 0 });
    try {
      Broadcast(ctx, MakeStatusMessage(sid, session.status, { goal, goal_seq: g?.seq ?? 0 }));
    } catch {
      /* snapshot repairs */
    }
  }
  function append(sid, e) {
    const g = db(sid).append(e);
    publish(sid, g);
    return g;
  }
  // Called only from the interactive whole-line ingress, before expansion.
  function input(sid, text, id) {
    const scoped = /^\/goal @([\da-f-]+) (\d+) (pause|resume|close|revoke [\w.:-]+)(?: source=([^\s]+))?$/.exec(
      text,
    );
    if (scoped) {
      const current = store.Get(sid)?.goal;
      const unchangedGrant =
        scoped[3].startsWith("revoke ") &&
        current?.grants.some((a) => a.source === scoped[4] && a.action === scoped[3].slice(7));
      if (
        current?.id !== scoped[1] ||
        (current.rev !== Number(scoped[2]) && scoped[3] !== "pause" && !unchangedGrant)
      ) {
        errors.set(sid, "目标已更新，操作未执行，请重新核对");
        try {
          publish(sid, db(sid).read());
        } catch {
          /* fail closed */
        }
        return;
      }
      text = "/goal " + scoped[3];
    } else if (/^\/goal\s+@/.test(text)) return;
    if (/^\/(clear|reset|new|resume|continue|fork)(?:\s|$)/.test(text)) {
      pause(sid, "会话切换，已暂停原目标");
      return;
    }
    const verified = /^\/goal settle ([a-f0-9]{64}) (ok|failed)$/.exec(text);
    if (verified) {
      try {
        const g = db(sid).read();
        if (!g?.pending || g.pending.key !== verified[1]) throw new Error("未决编号已变化");
        append(sid, {
          type: "settle",
          goal: g.id,
          data: { key: verified[1], result: verified[2], confirmedBy: id },
        });
        errors.delete(sid);
      } catch (e) {
        errors.set(sid, e.message);
      }
      return;
    }
    const resolve = /^\/goal resolve ([\da-f-]{36})$/.exec(text);
    if (resolve) {
      const current = store.Get(sid)?.goal;
      const child = children(sid).find((c) => c.dispatch_meta?.command?.id === resolve[1]);
      const cmd = child?.dispatch_meta?.command;
      if (
        cmd &&
        cmd.goal === current?.id &&
        ["unknown", "failed"].includes(cmd.state) &&
        !child.pending_dialog &&
        ["stopped", "idle", "suspended"].includes(child.status)
      ) {
        store.Update(child.id, {
          dispatch_meta: {
            ...child.dispatch_meta,
            command: { ...cmd, state: "resolved", updated: now(), by: id },
          },
        });
        errors.delete(sid);
      } else errors.set(sid, "请核对指令编号和子任务执行状态");
      return;
    }
    const command = parseUser(text);
    if (!command || !eligible(store.Get(sid))) return;
    try {
      const g = db(sid).user(text, id || randomUUID());
      if (g) publish(sid, g);
      errors.delete(sid);
    } catch (e) {
      errors.set(sid, e.message);
    }
  }
  function pause(sid, reason) {
    ready.delete(sid);
    if (!records.has(sid)) return;
    try {
      const g = db(sid).read();
      if (runnable(g)) append(sid, { type: "pause", goal: g.id, data: { reason } });
    } catch {
      /* readiness is cleared even when storage failed */
    }
  }

  async function api(sid, payload) {
    let g = db(sid).read();
    const reply = (result) => ({
      prompt: projection(g),
      description: (errors.get(sid) ? errors.get(sid) + "\n" : "") + describe(g),
      result,
    });
    if (payload.op === "detach") {
      pause(sid, "会话已切换，请回原会话核对");
      return {};
    }
    if (payload.op === "show" || payload.op === "read") {
      if (runnable(g)) ready.add(sid);
      return reply();
    }
    if (payload.op === "turn") {
      if (runnable(g) && g.id === payload.goal && !g.pending) {
        g = append(sid, {
          goal: g.id,
          type: payload.failed ? "pause" : "turn",
          data: { work: payload.work === true, reason: "回合中断，核对后 /goal resume" },
        });
      }
      return reply();
    }
    if (payload.op !== "report" || !payload.report) throw new Error("未知请求");
    const r = payload.report;
    if (r.op === "inspect") return reply();
    if (!isOpen(g) || r.goal !== g.id || r.rev !== g.rev) throw new Error("任务已变化，请 inspect");
    if (["check", "execute", "reconcile"].includes(r.op)) {
      const result = await GoalAction(
        r,
        () => db(sid).read(),
        (e) => append(sid, e),
        opts.executor,
      );
      g = db(sid).read();
      return reply(result);
    }
    if (
      r.op === "complete" &&
      children(sid).some((c) => {
        const cmd = c.dispatch_meta?.command;
        return (
          (cmd?.goal === g.id || (!cmd && c.dispatch_meta?.goal_id === g.id)) &&
          (c.pending_dialog ||
            c.status === "running" ||
            ["queued", "consumed", "running", "unknown", "failed"].includes(cmd?.state))
        );
      })
    )
      throw new Error("子任务尚未对账");
    g = append(sid, { type: "report", goal: g.id, rev: g.rev, data: r });
    return reply();
  }
  function children(sid) {
    return store.List().filter((c) => c.parent_session_id === sid);
  }

  // Use the existing idempotent submit transport for bounded same-ID retry.
  // A timestamp or unrelated running edge is never a receipt for a steer.
  function steer(parent, child, text) {
    if (!records.has(parent)) return null;
    const g = db(parent).read();
    if (!isOpen(g)) return null;
    if (!runnable(g) || g.pending) return { ok: false, reason: "goal_paused" };
    const row = store.Get(child);
    if (row?.parent_session_id !== parent) return { ok: false, reason: "not_your_child" };
    const meta = row.dispatch_meta || {};
    const last = meta.command;
    if (last && last.goal !== g.id && row.status !== "idle") return { ok: false, reason: "child_busy" };
    if (last?.goal === g.id && ["queued", "unknown", "consumed", "running", "failed"].includes(last.state))
      return { ok: false, reason: "previous_command_unsettled", command_id: last.id };
    const command = {
      id: randomUUID(),
      goal: g.id,
      attempt: (last?.attempt || 0) + 1,
      state: "queued",
      at: now(),
    };
    store.Update(child, { dispatch_meta: { ...meta, command } });
    Promise.resolve(submit(ctx, child, text, command.id)).then(
      (res) => {
        if (!res?.ok) receipt(child, command.id, "failed");
      },
      () => receipt(child, command.id, "failed"),
    );
    return { ok: true, command_id: command.id };
  }
  function receipt(child, id, state) {
    const row = store.Get(child);
    if (state === "consumed" && row?.goal && records.has(child)) {
      const g = db(child).read();
      if (runnable(g) && g.delivery?.id === id && !g.pending)
        append(child, { type: "consumed", goal: g.id, data: { id } });
      return;
    }
    const cmd = row?.dispatch_meta?.command;
    if (!cmd || cmd.id !== id || !row.parent_session_id) return;
    const allowed = {
      queued: ["consumed", "failed", "unknown"],
      unknown: ["consumed"],
      consumed: ["running", "result", "unknown"],
      running: ["result", "unknown"],
    };
    if (!allowed[cmd.state]?.includes(state)) return;
    store.Update(child, { dispatch_meta: { ...row.dispatch_meta, command: { ...cmd, state, updated: now() } } });
  }
  function childExit(child) {
    const cmd = store.Get(child)?.dispatch_meta?.command;
    if (cmd) receipt(child, cmd.id, "unknown");
  }
  function childIdle(child) {
    const cmd = store.Get(child)?.dispatch_meta?.command;
    if (cmd) receipt(child, cmd.id, "result");
  }
  async function tick(sid) {
    if (!ready.has(sid) || inflight.has(sid)) return;
    const s = store.Get(sid);
    if (!eligible(s)) {
      ready.delete(sid);
      records.delete(sid);
      return;
    }
    if (!ctx.pty_manager.IsAlive(sid)) {
      pause(sid, "进程退出，请核对后恢复");
      return;
    }
    const g = db(sid).read();
    if (!runnable(g)) {
      ready.delete(sid);
      return;
    }
    if (g.pending) return;
    for (const child of children(sid)) {
      const command = child.dispatch_meta?.command;
      if (command?.goal !== g.id || child.pending_dialog) continue;
      if (command.state === "queued" && now() - command.at >= 90000 && child.status === "idle")
        receipt(child.id, command.id, "unknown");
      if (
        command.state === "failed" ||
        (["unknown", "queued"].includes(command.state) && now() - command.at >= 180000)
      ) {
        append(sid, {
          goal: g.id,
          type: "diagnose",
          data: {
            reason: "子任务 " + child.name + " 未确认。核对后 /goal resolve " + command.id + " 再 /goal resume",
          },
        });
        return;
      }
    }
    if (g.delivery) {
      if (now() - g.delivery.at >= 180000 && !s.pending_dialog)
        append(sid, { goal: g.id, type: "diagnose", data: { reason: "续跑指令未确认，核对后 /goal resume" } });
      return;
    }
    if (
      !due(g, now()) ||
      s.status !== "idle" ||
      s.pending_dialog ||
      s.agents ||
      s.bg ||
      ctx.run_registry?.HasPending?.(sid) ||
      ctx.wake_submits?.HasPending_?.(sid)
    )
      return;
    inflight.add(sid);
    try {
      const id = randomUUID();
      const wake = append(sid, { goal: g.id, type: "wake", rev: g.rev, data: { id } });
      const result = await submit(
        ctx,
        sid,
        "继续当前目标。先核对任务版本、子任务交付和未决操作，再推进下一项验收。",
        id,
      );
      if (!result?.ok && db(sid).read()?.rev === wake.rev) pause(sid, "目标唤醒未送达，请核对后恢复");
    } finally {
      inflight.delete(sid);
    }
  }

  function start() {
    for (const s of store.List()) {
      // A crash skips OnChildDead. The previous process can no longer
      // acknowledge these commands, and resending a write is unsafe.
      if (s.parent_session_id && s.dispatch_meta?.command) childExit(s.id);
      if (!eligible(s)) continue;
      const record = ledger(root, s.id, now);
      if (!existsSync(record.path)) continue;
      records.set(s.id, record);
      try {
        const g = record.read();
        if (runnable(g)) pause(s.id, "节点重启，核对外部状态后 /goal resume");
        else publish(s.id, g);
      } catch {
        errors.set(s.id, "目标记录损坏，已停止续跑");
      }
    }
    const timer = setInterval(() => {
      for (const sid of ready) tick(sid).catch(() => pause(sid, "调度失败，已停止续跑"));
    }, 3000);
    timer.unref();
    return () => clearInterval(timer);
  }
  return { start, tick, api, input, pause, steer, receipt, childIdle, childExit, eligible };
}
