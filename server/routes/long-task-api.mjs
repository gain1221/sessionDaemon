// web/server/routes/long-task-api.mjs
//
// The long-task API (spec §4.13), behind the global login gate like every /api route:
//   POST   /api/long-tasks                 create a task → 201 { task_id }
//   GET    /api/long-tasks                 the tasks, briefly
//   GET    /api/long-tasks/:id             where a task is: stage, step, last gate, escalation, budget use, stale
//   GET    /api/long-tasks/:id/report      the handoff report (text/markdown), once the task finished
//   POST   /api/long-tasks/:id/rulings     a ruling — accepted only while the task waits for one (409 otherwise)
//   POST   /api/long-tasks/:id/cancel      cancel a task in any state but an end
//   POST   /api/long-tasks/:id/deliver     supplement the delivery of a task that ended (form two, §4.15)
//   DELETE /api/long-tasks/:id             delete an ended task's workspace, its branch kept as task.bundle
// This module imports nothing of the long-task feature: it serves ctx.long_tasks, which exists only on an instance that
// enabled long tasks (long-task-loader.mjs). Elsewhere every route answers 503.

import { randomUUID } from "node:crypto";
import { ReadJsonBodyDestroy } from "../utils/json-body.mjs";

const MAX_BODY = 256 * 1024;
const TASK_ID_RE = /^lt-\d{8}-[0-9a-f]{6}$/;

function SendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

// A request's answer as the service gave it: accepted → 200, else its own status.
function SendAnswer(res, answer) {
  SendJson(res, answer.accepted ? 200 : (answer.status ?? 500), answer);
}

export function RegisterLongTaskApiRoutes(router, ctx) {
  const Service = (res) => {
    if (ctx.long_tasks) return ctx.long_tasks;
    SendJson(res, 503, { error: "long tasks are not enabled on this instance (SESSIONDAE_LONG_TASKS=1)" });
    return null;
  };
  const TaskId = (req, res) => {
    if (TASK_ID_RE.test(req.params.id)) return req.params.id;
    SendJson(res, 400, { error: "invalid task id" });
    return null;
  };
  const Fail = (res, e) => SendJson(res, e?.status ?? 500, { error: e?.message ?? String(e) });
  // A body that runs commands (a task's checks and init run when it starts) comes as JSON or not at all: a page on
  // another site can post text/plain to a loopback instance without asking, but not application/json — the browser
  // asks first, and the router gives a foreign origin no CORS headers.
  const Json = (req, res) => {
    if (/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] ?? ""))) return true;
    SendJson(res, 415, { error: "the request body must be application/json" });
    req.resume();
    return false;
  };

  router.post("/api/long-tasks", (req, res) => {
    const svc = Service(res);
    if (!svc || !Json(req, res)) return;
    ReadJsonBodyDestroy(req, res, MAX_BODY, async (spec) => {
      try {
        SendJson(res, 201, await svc.Create(spec));
      } catch (e) {
        Fail(res, e);
      }
    });
  });

  router.get("/api/long-tasks", (req, res) => {
    const svc = Service(res);
    if (!svc) return;
    try {
      SendJson(res, 200, { tasks: svc.List() });
    } catch (e) {
      Fail(res, e);
    }
  });

  router.get("/api/long-tasks/:id", (req, res) => {
    const svc = Service(res);
    const id = svc && TaskId(req, res);
    if (!id) return;
    try {
      const s = svc.Status(id);
      if (!s) SendJson(res, 404, { error: `no task ${id}` });
      else SendJson(res, 200, s);
    } catch (e) {
      Fail(res, e);
    }
  });

  router.get("/api/long-tasks/:id/report", (req, res) => {
    const svc = Service(res);
    const id = svc && TaskId(req, res);
    if (!id) return;
    try {
      const text = svc.Report(id);
      if (text == null) {
        SendJson(res, 404, { error: `no report for ${id} (yet)` });
        return;
      }
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      res.end(text);
    } catch (e) {
      Fail(res, e);
    }
  });

  // A request without an id gets one: the id is what makes a retried request apply once.
  const Request = (type) => (req, res) => {
    const svc = Service(res);
    const id = svc && TaskId(req, res);
    if (!id || !Json(req, res)) return;
    ReadJsonBodyDestroy(req, res, MAX_BODY, async (body) => {
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        SendJson(res, 400, { error: "the request body must be an object" });
        return;
      }
      const req_id = typeof body.id === "string" && body.id ? body.id : randomUUID();
      const request = type === "cancel"
        ? { id: req_id, type, by: body.by, reason: body.reason }
        : { id: req_id, type, action: body.action, by: body.by, reason: body.reason, ...(body.extra !== undefined ? { extra: body.extra } : {}), ...(body.expect !== undefined ? { expect: body.expect } : {}) };
      try {
        SendAnswer(res, await svc.Submit(id, request));
      } catch (e) {
        Fail(res, e);
      }
    });
  };
  router.post("/api/long-tasks/:id/rulings", Request("ruling"));
  router.post("/api/long-tasks/:id/cancel", Request("cancel"));

  // Supplement delivery of a task that ended (form two, §4.15): what the service's own delivery would have pushed,
  // asked for after the fact. Title and description are the in-process caller's — a standby service generates
  // them; over HTTP the default title stands, and saying otherwise is an error, not a silent drop.
  router.post("/api/long-tasks/:id/deliver", (req, res) => {
    const svc = Service(res);
    const id = svc && TaskId(req, res);
    if (!id || !Json(req, res)) return;
    ReadJsonBodyDestroy(req, res, MAX_BODY, async (body) => {
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        SendJson(res, 400, { error: "the request body must be an object" });
        return;
      }
      if (body.title !== undefined || body.description !== undefined) {
        SendJson(res, 400, { error: "title and description are given in-process only; over HTTP the default title stands" });
        return;
      }
      try {
        // The HTTP door accepts network git addresses only (review M4): a logged-in caller cannot aim the
        // push at file://, a bare local path, or ext:: — the in-process standby service still can.
        SendJson(res, 200, await svc.Deliver(id, body, { network_only: true }));
      } catch (e) {
        Fail(res, e);
      }
    });
  });

  router.delete("/api/long-tasks/:id", async (req, res) => {
    const svc = Service(res);
    const id = svc && TaskId(req, res);
    if (!id) return;
    try {
      SendJson(res, 200, await svc.DeleteWorkspace(id));
    } catch (e) {
      Fail(res, e);
    }
  });
}
