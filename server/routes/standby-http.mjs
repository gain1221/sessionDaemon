// web/server/routes/standby-http.mjs
//
// The HTTP layer the standby route families share (routes/standby-api.mjs and the standby-*-api.mjs files it
// mounts): the answers, the JSON body reader, and the credential admission of one standby request. Nothing is
// registered here — each family file registers its own routes and takes these as they are.
//
// The credential order is ONE order, and it is a security rule (review M5), so it lives in one place:
//   - reads: the login gate's verdict (RequireReader_) — an anonymous caller gets the 401 before any lookup;
//   - writes (OwnerWrite_): the credential SHAPE first (an owner-token header or a passing login gate — an
//     anonymous caller gets the 401 before any lookup, never a 404 that names agents), then the agent lookup
//     (404 / 401 in the credential surface's own voice), then the owner credential (401 / the reader's 403).
//     The handler runs only for the owner, before the body is read — the surface never processes an
//     uncredentialed act.
// The decision itself is services/standby-auth.mjs's (§4.9); this file only gathers the request's facts.

import { MakeRouteJsonBodyReader } from "../utils/json-body.mjs";
import { CommitBatch } from "../services/standby-commit-batch.mjs";
import {
  DecideStandbyCredential,
  IsLocalRequest,
  OWNER_TOKEN_HEADER,
  OWNER_TOKEN_INVALID_CODE,
  ReadOwnerTokenHash,
  WAKE_TOKEN_HEADER,
} from "../services/standby-auth.mjs";
import { IsValidAgentName, StandbyConfigError } from "../services/standby-paths.mjs";
import { GitlabApiError } from "../services/standby-gitlab.mjs";
import { DecideGate_, ResolveHomeDir_ } from "../services/login-gate.mjs";
import { ReadOwnerClaim_ } from "../services/owner-claim.mjs";
import { RedactText } from "../services/standby-redact.mjs";

// ---------- answers ------------------------------------------------------------------------------------------------

export function SendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}
export const Send200 = (res, obj) => SendJson(res, 200, obj);
export const Send400 = (res, reason) => SendJson(res, 400, { error: reason });
export const Send401 = (res, reason = "unauthorized") => SendJson(res, 401, { error: reason });
export const Send403 = (res, reason) => SendJson(res, 403, { error: reason });
export const Send404 = (res) => SendJson(res, 404, { error: "not found" });
// Internal detail stays server-side (review M5): it may carry git args with oauth2-token URLs, local paths,
// or stack context. The wire gets a generic message; the operator gets the redacted detail in the log.
export const Send500 = (res, reason) => {
  console.error(`[standby-api] ${RedactText(String(reason))}`);
  SendJson(res, 500, { error: "internal error" });
};

/** The routes' clock, as the answers stamp it. */
export const NowIso = () => new Date().toISOString();

// ---------- the JSON body ------------------------------------------------------------------------------------------

// A raw-body cap that comfortably bounds every legal payload (the text-level caps are checked after the
// parse against cfg.intake.max_message_bytes; this one only stops unbounded reads).
const MAX_BODY = 1024 * 1024;

// The stable names of the body errors, beside their texts (review 810 #25): every refusal of the standby
// surface and of the companion routes (pet-shell-api.mjs) answers { error, code } — `error` for a person, a
// text the page has always read; `code` for a program. The standby family's codes are upper-case, like its
// STANDBY_OWNER_TOKEN_INVALID / STANDBY_LOGIN_REQUIRED.
export const BODY_ERROR_CODES = Object.freeze({
  json_required: "STANDBY_JSON_REQUIRED",
  too_large: "STANDBY_PAYLOAD_TOO_LARGE",
  invalid_json: "STANDBY_INVALID_JSON",
  not_object: "STANDBY_BODY_NOT_OBJECT",
});

