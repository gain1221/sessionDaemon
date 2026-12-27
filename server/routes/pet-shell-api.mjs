// web/server/routes/pet-shell-api.mjs
//
// The desktop companion of THIS machine (personal-assistant desktop-pet design §5) — what the page calls to show
// or hide it, and what the companion itself calls.
//
// There is one companion per machine. It is shown for one assistant at a time: this machine's own, or the assistant
// of another node the owner is looking at (its interface is reached through this machine's /node/<id>/ proxy). These
// routes always run on the machine the companion appears on, so they are registered on every node, whether or not
// this node runs the assistant itself.
//
//   GET  /api/pet-shell         { desktop, running, shown }   — whether the program is on this machine, whether the
//                                                                companion is on the desktop, and for which assistant
//   POST /api/pet-shell/show     { node_id?, agent, owner_token?, origin? }   — `origin` may only name this server
//                                                                itself (a loopback name on its port): the hand-off
//                                                                carries the instance token, so where the companion
//                                                                talks to is the server's decision (400 otherwise)
//   POST /api/pet-shell/hide     {}                           — it leaves the desktop and is not brought back
//   POST /api/pet-shell/ping     {}                           — the companion checks in; told here when it is to close
//   POST /api/pet-shell/wait     {}                           — held open until there is something to tell the
//                                                                companion (that it is to close), then answered
//   POST /api/pet-shell/open     { request_id?, session_id? }  — the companion was clicked: the pages of this
//                                                                machine's own assistant open that request / session.
//                                                                Both must exist on this node (a request of the
//                                                                assistant shown, the session of one of its work
//                                                                items): 400 otherwise — every session process of
//                                                                this machine holds the token that may call here
//
// Every refusal answers { error, code }: `error` is for a person, `code` is a stable name for a program — the
// same shape the standby routes answer (routes/standby-http.mjs, since review 810 #25), so a page or program
// reads one rule for both families. The codes are a fixed list, one per condition — `pet_shell_local_only`,
// `pet_shell_unavailable`, `pet_shell_invalid_request`, `pet_shell_invalid_origin`, `pet_shell_owner_token_required`,
// `pet_shell_agent_not_found`, `pet_shell_handoff_failed`, `pet_shell_spawn_failed`, `pet_shell_launch_failed`,
// `pet_shell_internal`, and for a body the route cannot use `pet_shell_json_required`, `pet_shell_body_too_large`,
// `pet_shell_invalid_json`, `pet_shell_body_not_object`, `pet_shell_body_unreadable`.
// POST /open answers { ok, opened, reason }: `opened` is how many pages were told, and `reason` says which case it
// was — "told" (pages were told: opened > 0), "no_page" (this machine's assistant is shown and no page of this node
// is open: opened 0), "other_node" (the companion shows another node's assistant: no page of this node is told, and
// the companion opens that node's page itself), "not_shown" (nothing is shown). opened 0 keeps its meaning for the
// companion in every case but "told": it opens a page itself.
//
// Who may call: a page or program on this machine (its instance token in the header, or this machine's own cookie).
// A browser elsewhere cannot put a window on this screen, so it is refused. For an assistant on another node the
// page also sends that assistant's owner token — the companion needs it there, and only the paired page has it.

import { MakeRouteJsonBodyReader } from "../utils/json-body.mjs";
import { Broadcast, IsLocalPageClient_ } from "../utils/broadcast.mjs";
import { MakeStandbyOpenMessage } from "../protocol.mjs";
import { IsValidAgentName } from "../services/standby-paths.mjs";
import { IsLocalRequest } from "../services/standby-auth.mjs";
import { DecideGate_ } from "../services/login-gate.mjs";
import { LOCAL_TOKEN_HEADER, TokenEquals_ } from "../services/local-token.mjs";
import { AttachPetShell, PetBaseUrlError, PetLaunchConfig } from "../services/standby-pet.mjs";

/** Another node's id as this machine's proxy spells it (`/node/<id>`). */
const NODE_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_BODY = 64 * 1024;

function SendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

/** Reads a small JSON body with the shared factory (utils/json-body.mjs — review 810, round 3 #7: this family's
 *  wrapper and the standby family's were two drifting copies of one wrapper; both are the factory now); answers
 *  415 / 413 / 400 itself, each with a stable `code`, and calls back with the object when the body is usable. */
