// web/server/services/standby-gitlab.mjs
//
// The GitLab channel's transport (plan m3-t1, spec §4.9): a dumb, deterministic REST client over
// Node 22's fetch — Resolved details 3, no new dependency. Every call has a hard timeout; 429 backs
// off on Retry-After and gives up after a bounded number of attempts; lists paginate (x-next-page)
// with a page cap so a runaway loop stays bounded. Errors are typed (gitlab_auth / gitlab_rate_limit
// / gitlab_http / gitlab_network / gitlab_config) and carry the API's own message, never the token —
// the token exists only in the Authorization header.
//
// The author-verify policy (§4.9: text without a last-editor record counts as edited by someone
// else) belongs to standby-inbound (m3-t2); this module reports GitLab's last-editor record and invents
// none of it. REST does NOT return that record on the company instance (18.2.8-jh: neither notes nor
// issues carry last_edited_at/last_edited_by — confirmed against the live API), so the record comes from
// GraphQL: Note.lastEditedBy/lastEditedAt and Issue.updatedBy (the body's last editor; null = never
// edited — also confirmed live). A GraphQL call that fails throws like any other transport error, so a
// missing signal can never masquerade as "never edited". The token's storage is Resolved details 7: a file under
// standby/<agent>/secrets/ read ONLY by the adapters — ReadGitlabToken_ below is the one reader
// (cfg.channel.gitlab.token_secret names the file, validated by standby-paths). Nothing here spawns
// a process, so the token cannot leak into a child env from this module.

import { readFileSync } from "node:fs";

// GitLab returns the Retry-After header as a bare number of seconds, or as an HTTP date.
function RetryAfterMs_(header) {
  if (header == null || header === "") return null;
  if (/^\d+$/.test(String(header).trim())) return Number(header) * 1000;
  const t = Date.parse(header);
  if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  return null;
}

export class GitlabApiError extends Error {
  constructor(code, message, extra = {}) { // extra: status / attempts / until — never the token
    super(message);
    this.name = "GitlabApiError";
    this.code = code;
    if (extra.status != null) this.status = extra.status;
    if (extra.attempts != null) this.attempts = extra.attempts;
    if (extra.until != null) this.until = extra.until;
  }
}

// The one reader of the bot token (Resolved details 7). Errors name the secret, never its contents.
export function ReadGitlabToken_(paths, cfg) {
  if (paths == null || typeof paths.secret !== "function") throw new GitlabApiError("gitlab_config", "read gitlab token: paths must be an AgentPaths");
  const name = cfg?.channel?.gitlab?.token_secret;
  if (typeof name !== "string" || name === "") throw new GitlabApiError("gitlab_config", "read gitlab token: channel.gitlab.token_secret is not set");
  let text;
  try {
    text = readFileSync(paths.secret(name), "utf8");
  } catch (e) {
    throw new GitlabApiError("gitlab_config", `read gitlab token: cannot read secrets/${name} (${e.code ?? e.message})`);
  }
  const token = text.trim();
  if (token === "") throw new GitlabApiError("gitlab_config", `read gitlab token: secrets/${name} is empty`);
  return token;
}