// Parse a JSON body. Action-triggering requests accept application/json ONLY (§4.15) — the check is part of
// reading, not a separate step a route could forget. The whole wrapper is the shared factory (review 810, round
// 3 #4/#7/#8: the family's own copy and the pet-shell family's had drifted, and `Promise.resolve(cb(payload))`
// let a synchronously-throwing handler escape the catch into an uncaughtException; the factory runs the callback
// inside the chain and answers 500 only when no answer is on its way). A handler that throws, or whose promise
// rejects, is answered 500 — never left to crash the server; a refusal that already answered is never repeated.
export const ReadJsonBody = MakeRouteJsonBodyReader({
  max_body: MAX_BODY,
  codes: {
    json_required: BODY_ERROR_CODES.json_required,
    too_large: BODY_ERROR_CODES.too_large,
    invalid_json: BODY_ERROR_CODES.invalid_json,
    not_object: BODY_ERROR_CODES.not_object,
  },
  texts: {
    json_required: "application/json required",
    too_large: "payload too large",
    invalid_json: "invalid JSON",
    not_object: "the body must be a JSON object",
  },
  send: SendJson,
  on_error: (e) => console.error("[standby-api] handler failed:", RedactText(String(e?.message ?? e))),
  fail_500: (res) => SendJson(res, 500, { error: "internal error" }),
});

/** Whether the request carries a body at all: chunked, or a Content-Length other than 0. A request without
 *  one (a POST sent with no body) has nothing to parse — a route may read it as {} where that is its meaning. */
export const HasBody = (req) => {
  if (typeof req.headers?.["transfer-encoding"] === "string" && req.headers["transfer-encoding"] !== "") return true;
  const cl = req.headers?.["content-length"];
  return cl !== undefined && cl !== null && String(cl) !== "0";
};

// ---------- the credential admission -------------------------------------------------------------------------------

export function AgentOr404_(sb, name, res, req = null, { credential = "owner" } = {}) {
  if (typeof name !== "string" || !IsValidAgentName(name)) {
    Send400(res, "invalid agent name");
    return null;
  }
  const rt = sb.agents.get(name);
  if (rt == null) {
    // An unknown agent must not be distinguishable from a wrong credential (review M5: 404/401 was an
    // enumeration oracle). The refusal is the CREDENTIAL SURFACE's own: the wake route honors only the wake
    // token, and any other header riding along must not change the body — a known agent never answers
    // "invalid owner token" there, so an unknown one must not either (round-2 review: that body was itself
    // an agent oracle on the one surface without a login gate in front of it).
    if (credential === "wake") {
      SendJson(res, 401, { error: "invalid wake token" });
      return null;
    }
    const owner_token = req?.headers?.[OWNER_TOKEN_HEADER];
    if (typeof owner_token === "string" && owner_token !== "") {
      SendJson(res, 401, { error: "invalid owner token", code: OWNER_TOKEN_INVALID_CODE });
      return null;
    }
    if (typeof req?.headers?.[WAKE_TOKEN_HEADER] === "string" && req.headers[WAKE_TOKEN_HEADER] !== "") {
      SendJson(res, 401, { error: "invalid wake token" });
      return null;
    }
    Send404(res);
    return null;
  }
  return rt;
}

// Append + apply — the same contract as every standby writer's (review 811 #9): the ONE bridge is
// services/standby-commit-batch.mjs's CommitBatch; this rt-shaped forward is what the HTTP families
// (standby-api / config / memory) call, so their batches stay one-liners.
export function Commit_(rt, batch, events) {
  return CommitBatch(rt.log, rt.projection, batch, events);
}

// The login gate's verdict for this request: the entry gate attached req.gate_auth for every /api
// request; the fallback keeps direct-invocation callers (tests, the /node proxy's own forwarding path)
// honest without a second implementation of the gate.
export function GateOf_(ctx, req) {
  return req.gate_auth ?? DecideGate_(ctx, req);
}

function NodeClaimed_(ctx) {
  const home = ResolveHomeDir_(ctx);
  return home != null && ReadOwnerClaim_(home).claimed === true;
}

