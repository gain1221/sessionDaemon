// sessionDae/client/src/features/teams/TeamLauncher.tsx
//
// 侧栏页脚的「团队」入口 + Agent Teams 管理弹层（手写 TSX，与 LocalConfigLauncher 同模式）：
//   - 页脚按钮与「提交反馈」/「本地配置」并排（flex:1），样式复用 sessionDae-btn--ghost 与主题令牌；
//   - 弹层提供创建团队表单：团队名称（必填）、工作区（必填，带现有会话工作区 datalist 建议）、
//     lead agent（来自 GET /api/agents，可选择或自定义输入）、成员（多选 agent，可空）、max_members（可选）；
//     提交经 WS `team-create`，收到 team-created 后关闭「创建中」状态并在列表显示新团队；
//     必填缺失在表单内提示且不发送 WS；服务端 error（全局 toast）也会同步显示在弹层内并保持打开；
//   - active 团队列表随 team-* WS 广播实时更新：查看团队（OpenTeamInPanes）、
//     更换 leader（成员选择 → ReassignLead，自动获取 team_token）、解散（二次确认 → DissolveTeam）；
//   - 无 active 团队时显示空状态提示；操作失败在对应团队卡片内显示错误。
//
// 视觉：全部复用现有设计令牌（--surface/--bg/--line/--ink/--soft/--sessionDae-overlay-rgb）与
// sessionDae-btn 类，不新增全局样式文件。

import * as React from "react";
import * as ReactDOM from "react-dom";
import { useAuthGateStore } from "../../modules/auth/part-1.ts";
import { useAgentsStore, useSessionStore, useTeamsStore } from "../../modules/store/part-1.ts";

type AgentSummary = { name: string; description?: string; model?: string; scope?: string };
type TeamMember = { agent_id?: string; agent_name?: string; session_id?: string };
type TeamRow = {
  id: string;
  name?: string;
  workspace?: string;
  status?: string;
  lead_agent_id?: string;
  lead_agent_name?: string;
  member_sessions?: TeamMember[];
  max_members?: number;
};

const SECONDARY_INK = "color-mix(in srgb, var(--ink) 82%, var(--surface))";
const MONO_FONT = '"Menlo","Monaco","Cascadia Code","Courier New",monospace';