// issue → { iid, project_id, title, state, description?, author:{id,username}, assignees:[{id,username}],
//           web_url, created_at, updated_at, editor?{id,username}, edited_at? } — description and the
//           last-editor record come only from the single-issue endpoint; lists omit both.
// note  → { id, system, body, author_id, author_username, created_at, updated_at,
//           editor?{id,username}, edited_at? } — editor carries GitLab's last-edited record when it
//           exists in the payload; absent means "no record" and §4.9's calls rule on that.
function NormalizeIssue_(raw) {
  const out = {
    iid: raw.iid,
    project_id: raw.project_id,
    title: raw.title,
    state: raw.state,
    ...(raw.description != null ? { description: raw.description } : {}),
    author: { id: raw.author?.id, username: raw.author?.username },
    assignees: Array.isArray(raw.assignees) ? raw.assignees.map((a) => ({ id: a.id, username: a.username })) : [],
    web_url: raw.web_url,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
  // §4.9 author verification applies to the issue body too — pass the last-editor record through when the
  // instance exposes it (absent = no edit record, same convention as notes; the real-API confirmation on
  // the company instance is a deferred m3 t1 item).
  if (raw.last_edited_by != null || raw.last_edited_at != null) {
    out.editor = { id: raw.last_edited_by?.id, username: raw.last_edited_by?.username };
    out.edited_at = raw.last_edited_at;
  }
  return out;
}

export function NormalizeNote_(raw) {
  const out = {
    id: raw.id,
    system: raw.system === true,
    body: raw.body,
    author_id: raw.author?.id,
    author_username: raw.author?.username,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
  if (raw.last_edited_by != null || raw.edited_at != null) {
    out.editor = { id: raw.last_edited_by?.id, username: raw.last_edited_by?.username };
    out.edited_at = raw.last_edited_at ?? raw.edited_at;
  }
  return out;
}

// GraphQL ids are global ("gid://gitlab/Note/597057", "gid://gitlab/Discussion/<sha>",
// "gid://gitlab/User/70"): the trailing segment is the REST id (the discussion's trailing segment is the
// SHA1 REST also calls the discussion id — verified on the company instance).
function GidTail_(gid) {
  const s = String(gid ?? "");
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}
function GidInt_(gid) {
  const n = Number(GidTail_(gid));
  return Number.isFinite(n) ? n : null;
}

// GraphQL note → the same normalized shape the REST path produced, plus `discussion_id` (the SHA that
// POST …/discussions/<id>/notes takes). The editor record: lastEditedBy present = edited by that user;
// absent with lastEditedAt later than createdAt = edited but the editor record is gone (a deleted
// account) — an unknown editor, so §4.9's fail-closed rule bars it; absent with equal timestamps = never
// edited (GitLab reports lastEditedAt == createdAt for untouched notes — verified live). The 1 s tolerance
// absorbs timestamp serialization noise, never a human edit.
function NormalizeGraphqlNote_(n) {
  const created = n?.createdAt ?? null;
  const edited = n?.lastEditedAt ?? null;
  const out = {
    id: GidInt_(n?.id),
    system: n?.system === true,
    body: typeof n?.body === "string" ? n.body : "",
    author_id: n?.author != null ? GidInt_(n.author.id) : null,
    author_username: n?.author?.username ?? null,
    created_at: created,
    updated_at: n?.updatedAt ?? created,
    discussion_id: n?.discussion != null ? String(GidTail_(n.discussion.id)) : null,
  };
  if (n?.lastEditedBy != null) {
    out.editor = { id: GidInt_(n.lastEditedBy.id), username: n.lastEditedBy.username ?? null };
  } else if (created != null && edited != null && Date.parse(edited) > Date.parse(created) + 1000) {
    out.editor = { id: null, username: null };
  }
  return out;
}

const NOTES_QUERY = `query StandbyNotes($full: ID!, $iid: String!, $after: String) {
  project(fullPath: $full) {
    issue(iid: $iid) {
      notes(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id body system createdAt updatedAt lastEditedAt
          lastEditedBy { id username }
          author { id username }
          discussion { id }
        }
      }
    }
  }
}`;

// The same notes on a merge request (personal-assistant M3: the comments on the assistant's own MRs).
const MR_NOTES_QUERY = NOTES_QUERY.replace("query StandbyNotes(", "query StandbyMrNotes(").replace("issue(iid: $iid)", "mergeRequest(iid: $iid)");

const ISSUE_EDITOR_QUERY = `query StandbyIssueEditor($full: ID!, $iid: String!) {
  project(fullPath: $full) {
    issue(iid: $iid) { updatedBy { id username } }
  }
}`;

const ROLE_CACHE_TTL_MS = 10 * 60 * 1000; // plan m3-t1: Developer-and-above roles cache for 10 minutes
const PAGE_CAP = 50; // a pagination loop that cannot end is the bug the cap turns into a bounded error

// The client's retry discipline, pinned as exported constants so a CALLER can size an outer deadline
// soundly instead of guessing: one call's hard worst = every attempt hitting the per-attempt timeout plus
// every bounded 429 wait between them. A caller that times out shorter than this cuts a call that is
// still legitimately retrying (the intent executor's channel timeout is sized against this).
export const GITLAB_TIMEOUT_MS = 15_000;
export const GITLAB_MAX_ATTEMPTS = 4; // one try + this many 429 redrives
export const GITLAB_MAX_RETRY_WAIT_MS = 60_000;
export const GITLAB_CALL_WORST_MS = GITLAB_MAX_ATTEMPTS * GITLAB_TIMEOUT_MS + (GITLAB_MAX_ATTEMPTS - 1) * GITLAB_MAX_RETRY_WAIT_MS;

export function CreateGitlabClient({
  base_url, // scheme://host(:port) — /api/v4/ is appended here once, never invented by callers
  token,
  fetch_fn = globalThis.fetch,
  now = () => new Date(),
  sleep = (ms) => new Promise((res) => setTimeout(res, ms)),
  timeout_ms = GITLAB_TIMEOUT_MS,
  max_attempts = GITLAB_MAX_ATTEMPTS,
} = {}) {
  if (typeof base_url !== "string" || base_url === "") throw new GitlabApiError("gitlab_config", "gitlab client: base_url is required");
  if (typeof token !== "string" || token === "") throw new GitlabApiError("gitlab_config", "gitlab client: token is required");

  const role_cache = new Map(); // `${encoded_project}|${user_id}` → { at_ms, level|null } — 404 (non-member) is cached too

  // One HTTP exchange under the channel's retry discipline: 429 backs off on Retry-After (bounded) and
  // redrives; the typed errors carry the API's own message, never the token. Shared by REST and GraphQL.
  async function Exchange_({ method, url, body = null }) {
    for (let attempt = 1; attempt <= max_attempts; attempt++) {
      let resp;
      try {
        resp = await fetch_fn(url.toString(), {
          method,
          headers: { "PRIVATE-TOKEN": token, ...(body != null ? { "Content-Type": "application/json" } : {}) },
          ...(body != null ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeout_ms),
          // Never follow a redirect (review fix, security): fetch drops only Authorization/Cookie on a cross-origin
          // hop — the PRIVATE-TOKEN header would travel to whatever host the redirect names.
          redirect: "error",
        });
      } catch (e) {
        throw new GitlabApiError("gitlab_network", `${method} ${url.pathname}: ${e.name ?? "fetch failed"} (${e.message ?? ""})`);
      }
      if (resp.status === 429 && attempt < max_attempts) {
        const wait = Math.min(RetryAfterMs_(resp.headers.get("retry-after")) ?? 60_000, 60_000); // bounded: a hostile header cannot stall a poll forever
        await sleep(wait);
        continue;
      }
      if (resp.status === 429) {
        const until = new Date(now().getTime() + (RetryAfterMs_(resp.headers.get("retry-after")) ?? 60_000)).toISOString();
        throw new GitlabApiError("gitlab_rate_limit", `${method} ${url.pathname}: rate limited after ${max_attempts} attempts`, { attempts: max_attempts, until });
      }
      let payload = null;
      try { payload = await resp.json(); } catch { /* non-JSON bodies fall through to status handling */ }
      // 401 is the token itself (revoked or expired) — the channel-level auth fault §4.9's health keys on.
      // 403 is one project refusing this account (a private project the bot was never in or lost): it must
      // not read as "the token died" — it takes the ordinary per-issue failure path, and the channel's
      // two-strike rule decides health.
      if (resp.status === 401) {
        throw new GitlabApiError("gitlab_auth", `${method} ${url.pathname}: 401 ${typeof payload?.message === "string" ? payload.message : "token rejected"}`, { status: resp.status });
      }
      if (resp.status === 403) {
        throw new GitlabApiError("gitlab_forbidden", `${method} ${url.pathname}: 403 ${typeof payload?.message === "string" ? payload.message : "forbidden"}`, { status: resp.status });
      }
      if (!resp.ok) {
        throw new GitlabApiError("gitlab_http", `${method} ${url.pathname}: ${resp.status} ${typeof payload?.message === "string" ? payload.message : "request failed"}`, { status: resp.status });
      }
      return { status: resp.status, payload, next: resp.headers.get("x-next-page") };
    }
    throw new GitlabApiError("gitlab_http", "gitlab request loop ended without a response"); // unreachable; keeps the analyzer honest
  }

  async function Request_({ method, path, query = null, body = null }) {
    const url = new URL(`${base_url}/api/v4${path}`);
    if (query != null) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
      }
    }
    return Exchange_({ method, url, body });
  }

  // POST /api/graphql — the last-editor signal (§4.9) lives only here on the company instance. A GraphQL
  // response is HTTP 200 even for query errors, so an `errors` array is a typed failure (never a silent
  // empty answer that would read as "nothing was edited").
  async function Graphql_(query, variables) {
    const url = new URL(`${base_url}/api/graphql`);
    const r = await Exchange_({ method: "POST", url, body: { query, variables } });
    if (Array.isArray(r.payload?.errors) && r.payload.errors.length > 0) {
      const msg = String(r.payload.errors[0]?.message ?? "graphql error").slice(0, 200);
      throw new GitlabApiError("gitlab_graphql", `POST ${url.pathname}: ${msg}`);
    }
    return r.payload?.data ?? null;
  }

  async function List_({ method = "GET", path, query }) {
    const rows = [];
    let page = 1;
    for (;;) {
      if (page > PAGE_CAP) throw new GitlabApiError("gitlab_http", `gitlab list ${path}: more than ${PAGE_CAP} pages — aborting instead of spinning`);
      const r = await Request_({ method, path, query: { ...query, page: String(page), per_page: "100" } });
      // A 2xx whose body is not a list (a gateway or an SSO page answering HTML where JSON was due) is a failed
      // read, never an empty page: an empty answer reads as "nothing new", and a cursor or an idempotency check
      // would act on it. Typed without a status, so the egress retries it like a network fault.
      if (!Array.isArray(r.payload)) throw new GitlabApiError("gitlab_http", `gitlab list ${path}: the answer is not a list (HTTP ${r.status})`);
      rows.push(...r.payload);
      if (r.next == null) return rows;
      const next = Number(r.next);
      if (!Number.isFinite(next) || next <= page) return rows; // a stuck cursor ("" or repeat) ends the fold instead of spinning
      page = next;
    }
  }

  return {
    // GET /user — the dedicated-account check: the wire-up compares this with owner/approver/requester ids (§4.9)
    async WhoAmI() {
      const r = await Request_({ method: "GET", path: "/user" });
      return { id: r.payload?.id, username: r.payload?.username, name: r.payload?.name };
    },
    // GET /users/:id — one person's handle, for the delivered notice's @mention (§4.7: 指派给提需求的人).
    // A lookup that fails degrades to no mention at the caller — never a fabricated handle.
    async User(user_id) {
      const r = await Request_({ method: "GET", path: `/users/${encodeURIComponent(String(user_id))}` });
      return { id: r.payload?.id ?? null, username: r.payload?.username ?? null, name: r.payload?.name ?? null };
    },
    // GET /projects/:project/issues?assignee_id=..&updated_after=..&state=opened — issues assigned to the bot
    async IssuesAssigned({ project, assignee_id, after }) {
      const rows = await List_({
        path: `/projects/${encodeURIComponent(project)}/issues`,
        query: { assignee_id, state: "opened", updated_after: after != null ? toIso_(after) : undefined },
      });
      return rows.map(NormalizeIssue_);
    },
    // GET /projects/:project/issues?updated_after=..&state=opened — anything updated since the cursor
    // (a new comment bumps the issue's updated_at, so candidate sets for @-trigger polling come from here)
    async IssuesRecent({ project, after }) {
      const rows = await List_({
        path: `/projects/${encodeURIComponent(project)}/issues`,
        query: { state: "opened", updated_after: after != null ? toIso_(after) : undefined },
      });
      return rows.map(NormalizeIssue_);
    },
    // GET /projects/:project/issues/:iid — the single issue: the list payloads carry no description. The
    // body's last editor rides GraphQL's Issue.updatedBy (null = never edited, verified on the company
    // instance); REST carries no such record there. A failed GraphQL call throws — §4.9's fail-closed.
    async Issue({ project, issue_iid }) {
      const r = await Request_({ method: "GET", path: `/projects/${encodeURIComponent(project)}/issues/${encodeURIComponent(String(issue_iid))}` });
      const out = NormalizeIssue_(r.payload);
      const data = await Graphql_(ISSUE_EDITOR_QUERY, { full: project, iid: String(issue_iid) });
      const issue = data?.project?.issue;
      if (issue == null) throw new GitlabApiError("gitlab_http", `graphql: issue ${project}#${issue_iid} not found`, { status: 404 });
      if (out.editor == null && issue.updatedBy != null) {
        out.editor = { id: GidInt_(issue.updatedBy.id), username: issue.updatedBy.username ?? null };
      }
      return out;
    },
    // Every note on the issue, ascending, system notes included (the "assigned to @bot" system note's
    // author is the assigner, read by m3-t2), each carrying its discussion id (the SHA a reply targets)
    // and GitLab's last-editor record (GraphQL — REST returns neither on the company instance).
    // { project, mr_iid } reads a merge request's notes instead (M3), with the same shape.
    async Notes({ project, issue_iid = null, mr_iid = null }) {
      const on_mr = mr_iid != null;
      const iid = on_mr ? mr_iid : issue_iid;
      const label = on_mr ? `${project}!${iid}` : `${project}#${iid}`;
      const rows = [];
      let after = null;
      for (let page = 1; ; page++) {
        if (page > PAGE_CAP) throw new GitlabApiError("gitlab_http", `gitlab notes ${label}: more than ${PAGE_CAP} pages — aborting instead of spinning`);
        const data = await Graphql_(on_mr ? MR_NOTES_QUERY : NOTES_QUERY, { full: project, iid: String(iid), after });
        const issue = on_mr ? data?.project?.mergeRequest : data?.project?.issue;
        if (issue == null) throw new GitlabApiError("gitlab_http", `graphql: ${on_mr ? "merge request" : "issue"} ${label} not found`, { status: 404 });
        const conn = issue.notes ?? {};
        if (Array.isArray(conn.nodes)) for (const n of conn.nodes) rows.push(NormalizeGraphqlNote_(n));
        const pi = conn.pageInfo ?? {};
        if (pi.hasNextPage !== true || typeof pi.endCursor !== "string" || pi.endCursor === "" || pi.endCursor === after) break;
        after = pi.endCursor;
      }
      // Defensive local order (callers fold oldest-first); ties keep GitLab's id order.
      return rows.sort((a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at)) || (a.id - b.id));
    },
    // GET /projects/:project/merge_requests/:iid — one MR's live state (M4: merged / closed, its head and pipeline).
    async MergeRequest({ project, mr_iid }) {
      const r = await Request_({ method: "GET", path: `/projects/${encodeURIComponent(project)}/merge_requests/${encodeURIComponent(String(mr_iid))}` });
      const x = r.payload ?? {};
      const hp = x.head_pipeline ?? x.pipeline ?? null;
      return {
        iid: x.iid ?? null,
        state: x.state ?? null,
        merged_at: x.merged_at ?? null,
        sha: x.sha ?? null,
        web_url: x.web_url ?? null,
        source_branch: x.source_branch ?? null,
        author_id: x.author?.id ?? null,
        pipeline: hp != null && hp.id != null ? { id: hp.id, status: hp.status ?? null, sha: hp.sha ?? null, web_url: hp.web_url ?? null } : null,
      };
    },
    // POST /projects/:project/merge_requests/:iid/notes — a comment on an MR (M4: the follow-up's summary, posted by
    // the egress only, neutralized and ledgered).
    async PostMrNote({ project, mr_iid, body }) {
      const r = await Request_({ method: "POST", path: `/projects/${encodeURIComponent(project)}/merge_requests/${encodeURIComponent(String(mr_iid))}/notes`, body: { body } });
      return NormalizeNote_(r.payload);
    },
    // GET /projects/:project/{merge_requests|issues}?author_id=..&updated_after=..&state=all — what one author
    // opened that moved since the cursor (M3: a new comment bumps updated_at; merged or closed ones still take
    // comments). Returns {iid, updated_at, web_url, state} only — the reader intersects with its own list.
    async AuthoredRecent({ project, kind, author_id, after }) {
      if (kind !== "mr" && kind !== "issue") throw new GitlabApiError("gitlab_config", `AuthoredRecent: kind must be mr or issue, not ${kind}`);
      const rows = await List_({
        path: `/projects/${encodeURIComponent(project)}/${kind === "mr" ? "merge_requests" : "issues"}`,
        query: { author_id, state: "all", updated_after: after != null ? toIso_(after) : undefined },
      });
      return rows.map((x) => ({ iid: x?.iid ?? null, updated_at: x?.updated_at ?? null, web_url: x?.web_url ?? null, state: x?.state ?? null }));
    },
    // POST /projects/:project/issues/:iid/notes
    async PostNote({ project, issue_iid, body }) {
      const r = await Request_({ method: "POST", path: `/projects/${encodeURIComponent(project)}/issues/${encodeURIComponent(String(issue_iid))}/notes`, body: { body } });
      return NormalizeNote_(r.payload);
    },
    // POST /projects/:project/issues/:iid/discussions/:discussion_id/notes — a reply in the discussion
    // the target comment belongs to. The id is the discussion SHA (the tail of GraphQL's
    // Discussion/IndividualNoteDiscussion gid); a note id here 404s on the real instance, so the parameter
    // is named for the only value that can work.
    async ReplyToDiscussion({ project, issue_iid, discussion_id, body }) {
      const r = await Request_({ method: "POST", path: `/projects/${encodeURIComponent(project)}/issues/${encodeURIComponent(String(issue_iid))}/discussions/${encodeURIComponent(String(discussion_id))}/notes`, body: { body } });
      return NormalizeNote_(r.payload);
    },
    // GET /projects/:project/members/all/:user_id → access_level, cached 10 minutes; 404 = not a
    // member → null (also cached — non-membership is as stable as membership within the window).
    async MemberRole({ project, user_id }) {
      const key = `${encodeURIComponent(project)}|${user_id}`;
      const now_ms = now().getTime();
      const hit = role_cache.get(key);
      if (hit != null && now_ms - hit.at_ms < ROLE_CACHE_TTL_MS) return hit.level;
      try {
        const r = await Request_({ method: "GET", path: `/projects/${encodeURIComponent(project)}/members/all/${encodeURIComponent(String(user_id))}` });
        const level = r.payload?.access_level ?? null;
        role_cache.set(key, { at_ms: now_ms, level });
        return level;
      } catch (e) {
        if (e instanceof GitlabApiError && e.status === 404) {
          role_cache.set(key, { at_ms: now_ms, level: null });
          return null;
        }
        throw e;
      }
    },

    // ---- the personal assistant's egress (M2 design §6.2): the ONLY write calls besides notes. There is no
    // merge, approve, auto-merge, branch-protection or project-settings call in this client — the dangerous
    // actions do not exist here, rather than being checked and refused. ----------------------------------------

    // GET /projects/:project — the project's id and default branch.
    async Project({ project }) {
      const r = await Request_({ method: "GET", path: `/projects/${encodeURIComponent(project)}` });
      return { id: r.payload?.id ?? null, path_with_namespace: r.payload?.path_with_namespace ?? null, default_branch: r.payload?.default_branch ?? null, web_url: r.payload?.web_url ?? null };
    },
    // GET /projects/:project/issues?search=..&in=description&state=all — candidates for the egress's hidden
    // marker (the caller keeps only rows whose description carries the exact marker).
    async IssuesSearch({ project, search }) {
      const rows = await List_({ path: `/projects/${encodeURIComponent(project)}/issues`, query: { search, in: "description", state: "all" } });
      return rows.map((x) => ({ iid: x?.iid ?? null, title: x?.title ?? "", description: typeof x?.description === "string" ? x.description : "", state: x?.state ?? null, web_url: x?.web_url ?? null, author_id: x?.author?.id ?? null, project_id: x?.project_id ?? null }));
    },
    // POST /projects/:project/issues
    async CreateIssue({ project, title, description }) {
      const r = await Request_({ method: "POST", path: `/projects/${encodeURIComponent(project)}/issues`, body: { title, description } });
      return { iid: r.payload?.iid ?? null, web_url: r.payload?.web_url ?? null };
    },
    // GET /projects/:project/merge_requests?source_branch=..&state=all
    async MergeRequestsBySource({ project, source_branch }) {
      const rows = await List_({ path: `/projects/${encodeURIComponent(project)}/merge_requests`, query: { source_branch, state: "all" } });
      return rows.map((x) => ({ iid: x?.iid ?? null, title: x?.title ?? "", description: typeof x?.description === "string" ? x.description : "", state: x?.state ?? null, source_branch: x?.source_branch ?? null, target_branch: x?.target_branch ?? null, draft: x?.draft === true || x?.work_in_progress === true, web_url: x?.web_url ?? null, author_id: x?.author?.id ?? null, source_project_id: x?.source_project_id ?? null, target_project_id: x?.target_project_id ?? null }));
    },
    // POST /projects/:project/merge_requests — always a Draft: the title carries the Draft: prefix AND the
    // draft flag (older instances read only the prefix). Nothing else of an MR's settings is ever sent.
    async CreateDraftMergeRequest({ project, source_branch, target_branch, title, description }) {
      if (source_branch === target_branch) throw new GitlabApiError("gitlab_config", "a merge request must not target its own source branch");
      const draft_title = /^draft:\s/i.test(title) ? title : `Draft: ${title}`;
      const r = await Request_({ method: "POST", path: `/projects/${encodeURIComponent(project)}/merge_requests`, body: { source_branch, target_branch, title: draft_title, description, draft: true, remove_source_branch: false } });
      return { iid: r.payload?.iid ?? null, web_url: r.payload?.web_url ?? null, draft: r.payload?.draft === true || r.payload?.work_in_progress === true };
    },
    // GET /personal_access_tokens/self — the token's own record (expiry for the owner's reminder, §6.1).
    async TokenSelf() {
      const r = await Request_({ method: "GET", path: "/personal_access_tokens/self" });
      return { id: r.payload?.id ?? null, name: r.payload?.name ?? null, scopes: Array.isArray(r.payload?.scopes) ? r.payload.scopes : [], expires_at: r.payload?.expires_at ?? null, active: r.payload?.active !== false };
    },
  };
}

function toIso_(v) {
  return v instanceof Date ? v.toISOString() : String(v);
}