/** The account that owns this node (its claim), or null when the node was never claimed. */
export function NodeOwnerEmail_(ctx) {
  const home = ResolveHomeDir_(ctx);
  if (home == null) return null;
  const claim = ReadOwnerClaim_(home);
  return claim.claimed === true && typeof claim.email === "string" ? claim.email : null;
}

// The §4.9 decision for one agent's surface, from the request itself.
export function CredentialFor_(ctx, rt, req) {
  return DecideStandbyCredential({
    owner_token: req.headers?.[OWNER_TOKEN_HEADER],
    token_sha256: ReadOwnerTokenHash(rt.paths),
    is_local: IsLocalRequest(req),
    portal: ctx?.config?.portal === true,
    node_claimed: NodeClaimed_(ctx),
    gate: GateOf_(ctx, req),
    owner_email: rt.config.owner.email,
  });
}

// Whether the caller presented any credential at all (the pre-lookup gate for the write surfaces): an
// owner-token header (its VALUE is judged later, per agent), or a passing login gate — which now includes a
// local caller that presented the instance token（spec 2026-12-08 §4.2：裸 loopback 不再是凭证形状，匿名调用方
// 拿 401 而不是 404）. Its only job is to keep 404 from answering an anonymous caller — the real decision
// stays in CredentialFor_.
export function HasCredentialShape_(ctx, req) {
  const token = req.headers?.[OWNER_TOKEN_HEADER];
  if (typeof token === "string" && token !== "") return true;
  return GateOf_(ctx, req).ok === true;
}

export function RequireReader_(ctx, req, res) {
  const gate = GateOf_(ctx, req);
  if (!gate.ok) {
    Send401(res);
    return null;
  }
  return gate;
}

export function RequireOwner_(ctx, rt, req, res) {
  const cred = CredentialFor_(ctx, rt, req);
  if (cred.ok && cred.role === "owner") return cred;
  if (cred.ok) {
    Send403(res, "owner credentials required");
    return null;
  }
  SendJson(res, cred.status, { error: cred.error, ...(cred.code != null ? { code: cred.code } : {}) });
  return null;
}

/** Owner-write admission, the ONE order every owner-only write runs (see the file head). The handler runs only
 *  for the owner, with the runtime and the credential in hand. */
export function OwnerWrite_(ctx, sb, req, res, handler) {
  if (!HasCredentialShape_(ctx, req)) {
    Send401(res);
    return;
  }
  const rt = AgentOr404_(sb, req.params.agent, res, req);
  if (rt == null) return;
  const cred = RequireOwner_(ctx, rt, req, res);
  if (cred == null) return;
  return handler(rt, cred);
}

// A read route whose rendering awaits (the views read their blobs off the event loop — MR !810 review #30).
// The router does not await its handlers, so the promise is caught HERE: an error inside the rendering is the
// route's 500, exactly as a throw inside the synchronous try/catch routes is.
export function ReadView_(res, render) {
  Promise.resolve()
    .then(render)
    .catch((e) => {
      if (res.headersSent === true) return; // the answer is on its way; nothing left to say
      Send500(res, String(e?.message ?? e));
    });
}

// ---------- the config writes' one error mapping --------------------------------------------------------------------

// The one way a config write's failure is answered (review 810 #28) — PUT /config, POST /model and every
// schedule write go through here, so one kind of failure reads the same whichever entry it came in by: the
// validator's own 400 with its message; a bot identity that could not be checked (token unreadable, revoked,
// network) a 400 that says nothing was saved; anything else the route's 500 (the detail stays in the log).
export function SendConfigWriteError_(res, e) {
  if (e instanceof StandbyConfigError) return Send400(res, e.message);
  if (e instanceof GitlabApiError) return Send400(res, `cannot verify the gitlab bot account, config not saved: ${e.message}`);
  return Send500(res, String(e?.message ?? e));
}