const ReadJsonBody = MakeRouteJsonBodyReader({
  max_body: MAX_BODY,
  codes: {
    json_required: "pet_shell_json_required",
    too_large: "pet_shell_body_too_large",
    invalid_json: "pet_shell_invalid_json",
    not_object: "pet_shell_body_not_object",
    aborted: "pet_shell_body_unreadable",
  },
  texts: {
    json_required: "application/json required",
    too_large: "body too large",
    invalid_json: "invalid JSON",
    not_object: "body must be a JSON object",
    aborted: "body could not be read",
  },
  send: SendJson,
  on_error: (e) => console.error("[pet-shell] handler failed:", String(e?.message ?? e)),
  fail_500: (res) => SendJson(res, 500, { error: "internal error", code: "pet_shell_internal" }),
});

/** What a launch that did not start answers: a fixed code and status per reason — never a code made of the reason.
 *  `reason` is given as well. */
const LAUNCH_FAILURES = Object.freeze({
  pet_shell_unavailable: { status: 409, code: "pet_shell_unavailable", error: "this machine has no desktop companion program" },
  invalid_request: { status: 400, code: "pet_shell_invalid_request", error: "the companion cannot be shown for that" },
  handoff_failed: { status: 500, code: "pet_shell_handoff_failed", error: "the companion's one-time credentials could not be written" },
  spawn_failed: { status: 500, code: "pet_shell_spawn_failed", error: "the desktop companion program could not be started" },
});
const LAUNCH_FAILED = Object.freeze({ status: 500, code: "pet_shell_launch_failed", error: "the desktop companion could not start" });