const styles: Record<string, React.CSSProperties> = {
  footerBtn: {
    flex: 1,
    minWidth: 0,
    height: 28,
    padding: "0 4px",
    borderRadius: 7,
    fontSize: 12,
    fontWeight: 550,
    gap: 5,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  footerBtnMobile: {
    height: 44,
    minHeight: 44,
  },
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(var(--sessionDae-overlay-rgb), 0.4)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 120,
  },
  card: {
    background: "var(--surface)",
    color: "var(--ink)",
    border: "1px solid var(--line)",
    borderRadius: 16,
    padding: "22px 24px",
    width: 640,
    maxWidth: "calc(100vw - 32px)",
    maxHeight: "calc(100vh - 32px)",
    overflowY: "auto",
    boxShadow: "0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)",
    font: '14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 6,
  },
  title: { fontSize: 17, fontWeight: 650 },
  close: {
    background: "transparent",
    border: "none",
    color: SECONDARY_INK,
    fontSize: 15,
    cursor: "pointer",
    lineHeight: 1,
    padding: "2px 4px",
  },
  subtitle: {
    color: SECONDARY_INK,
    fontSize: 12.5,
    marginBottom: 14,
  },
  section: { marginTop: 16 },
  sectionLabel: {
    fontSize: 12,
    fontWeight: 650,
    color: SECONDARY_INK,
    letterSpacing: 0.2,
    marginBottom: 8,
  },
  form: { display: "flex", flexDirection: "column", gap: 10 },
  field: { display: "flex", flexDirection: "column", gap: 4 },
  fieldLabel: { fontSize: 12.5, fontWeight: 600, color: "var(--ink)" },
  required: { color: "var(--sessionDae-error, #d44)" },
  input: {
    width: "100%",
    boxSizing: "border-box",
    padding: "7px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--bg)",
    color: "var(--ink)",
    fontSize: 13,
    outline: "none",
  },
  inputMono: {
    width: "100%",
    boxSizing: "border-box",
    padding: "7px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--bg)",
    color: "var(--ink)",
    fontSize: 12.5,
    fontFamily: MONO_FONT,
    outline: "none",
  },
  fieldHint: { fontSize: 11.5, color: SECONDARY_INK },
  row2: { display: "flex", gap: 10 },
  col: { flex: 1, minWidth: 0 },
  memberList: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 12px",
    padding: "8px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--bg)",
  },
  memberOption: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    fontSize: 12.5,
    cursor: "pointer",
  },
  actions: { display: "flex", gap: 8, alignItems: "center", marginTop: 4, flexWrap: "wrap" },
  primaryBtn: { padding: "7px 14px", fontSize: 13, fontWeight: 600, borderRadius: 8 },
  secondaryBtn: { padding: "7px 14px", fontSize: 13, borderRadius: 8 },
  smallBtn: { padding: "4px 10px", fontSize: 12, borderRadius: 7 },
  box: {
    borderRadius: 9,
    padding: "8px 11px",
    fontSize: 12.5,
    border: "1px solid var(--line)",
  },
  errBox: {
    borderColor: "color-mix(in srgb, var(--sessionDae-error, #d44) 45%, var(--line))",
    background: "color-mix(in srgb, var(--sessionDae-error, #d44) 8%, var(--surface))",
    color: "color-mix(in srgb, var(--sessionDae-error, #d44) 88%, var(--ink))",
  },
  okBox: {
    borderColor: "color-mix(in srgb, var(--sessionDae-success, #2a8) 45%, var(--line))",
    background: "color-mix(in srgb, var(--sessionDae-success, #2a8) 9%, var(--surface))",
    color: "color-mix(in srgb, var(--sessionDae-success, #2a8) 80%, var(--ink))",
  },
  empty: {
    padding: "16px 12px",
    borderRadius: 10,
    border: "1px dashed var(--line)",
    color: SECONDARY_INK,
    fontSize: 12.5,
    textAlign: "center",
  },
  teamList: { display: "flex", flexDirection: "column", gap: 10 },
  teamCard: {
    border: "1px solid var(--line)",
    borderRadius: 11,
    padding: "11px 13px",
    background: "var(--bg)",
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  teamHead: { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
  teamName: { fontSize: 14, fontWeight: 650 },
  badge: {
    fontSize: 11,
    padding: "1px 7px",
    borderRadius: 999,
    border: "1px solid var(--line)",
    color: SECONDARY_INK,
  },
  teamMeta: { fontSize: 12.5, color: SECONDARY_INK, wordBreak: "break-word" },
  mono: { fontFamily: MONO_FONT, fontSize: 12 },
  chips: { display: "flex", flexWrap: "wrap", gap: 6 },
  chip: {
    fontSize: 11.5,
    padding: "1px 8px",
    borderRadius: 999,
    background: "var(--soft)",
    color: "var(--ink)",
    border: "1px solid var(--line)",
  },
  chipLead: {
    fontSize: 11.5,
    padding: "1px 8px",
    borderRadius: 999,
    background: "color-mix(in srgb, var(--blue, var(--sessionDae-primary, #5b6cf0)) 12%, var(--surface))",
    color: "var(--ink)",
    border: "1px solid color-mix(in srgb, var(--blue, var(--sessionDae-primary, #5b6cf0)) 40%, var(--line))",
  },
  teamActions: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 2 },
  inlinePanel: {
    display: "flex",
    gap: 8,
    alignItems: "center",
    flexWrap: "wrap",
    padding: "8px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--surface)",
  },
  select: {
    padding: "5px 8px",
    borderRadius: 7,
    border: "1px solid var(--line)",
    background: "var(--bg)",
    color: "var(--ink)",
    fontSize: 12.5,
    maxWidth: 240,
  },
};

