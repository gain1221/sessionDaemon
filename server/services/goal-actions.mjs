// sessionDae/server/services/goal-actions.mjs
//
// Goals 引擎的动作定义与校验（用户授权动作的解析/判定）。

import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { decide, digest } from "./goal-engine.mjs";

const run = promisify(execFile);
const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

// An installation may opt into writes. No repository-controlled URL,
// executable, command string, approval claim or CI result is accepted.
export function NodeExecutor(env = process.env, request = fetch) {
  async function git(target, suffix = "", head) {
    const url = new URL(env.SESSIONDAE_GOAL_GITLAB_URL);
    if (url.protocol !== "https:" || !env.SESSIONDAE_GOAL_GITLAB_TOKEN) throw new Error("GitLab 执行器未配置");
    const [project, iid] = target.split("!");
    const res = await request(url.origin + "/api/v4/projects/" + project + "/merge_requests/" + iid + suffix, {
      method: head ? "PUT" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { "PRIVATE-TOKEN": env.SESSIONDAE_GOAL_GITLAB_TOKEN, "Content-Type": "application/json" },
      body: head ? JSON.stringify({ sha: head }) : undefined,
    });
    if (!res.ok) {
      const error = new Error("GitLab HTTP " + res.status);
      if (head && [405, 409, 422].includes(res.status)) error.rejected = true;
      throw error;
    }
    return res.json();
  }
  async function deploy(mode, intent) {
    const driver = env.SESSIONDAE_GOAL_DEPLOY_DRIVER;
    if (!driver || !isAbsolute(driver)) throw new Error("发布执行器未配置");
    const { stdout } = await run(driver, [mode, intent.action.slice(7), intent.head, intent.key], {
      timeout: 15000,
      maxBuffer: 8192,
      windowsHide: true,
      env: { PATH: env.PATH, HOME: env.HOME },
    });
    return JSON.parse(stdout);
  }
  return {
    async inspect(intent) {
      if (intent.action !== "merge") {
        const status = await deploy("status", intent);
        return {
          done: status.version === intent.head,
          ready: status.ready === true && status.driftVerifiedFor === intent.head,
          failed: status.failed === true,
        };
      }
      const mr = await git(intent.target);
      if (mr.sha !== intent.head || mr.target_branch !== "main") return { ready: false, failed: true };
      if (mr.state === "merged") return { done: true };
      if (mr.state !== "opened") return { failed: true };
      const review = await git(intent.target, "/approvals");
      // GitLab's approvals response generally has no sha. Only use a
      // timestamped approval after the CURRENT diff version. Older instances
      // record the time on system notes, never trust a user-authored comment.
      const reviewers = (review.approved_by || []).filter(
        (a) => mr.author?.id && a.user?.id && a.user.id !== mr.author.id,
      );
      let reviewed = reviewers.length > 0 && review.sha === intent.head;
      if (reviewers.length && !review.sha) {
        const [latest] = await git(intent.target, "/versions");
        if (latest?.head_commit_sha === intent.head) {
          const after = (time) => Date.parse(time) > Date.parse(latest.created_at);
          reviewed = reviewers.some((a) => after(a.approved_at));
          if (!reviewed && reviewers.some((a) => !a.approved_at)) {
            const notes = await git(intent.target, "/notes?sort=desc&per_page=100");
            reviewed = notes.some(
              (n) =>
                n.system === true &&
                n.body === "approved this merge request" &&
                after(n.created_at) &&
                reviewers.some((a) => a.user.id === n.author?.id),
            );
          }
        }
      }
      return {
        ready: mr.detailed_merge_status === "mergeable" && !mr.draft && mr.blocking_discussions_resolved !== false,
        reviewed: reviewed ? intent.head : null,
        approved: review.approved === true && (review.approvals_left ?? 0) === 0,
        ci: mr.head_pipeline?.status === "success" && mr.head_pipeline.sha === intent.head,
      };
    },
    async execute(intent) {
      if (intent.action !== "merge") return deploy("deploy", intent);
      return git(intent.target, "/merge", intent.head);
    },
  };
}

export async function GoalAction(r, read, append, executor = NodeExecutor()) {
  const g = read();
  const reconcile = r.op === "reconcile";
  const intent = reconcile
    ? g.pending
    : {
        action: r.action,
        head: r.head,
        target: r.action === "merge" ? r.target : r.action,
        key: digest(JSON.stringify([g.id, r.action, r.action === "merge" ? r.target : null, r.head])),
      };
  if (
    !intent ||
    !sha.test(intent.head) ||
    !(intent.action === "merge"
      ? /^[1-9]\d{0,11}![1-9]\d{0,11}$/.test(intent.target)
      : /^deploy:[a-zA-Z0-9._-]{1,64}$/.test(intent.action))
  )
    throw new Error("需要已绑定的目标和完整 SHA");
  if (g.id !== r.goal || g.rev !== r.rev) throw new Error("任务版本已变化");
  const policy = (facts) => decide(g, { ...facts, ...intent, goal: g.id, role: "owner" });
  const pre = policy({});
  if (!reconcile && !["allow", "wait:review-ci-head"].includes(pre)) return pre;
  const settle = (result) => append({ type: "settle", goal: g.id, data: { key: intent.key, result } });
  const facts = await executor.inspect(intent);
  if (reconcile) {
    if (facts.done || facts.failed) settle(facts.done ? "ok" : "failed");
    return facts.done ? "verified" : facts.failed ? "failed" : "wait:reconcile";
  }
  if (facts.done) {
    // Observing a deployment made elsewhere still requires a fresh regression.
    if (
      r.op === "execute" &&
      intent.action.startsWith("deploy:") &&
      !g.actions.some((a) => a.key === intent.key && a.result === "ok")
    ) {
      append({ type: "intent", goal: g.id, rev: g.rev, data: intent });
      settle("ok");
    }
    return "already_done";
  }
  const verdict = policy(facts);
  if (verdict !== "allow") return verdict;
  if (!facts.ready) return "wait:preflight";
  if (r.op !== "execute") return verdict;
  // CAS after ALL remote reads. No await between the final decision and
  // starting the operation. A lost response leaves the durable intent open.
  append({ type: "intent", goal: g.id, rev: g.rev, data: intent });
  try {
    await executor.execute(intent);
    if ((await executor.inspect(intent)).done) {
      settle("ok");
      return "verified";
    }
  } catch (err) {
    if (err.rejected) {
      settle("failed");
      return "failed";
    }
    // Ambiguous outcomes must never trigger an automatic retry.
  }
  return "wait:reconcile";
}