export function RegisterPetShellRoutes(router, ctx) {
  const pet = AttachPetShell(ctx);

  /** A caller on this machine: the instance token in its header, or the cookie this machine's browsers hold. */
  const IsThisMachine_ = (req) => {
    if (!IsLocalRequest(req)) return false;
    if (typeof ctx?.local_token === "string" && ctx.local_token !== "" && TokenEquals_(req?.headers?.[LOCAL_TOKEN_HEADER], ctx.local_token)) return true;
    const gate = req?.gate_auth ?? DecideGate_(ctx, req);
    return gate?.ok === true && (gate.mode === "local" || gate.mode === "cookie");
  };
  const RefuseNotLocal_ = (res) => SendJson(res, 403, { error: "the companion is shown from a page opened on the machine it appears on", code: "pet_shell_local_only" });

  /** Showing (or hiding) the companion is for one assistant: no assistant of this machine stays "wanted" behind it. */
  const ForgetWanted_ = () => {
    try {
      for (const rt of ctx?.standby?.agents?.values() ?? []) pet.remember(rt.paths.dir, false);
    } catch { /* could not be written: it may come back at the next start */ }
  };
  const localAgent = (name) => ctx?.standby?.agents?.get(name) ?? null;

  // The state is asked by this machine's page and by the companion itself, and it is about THIS machine's desktop:
  // a page opened elsewhere cannot show the companion here, so it must not be told there is one (it would hide its
  // own in-page companion for nothing) — the same rule as the routes below (review 810 #26).
  router.get("/api/pet-shell", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    SendJson(res, 200, { desktop: pet.available, running: pet.running(), shown: pet.shown() });
  });

  router.post("/api/pet-shell/show", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    if (!pet.available) return SendJson(res, 409, { error: "this machine has no desktop companion program", code: "pet_shell_unavailable" });
    ReadJsonBody(req, res, (payload) => {
      const agent = typeof payload.agent === "string" ? payload.agent : "";
      const node_id = payload.node_id == null ? "" : typeof payload.node_id === "string" ? payload.node_id : null;
      if (!IsValidAgentName(agent) || node_id === null || (node_id !== "" && !NODE_ID_RE.test(node_id))) {
        return SendJson(res, 400, { error: "agent must be an assistant's name; node_id, when given, a node's id", code: "pet_shell_invalid_request" });
      }
      // An assistant on another node wants its owner's token from the companion; only the paired page has it. Its
      // absence is "not paired" — another condition from a token that is wrong (standby-api answers that 401).
      const owner_token = typeof payload.owner_token === "string" ? payload.owner_token : "";
      if (node_id !== "" && owner_token === "") {
        return SendJson(res, 403, { error: "owner_token required: pair this browser with that node's assistant first", code: "pet_shell_owner_token_required" });
      }
      const here = node_id === "" ? localAgent(agent) : null;
      if (node_id === "" && here == null) return SendJson(res, 404, { error: "not found", code: "pet_shell_agent_not_found" });
      // Where the companion talks to is settled first and here: the server's own address. The page's `origin` only
      // says which loopback name it opened the page on, and is refused unless it is this server's own port.
      let launch_config;
      try {
        launch_config = {
          ...PetLaunchConfig(ctx, payload.origin),
          prefix: node_id === "" ? "" : `/node/${node_id}`,
          ...(node_id !== "" ? { owner_token } : {}),
        };
      } catch (e) {
        if (e instanceof PetBaseUrlError) return SendJson(res, 400, { error: e.message, code: "pet_shell_invalid_origin" });
        const { status, ...failure } = LAUNCH_FAILED;
        return SendJson(res, status, { ...failure, reason: "no_address" });
      }
      ForgetWanted_();
      let dir = null;
      if (here != null) {
        // from now on this machine's assistant owns the desktop spot: it is brought back after a reboot
        try {
          pet.remember(here.paths.dir, true);
        } catch { /* not remembered: it stays until the next reboot */ }
        dir = here.paths.dir;
      }
      const out = pet.launch({ node_id, agent, dir, config: launch_config });
      if (!out.ok) {
        const { status, ...failure } = Object.hasOwn(LAUNCH_FAILURES, out.reason) ? LAUNCH_FAILURES[out.reason] : LAUNCH_FAILED;
        return SendJson(res, status, { ...failure, reason: out.reason });
      }
      return SendJson(res, 200, { ok: true, ...out });
    });
  });

  router.post("/api/pet-shell/hide", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    ReadJsonBody(req, res, () => {
      // whoever asked — the page or the companion's own menu — the window is to close, and nothing is brought back
      ForgetWanted_();
      pet.requestHide();
      pet.forget();
      SendJson(res, 200, { ok: true });
    });
  });

  router.post("/api/pet-shell/ping", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    // The companion is told here when the owner hid it (it is its own process: this is the one moment it listens).
    const check_in = pet.checkIn();
    SendJson(res, 200, { ok: true, ...(check_in.hide ? { hide: true } : {}) });
  });

  router.post("/api/pet-shell/wait", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    ReadJsonBody(req, res, async () => {
      // answered the moment the owner hides the companion — a hide must not wait for its next check-in
      const command = await pet.waitForCommand();
      SendJson(res, 200, { ok: true, ...command });
    });
  });

  router.post("/api/pet-shell/open", (req, res) => {
    if (!IsThisMachine_(req)) return RefuseNotLocal_(res);
    // opened: 0 in both early-exit cases, for the companion's own fallback; `reason` tells the two apart.
    // Both answer INSIDE the shared reader, like /hide and /wait (review 810 round 2): answering before the
    // body is read leaves the POST's body unconsumed — the connection is then not reusable, and the route
    // family's own body contract (415/413/400 + a fixed code) held only on some paths of this one route.
    ReadJsonBody(req, res, (payload) => {
      const shown = pet.shown();
      if (shown == null) return SendJson(res, 200, { ok: true, opened: 0, reason: "not_shown" });
      if (shown.node_id !== "") return SendJson(res, 200, { ok: true, opened: 0, reason: "other_node" });
      const request_id = typeof payload.request_id === "string" && payload.request_id !== "" ? payload.request_id : null;
      const session_id = typeof payload.session_id === "string" && payload.session_id !== "" ? payload.session_id : null;
      // Only what the assistant shown really has on this node (review 810 #27): every process holding the
      // instance token — each CLI session on this machine among them — can call here, so the ids are not taken
      // on trust. A click names a request of this node's assistant, or the session of one of its work items
      // (what the companion reads off the assistant's own lists); anything else is a body this route cannot act on.
      const p = localAgent(shown.agent)?.projection?.Get() ?? null;
      const requests = p?.requests ?? {};
      const sessions = new Set(Object.values(p?.work_items ?? {}).map((wi) => wi?.session_id).filter((id) => typeof id === "string"));
      if ((request_id != null && !Object.hasOwn(requests, request_id)) || (session_id != null && !sessions.has(session_id))) {
        return SendJson(res, 400, { error: "request_id must be a request of this machine's assistant and session_id the session of one of its work items", code: "pet_shell_invalid_request" });
      }
      let opened = 0;
      try {
        // review 811 #8: the local-page predicate (reads the _node_view flag routes/node-handlers.mjs
        // stamps) is broadcast.mjs's IsLocalPageClient_ — the same question Broadcast asks, one name.
        for (const c of ctx?.wss?.clients ?? []) if (IsLocalPageClient_(c) && c.readyState === c.OPEN) opened += 1;
      } catch { /* no sockets */ }
      // answered first: a page that cannot be told must not take the companion's answer down with it
      SendJson(res, 200, { ok: true, opened, reason: opened > 0 ? "told" : "no_page" });
      // 0 means no page is open, and the companion opens one itself
      if (opened > 0) {
        try {
          Broadcast(ctx, MakeStandbyOpenMessage(shown.agent, request_id, session_id));
        } catch { /* a page's socket failed: the companion has its answer, and the other pages may have theirs */ }
      }
    });
  });
}