function UsersGlyph_() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none", display: "block" }}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function MemberName_(team: TeamRow, agent_id: string | undefined): string {
  if (!agent_id) return "—";
  const members = Array.isArray(team.member_sessions) ? team.member_sessions : [];
  const hit = members.find((m) => m && m.agent_id === agent_id);
  if (hit?.agent_name) return hit.agent_name;
  if (team.lead_agent_id === agent_id && team.lead_agent_name) return team.lead_agent_name;
  return agent_id;
}

type PendingCreate = {
  name: string;
  workspace: string;
  known_team_ids: Set<string>;
  timer: ReturnType<typeof setTimeout>;
};

/** 侧栏页脚内联「团队」按钮 + 团队管理弹层（仅已认证时渲染）。 */
export function TeamLauncher({ mobile = false }: { mobile?: boolean } = {}) {
  // 模块内部 store 为 @ts-nocheck；以 any 选择器读取字段。
  // 注意：store 模块处于 ESM 初始化环上，不能在本模块顶层捕获 store 引用（可能是 undefined），
  // 必须在组件渲染时通过 live binding 读取。
  const auth_state = (useAuthGateStore as any)((s: any) => s.state);
  const teams = ((useTeamsStore as any)((s: any) => s.teams) || []) as TeamRow[];
  const agents = ((useAgentsStore as any)((s: any) => s.agents) || []) as AgentSummary[];
  const sessions = ((useSessionStore as any)((s: any) => s.sessions) || []) as Array<{ workspace?: string }>;

  const [open, set_open] = React.useState(false);
  const [creating, set_creating] = React.useState(false);
  const [form_error, set_form_error] = React.useState("");
  const [success, set_success] = React.useState("");
  const [list_error, set_list_error] = React.useState("");
  const [team_errors, set_team_errors] = React.useState<Record<string, string>>({});
  const [busy, set_busy] = React.useState("");
  const [confirm_dissolve, set_confirm_dissolve] = React.useState("");
  const [expanded_reassign, set_expanded_reassign] = React.useState("");
  const [reassign_to, set_reassign_to] = React.useState<Record<string, string>>({});

  // 创建表单字段
  const [name, set_name] = React.useState("");
  const [workspace, set_workspace] = React.useState("");
  const [lead_select, set_lead_select] = React.useState("");
  const [lead_custom, set_lead_custom] = React.useState("");
  const [member_checks, set_member_checks] = React.useState<Record<string, boolean>>({});
  const [max_members, set_max_members] = React.useState("");

  const pending_ref = React.useRef<PendingCreate | null>(null);

  const workspace_options = React.useMemo(() => {
    const seen = new Set<string>();
    for (const s of Array.isArray(sessions) ? sessions : []) {
      const w = String(s?.workspace || "").trim();
      if (w) seen.add(w);
    }
    return Array.from(seen);
  }, [sessions]);

  const active_teams = React.useMemo(() => {
    return (Array.isArray(teams) ? teams : []).filter((t) => t && t.status === "active");
  }, [teams]);

  function ClearPending_() {
    const p = pending_ref.current;
    if (p) {
      clearTimeout(p.timer);
      pending_ref.current = null;
    }
  }

  function ResetForm_() {
    set_name("");
    set_workspace("");
    set_lead_select("");
    set_lead_custom("");
    set_member_checks({});
    set_max_members("");
  }

  function CloseModal_() {
    ClearPending_();
    set_creating(false);
    set_form_error("");
    set_confirm_dissolve("");
    set_expanded_reassign("");
    set_open(false);
  }

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    set_list_error("");
    try {
      const p = (useAgentsStore as any).getState?.().FetchAgents?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch { /* ignore */ }
    const fetch_p = (useTeamsStore as any).getState?.().FetchTeams?.();
    Promise.resolve(fetch_p).then(
      () => { if (!cancelled) set_list_error(""); },
      (err: any) => { if (!cancelled) set_list_error(`加载团队列表失败：${err?.message || err}`); },
    );
    return () => { cancelled = true; };
  }, [open]);

  // 监听创建结果：team-created（teams 列表出现新团队）或 12s 超时。
  React.useEffect(() => {
    if (!open) return;
    const pending = pending_ref.current;
    if (!pending) return;
    const created = (Array.isArray(teams) ? teams : []).find((t) =>
      t && !pending.known_team_ids.has(t.id) && t.name === pending.name && String(t.workspace || "") === pending.workspace);
    if (created) {
      ClearPending_();
      set_creating(false);
      set_form_error("");
      set_success(`团队「${created.name}」已创建`);
      ResetForm_();
    }
  }, [open, teams]);

  // 服务端返回的 WS error 由协议分发层同时派发 window 事件 `sessionDae-ws-error`（全局 toast 照常显示），
  // 这里同步展示在创建表单内并保持弹层打开。
  React.useEffect(() => {
    if (!open) return;
    const on_ws_error = (ev: Event) => {
      if (!pending_ref.current) return;
      const detail = ((ev as CustomEvent).detail || {}) as { message?: string; original_type?: string | null };
      if (detail.original_type && detail.original_type !== "team-create") return;
      ClearPending_();
      set_creating(false);
      set_success("");
      set_form_error(String(detail.message || "创建团队失败").replace(/^✗\s*/, ""));
    };
    window.addEventListener("sessionDae-ws-error", on_ws_error as EventListener);
    return () => window.removeEventListener("sessionDae-ws-error", on_ws_error as EventListener);
  }, [open]);

  React.useEffect(() => () => { ClearPending_(); }, []);

  if (auth_state !== "authed") return null;

  const show_custom_lead = agents.length === 0 || lead_select === "__custom__";

  function HandleRevealReassign_(team: TeamRow) {
    set_confirm_dissolve("");
    set_expanded_reassign((cur) => (cur === team.id ? "" : team.id));
    set_team_errors((m) => { const n = { ...m }; delete n[team.id]; return n; });
  }

  function HandleSubmit_(e: React.FormEvent) {
    e.preventDefault();
    set_success("");
    const team_name = name.trim();
    const ws = workspace.trim();
    const lead = show_custom_lead ? lead_custom.trim() : lead_select.trim();
    const errs: string[] = [];
    if (!team_name) errs.push("请填写团队名称");
    if (!ws) errs.push("请填写工作区路径");
    if (!lead) errs.push("请选择或填写 lead agent");
    const max_raw = max_members.trim();
    let max_num: number | undefined;
    if (max_raw) {
      const n = Number(max_raw);
      if (!Number.isInteger(n) || n < 1) errs.push("max_members 需为正整数");
      else max_num = n;
    }
    if (errs.length > 0) {
      set_form_error(errs.join("；"));
      return;
    }
    const members = agents
      .map((a) => String(a?.name || ""))
      .filter((n) => n && n !== lead && member_checks[n]);

    const state = (useTeamsStore as any).getState?.() || {};
    const known_ids = new Set<string>((Array.isArray(state.teams) ? state.teams : []).map((t: TeamRow) => t.id));
    ClearPending_();
    const timer = setTimeout(() => {
      if (pending_ref.current && pending_ref.current.timer === timer) {
        pending_ref.current = null;
        set_creating(false);
        set_form_error("创建团队超时，请检查服务端连接后重试");
      }
    }, 12_000);
    pending_ref.current = { name: team_name, workspace: ws, known_team_ids: known_ids, timer };
    set_form_error("");
    set_creating(true);
    try {
      (useTeamsStore as any).getState?.().CreateTeam?.({
        name: team_name,
        workspace: ws,
        lead_agent: lead,
        members,
        ...(max_num !== undefined ? { max_members: max_num } : {}),
      });
    } catch (err: any) {
      ClearPending_();
      set_creating(false);
      set_form_error(`发送创建请求失败：${err?.message || err}`);
    }
  }

  function HandleView_(team: TeamRow) {
    try {
      (useTeamsStore as any).getState?.().OpenTeamInPanes?.(team.id);
      CloseModal_();
    } catch (err: any) {
      set_team_errors((m) => ({ ...m, [team.id]: `打开团队视图失败：${err?.message || err}` }));
    }
  }

  async function HandleReassign_(team: TeamRow) {
    const new_lead = reassign_to[team.id] || "";
    if (!new_lead) {
      set_team_errors((m) => ({ ...m, [team.id]: "请选择新的 lead 成员" }));
      return;
    }
    if (new_lead === team.lead_agent_id) {
      set_team_errors((m) => ({ ...m, [team.id]: "该成员已经是 lead" }));
      return;
    }
    set_busy(`reassign:${team.id}`);
    set_team_errors((m) => { const n = { ...m }; delete n[team.id]; return n; });
    try {
      await (useTeamsStore as any).getState().ReassignLead(team.id, new_lead);
      try { await (useTeamsStore as any).getState().FetchTeams(); } catch { /* 广播会更新列表 */ }
      set_expanded_reassign("");
      set_reassign_to((m) => { const n = { ...m }; delete n[team.id]; return n; });
      set_success(`已将团队「${team.name}」的 lead 更换为 ${MemberName_(team, new_lead)}`);
    } catch (err: any) {
      set_team_errors((m) => ({ ...m, [team.id]: `更换 lead 失败：${err?.message || err}` }));
    } finally {
      set_busy("");
    }
  }

  async function HandleDissolve_(team: TeamRow) {
    set_busy(`dissolve:${team.id}`);
    set_team_errors((m) => { const n = { ...m }; delete n[team.id]; return n; });
    try {
      await (useTeamsStore as any).getState().DissolveTeam(team.id);
      try { await (useTeamsStore as any).getState().FetchTeams(); } catch { /* 广播会更新列表 */ }
      set_confirm_dissolve("");
      set_expanded_reassign((cur) => (cur === team.id ? "" : cur));
      set_success(`团队「${team.name}」已解散`);
    } catch (err: any) {
      set_team_errors((m) => ({ ...m, [team.id]: `解散失败：${err?.message || err}` }));
    } finally {
      set_busy("");
    }
  }

  return (
    <>
      <button
        type="button"
        className="sessionDae-btn sessionDae-btn--ghost"
        style={mobile ? { ...styles.footerBtn, ...styles.footerBtnMobile } : styles.footerBtn}
        title="Agent Teams 团队管理"
        aria-label="teams"
        onClick={() => set_open(true)}
      >
        <UsersGlyph_ />
        团队
      </button>
      {open && ReactDOM.createPortal(
        <div style={styles.overlay} onClick={CloseModal_}>
          <div
            style={styles.card}
            role="dialog"
            aria-modal="true"
            aria-label="团队管理"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={styles.header}>
              <span style={styles.title}>Agent Teams 团队</span>
              <button type="button" style={styles.close} aria-label="关闭团队" onClick={CloseModal_}>✕</button>
            </div>
            <div style={styles.subtitle}>
              在同一设备的多个会话之间协作：lead 创建并分派任务，成员认领、提交并互相发送消息。
              团队会话由自有 CLI 以团队模式启动（工具 TaskCreate / TaskList / TaskGet / TaskUpdate / SendMessage / SpawnTeammate）。
            </div>

            {success && (
              <div style={{ ...styles.box, ...styles.okBox, marginBottom: 10 }} role="status">{success}</div>
            )}
            {list_error && (
              <div style={{ ...styles.box, ...styles.errBox, marginBottom: 10 }} role="alert">{list_error}</div>
            )}

            <div style={styles.section}>
              <div style={styles.sectionLabel}>创建团队</div>
              <form style={styles.form} onSubmit={HandleSubmit_} aria-label="创建团队表单" noValidate>
                <div style={styles.row2}>
                  <div style={{ ...styles.col, ...styles.field }}>
                    <label style={styles.fieldLabel} htmlFor="sessionDae-team-name">团队名称 <span style={styles.required}>*</span></label>
                    <input
                      id="sessionDae-team-name"
                      aria-label="团队名称"
                      style={styles.input}
                      value={name}
                      placeholder="例如：login-refactor"
                      disabled={creating}
                      onChange={(e) => { set_name(e.target.value); if (form_error) set_form_error(""); }}
                    />
                  </div>
                  <div style={{ ...styles.col, ...styles.field }}>
                    <label style={styles.fieldLabel} htmlFor="sessionDae-team-max">max_members（可选）</label>
                    <input
                      id="sessionDae-team-max"
                      aria-label="max_members"
                      style={styles.input}
                      type="number"
                      min={1}
                      step={1}
                      value={max_members}
                      placeholder="默认 8"
                      disabled={creating}
                      onChange={(e) => set_max_members(e.target.value)}
                    />
                  </div>
                </div>

                <div style={styles.field}>
                  <label style={styles.fieldLabel} htmlFor="sessionDae-team-workspace">工作区 <span style={styles.required}>*</span></label>
                  <input
                    id="sessionDae-team-workspace"
                    aria-label="工作区"
                    style={styles.inputMono}
                    value={workspace}
                    placeholder="团队会话的代码工作区路径，例如 C:\\Code\\my-project"
                    list="sessionDae-team-workspace-list"
                    disabled={creating}
                    onChange={(e) => { set_workspace(e.target.value); if (form_error) set_form_error(""); }}
                  />
                  <datalist id="sessionDae-team-workspace-list">
                    {workspace_options.map((w) => <option key={w} value={w} />)}
                  </datalist>
                  <div style={styles.fieldHint}>
                    {workspace_options.length > 0 ? "可从已有会话的工作区中选择，也可以直接输入新路径。" : "输入团队会话的工作区路径；团队会话将在此目录启动。"}
                  </div>
                </div>

                <div style={styles.field}>
                  <label style={styles.fieldLabel} htmlFor="sessionDae-team-lead">Lead Agent <span style={styles.required}>*</span></label>
                  {agents.length > 0 ? (
                    <select
                      id="sessionDae-team-lead"
                      aria-label="lead agent"
                      style={styles.select}
                      value={lead_select}
                      disabled={creating}
                      onChange={(e) => {
                        const v = e.target.value;
                        set_lead_select(v);
                        if (v !== "__custom__") set_lead_custom("");
                        if (form_error) set_form_error("");
                      }}
                    >
                      <option value="">选择 lead agent…</option>
                      {agents.map((a) => (
                        <option key={a.name} value={a.name}>
                          {a.name}{a.description ? ` — ${a.description}` : ""}
                        </option>
                      ))}
                      <option value="__custom__">自定义输入…</option>
                    </select>
                  ) : null}
                  {show_custom_lead ? (
                    <input
                      aria-label="lead agent 自定义"
                      style={styles.inputMono}
                      value={lead_custom}
                      placeholder={agents.length > 0 ? "输入 agent 名称" : "输入 lead agent 名称（如 lead-agent）"}
                      disabled={creating}
                      onChange={(e) => { set_lead_custom(e.target.value); if (form_error) set_form_error(""); }}
                    />
                  ) : null}
                  <div style={styles.fieldHint}>
                    {agents.length > 0
                      ? `来自 /api/agents 的 agent 定义（当前 ${agents.length} 个）；选择「自定义输入…」可填写列表外的名称。`
                      : "未发现 agent 定义（~/.claude/agents/<name>.md 或工作区 .claude/agents/），可直接输入 lead agent 名称。"}
                  </div>
                </div>

                <div style={styles.field}>
                  <span style={styles.fieldLabel}>成员（可空，多选）</span>
                  {agents.length > 0 ? (
                    <div style={styles.memberList} role="group" aria-label="成员列表">
                      {agents.map((a) => {
                        const lead_name = show_custom_lead ? lead_custom.trim() : lead_select;
                        const is_lead = a.name === lead_name;
                        return (
                          <label key={a.name} style={{ ...styles.memberOption, opacity: is_lead ? 0.55 : 1 }} title={a.description || a.name}>
                            <input
                              type="checkbox"
                              aria-label={`member ${a.name}`}
                              checked={!!member_checks[a.name]}
                              disabled={creating || is_lead}
                              onChange={(e) => set_member_checks((m) => ({ ...m, [a.name]: e.target.checked }))}
                            />
                            {a.name}{is_lead ? "（lead）" : ""}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={styles.fieldHint}>暂无 agent 定义可选；创建团队时成员列表将为空（之后可在团队会话中由 lead 使用 SpawnTeammate 添加成员）。</div>
                  )}
                </div>

                {form_error && (
                  <div style={{ ...styles.box, ...styles.errBox }} role="alert" aria-label="创建团队错误">{form_error}</div>
                )}

                <div style={styles.actions}>
                  <button
                    type="submit"
                    className="sessionDae-btn sessionDae-btn--primary"
                    style={styles.primaryBtn}
                    disabled={creating}
                  >
                    {creating ? "创建中…" : "创建团队"}
                  </button>
                  <button
                    type="button"
                    className="sessionDae-btn sessionDae-btn--ghost"
                    style={styles.secondaryBtn}
                    disabled={creating}
                    onClick={() => { ResetForm_(); set_form_error(""); set_success(""); }}
                  >
                    重置
                  </button>
                  {creating ? <span style={styles.fieldHint}>已发送 team-create，等待服务端创建团队并拉起会话…</span> : null}
                </div>
              </form>
            </div>

            <div style={styles.section}>
              <div style={styles.sectionLabel}>Active 团队（{active_teams.length}）</div>
              {active_teams.length === 0 ? (
                <div style={styles.empty} aria-label="团队空状态">
                  暂无进行中的团队。填写上方表单创建第一个团队；也可以在普通会话中输入 <span style={styles.mono}>/&lt;团队名&gt; &lt;prompt&gt;</span> 向团队派发任务。
                </div>
              ) : (
                <div style={styles.teamList}>
                  {active_teams.map((team) => {
                    const members = Array.isArray(team.member_sessions) ? team.member_sessions : [];
                    const lead_name = MemberName_(team, team.lead_agent_id);
                    const candidates = members.filter((m) => m && m.agent_id && m.agent_id !== team.lead_agent_id);
                    const is_reassign_open = expanded_reassign === team.id;
                    const is_confirm_dissolve = confirm_dissolve === team.id;
                    const is_reassign_busy = busy === `reassign:${team.id}`;
                    const is_dissolve_busy = busy === `dissolve:${team.id}`;
                    return (
                      <div key={team.id} style={styles.teamCard} data-team-id={team.id} data-team-name={team.name || ""}>
                        <div style={styles.teamHead}>
                          <span style={styles.teamName}>{team.name || team.id}</span>
                          <span style={styles.badge}>进行中</span>
                          {typeof team.max_members === "number" ? (
                            <span style={styles.badge}>成员上限 {team.max_members}</span>
                          ) : null}
                        </div>
                        <div style={styles.teamMeta}>
                          Lead：<strong>{lead_name}</strong>
                          {team.workspace ? <> · 工作区：<span style={styles.mono}>{team.workspace}</span></> : null}
                        </div>
                        <div style={styles.chips} aria-label={`团队成员 ${team.name || team.id}`}>
                          {members.length === 0 ? <span style={styles.teamMeta}>暂无成员</span> : members.map((m, idx) => {
                            const is_lead = m.agent_id === team.lead_agent_id;
                            return (
                              <span key={m.agent_id || m.session_id || idx} style={is_lead ? styles.chipLead : styles.chip} title={m.agent_id || ""}>
                                {m.agent_name || m.agent_id || "unknown"}{is_lead ? " · lead" : ""}
                              </span>
                            );
                          })}
                        </div>
                        <div style={styles.teamActions}>
                          <button
                            type="button"
                            className="sessionDae-btn sessionDae-btn--ghost"
                            style={styles.smallBtn}
                            aria-label={`查看团队 ${team.name || team.id}`}
                            onClick={() => HandleView_(team)}
                          >
                            查看团队
                          </button>
                          <button
                            type="button"
                            className="sessionDae-btn sessionDae-btn--ghost"
                            style={styles.smallBtn}
                            aria-label={`更换 lead ${team.name || team.id}`}
                            disabled={is_reassign_busy || is_dissolve_busy}
                            onClick={() => HandleRevealReassign_(team)}
                          >
                            更换 Lead
                          </button>
                          <button
                            type="button"
                            className="sessionDae-btn sessionDae-btn--danger"
                            style={styles.smallBtn}
                            aria-label={`解散团队 ${team.name || team.id}`}
                            disabled={is_reassign_busy || is_dissolve_busy}
                            onClick={() => {
                              set_expanded_reassign("");
                              set_team_errors((m) => { const n = { ...m }; delete n[team.id]; return n; });
                              set_confirm_dissolve((cur) => (cur === team.id ? "" : team.id));
                            }}
                          >
                            解散
                          </button>
                        </div>

                        {is_reassign_open && (
                          <div style={styles.inlinePanel}>
                            {candidates.length === 0 ? (
                              <span style={styles.fieldHint}>团队中没有其他成员可设为 lead。</span>
                            ) : (
                              <>
                                <select
                                  aria-label={`选择新 lead ${team.name || team.id}`}
                                  style={styles.select}
                                  value={reassign_to[team.id] || ""}
                                  disabled={is_reassign_busy}
                                  onChange={(e) => set_reassign_to((m) => ({ ...m, [team.id]: e.target.value }))}
                                >
                                  <option value="">选择新 lead…</option>
                                  {candidates.map((m) => (
                                    <option key={m.agent_id} value={m.agent_id || ""}>
                                      {m.agent_name || m.agent_id}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="sessionDae-btn sessionDae-btn--primary"
                                  style={styles.smallBtn}
                                  aria-label={`确认更换 lead ${team.name || team.id}`}
                                  disabled={is_reassign_busy || !reassign_to[team.id]}
                                  onClick={() => void HandleReassign_(team)}
                                >
                                  {is_reassign_busy ? "更换中…" : "确认更换"}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="sessionDae-btn sessionDae-btn--ghost"
                              style={styles.smallBtn}
                              disabled={is_reassign_busy}
                              onClick={() => set_expanded_reassign("")}
                            >
                              取消
                            </button>
                          </div>
                        )}

                        {is_confirm_dissolve && (
                          <div style={styles.inlinePanel} role="group" aria-label={`确认解散 ${team.name || team.id}`}>
                            <span style={styles.fieldHint}>确认解散团队「{team.name || team.id}」？成员会话将被停止，任务列表保留在磁盘。</span>
                            <button
                              type="button"
                              className="sessionDae-btn sessionDae-btn--danger"
                              style={styles.smallBtn}
                              aria-label={`确认解散团队 ${team.name || team.id}`}
                              disabled={is_dissolve_busy}
                              onClick={() => void HandleDissolve_(team)}
                            >
                              {is_dissolve_busy ? "解散中…" : "确认解散"}
                            </button>
                            <button
                              type="button"
                              className="sessionDae-btn sessionDae-btn--ghost"
                              style={styles.smallBtn}
                              disabled={is_dissolve_busy}
                              onClick={() => set_confirm_dissolve("")}
                            >
                              取消
                            </button>
                          </div>
                        )}

                        {team_errors[team.id] && (
                          <div style={{ ...styles.box, ...styles.errBox }} role="alert" aria-label={`团队错误 ${team.name || team.id}`}>
                            {team_errors[team.id]}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export default TeamLauncher;
