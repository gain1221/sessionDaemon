// sessionDae/client/src/features/auth/LocalConfigPanel.tsx
//
// 本地配置面板（手写 TypeScript/TSX，本地模式）：
//   - 应用自有配置文件默认 ~/.sessiondae/.sedae-config.yaml（可用 SESSIONDAE_CONFIG 覆盖），
//     启动与运行都只读这份文件，不再自动读取 ~/.claude/settings.json；
//   - 配置文件不存在/无效时（gate 登录门），展示三种配置方式：
//       读取 Claude 配置 / 读取 Codex 配置 / 手动填写 URL 与 API Key；
//     导入与手动保存都会写入自有 .sedae-config.yaml（YAML），Claude/Codex 原文件只读不改；
//   - 配置有效时展示文件路径、来源、网关地址、脱敏密钥、模型与状态；
//     可重新检测（POST /api/auth/local/login）、更换配置方式、查看配置示例；
//   - 监听服务端 `local-config-changed` 广播（经 WS 分发层转发的 window 事件）自动刷新。
//
// 视觉：全部复用现有设计令牌（tokens.css 的 --surface/--bg/--line/--ink/--muted/--soft/--blue）
// 与现有组件类（sessionDae-btn / sessionDae-chip），随 data-theme 五套主题切换，不引入新配色体系。

import * as React from "react";
import type {
  AuthStatusPayload,
  LocalConfigErrorCode,
  LocalLoginResponse,
  ModelInfo,
} from "../../protocol/types.ts";

export type LocalConfigPanelVariant = "gate" | "panel";

export interface LocalConfigPanelProps {
  /** gate：全屏登录门（配置缺失/无效时）；panel：应用内弹层/按钮触发的面板。 */
  variant?: LocalConfigPanelVariant;
  /** 应用成功后回调（默认刷新页面以重新进入）。 */
  on_applied?: () => void;
}

type ConfigureView = "overview" | "choose" | "manual";
type ImportSource = "claude" | "codex";

const SOURCE_LABEL: Record<string, string> = {
  manual: "手动填写",
  claude: "读取 Claude 配置",
  codex: "读取 Codex 配置",
};

const ERROR_HINTS: Partial<Record<LocalConfigErrorCode, string>> = {
  LOCAL_CONFIG_MISSING:
    "未找到本地配置文件。请选择一种方式完成首次配置：读取 Claude 配置、读取 Codex 配置，或手动填写网关地址与 API Key。",
  LOCAL_CONFIG_INVALID:
    "本地配置文件格式不正确（不是合法 YAML/JSON，或 base_url 不是 http/https 地址）。请重新选择配置方式，或修正 .sedae-config.yaml 后点击「重新检测」。",
  LOCAL_CONFIG_MISSING_BASE_URL:
    "本地配置缺少 base_url。请重新填写网关地址，例如 https://api.deepseek.com/anthropic。",
  LOCAL_CONFIG_MISSING_API_KEY:
    "本地配置缺少 api_key。请填写 API Key，或选择从 Claude / Codex 配置导入。",
};

const EXAMPLE_SNIPPET = `version: 1
source: manual
base_url: https://api.deepseek.com/anthropic
api_key: sk-…
model: deepseek-v4-flash
models:
  - deepseek-v4-flash`;

/** 读取本地模式认证状态（/api/auth/status）。 */
export async function FetchAuthStatus_(): Promise<AuthStatusPayload | null> {
  try {
    const resp = await fetch("/api/auth/status", { cache: "no-store" });
    if (!resp.ok) return null;
    const body = await resp.json();
    return body && typeof body === "object" ? (body as AuthStatusPayload) : null;
  } catch {
    return null;
  }
}

/** 读取本地模式模型列表（/api/relay/canon/models；失败时返回空）。 */
export async function FetchModelsSnapshot_(): Promise<{ models: ModelInfo[]; source: string }> {
  try {
    const resp = await fetch("/api/relay/canon/models", { cache: "no-store" });
    const body = await resp.json().catch(() => null);
    if (body && Array.isArray(body.models)) {
      return { models: body.models as ModelInfo[], source: String(body.source || "") };
    }
  } catch { /* ignore */ }
  return { models: [], source: "" };
}

async function PostJsonConfig_(path: string, payload: Record<string, unknown>): Promise<LocalLoginResponse> {
  try {
    const resp = await fetch(path, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await resp.json().catch(() => null);
    if (body && typeof body === "object") return body as LocalLoginResponse;
    return { ok: false, code: `HTTP_${resp.status}`, message: `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, code: "NETWORK", message: err instanceof Error ? err.message : String(err) };
  }
}

/** 重新读取并应用本地 .sedae-config.yaml（POST /api/auth/local/login）。 */
export async function ApplyLocalConfig_(): Promise<LocalLoginResponse> {
  try {
    const resp = await fetch("/api/auth/local/login", { method: "POST", cache: "no-store" });
    const body = await resp.json().catch(() => null);
    if (body && typeof body === "object") return body as LocalLoginResponse;
    return { ok: false, code: `HTTP_${resp.status}`, message: `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, code: "NETWORK", message: err instanceof Error ? err.message : String(err) };
  }
}

/** 从 Claude / Codex 配置导入一次并写入自有 .sedae-config.yaml（POST /api/config/import）。 */
export async function ImportLocalConfig_(source: ImportSource): Promise<LocalLoginResponse> {
  return PostJsonConfig_("/api/config/import", { source });
}

/** 手动填写网关地址与 API Key，写入自有 .sedae-config.yaml（POST /api/config/save）。 */
export async function SaveLocalConfig_(input: { base_url: string; api_key: string; model?: string }): Promise<LocalLoginResponse> {
  return PostJsonConfig_("/api/config/save", input);
}

// 次要文字统一用比 --muted 更深的墨色（与主题表面做 82% 混色，五套主题都保持足够对比度）。
const SECONDARY_INK = "color-mix(in srgb, var(--ink) 82%, var(--surface))";
const MONO_FONT = '"Menlo","Monaco","Cascadia Code","Courier New",monospace';

const styles: Record<string, React.CSSProperties> = {
  card: {
    background: "var(--surface)",
    color: "var(--ink)",
    border: "1px solid var(--line)",
    borderRadius: 16,
    padding: "22px 24px",
    width: 580,
    maxWidth: "calc(100vw - 32px)",
    maxHeight: "calc(100vh - 32px)",
    overflowY: "auto",
    boxShadow: "0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)",
    font: '14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
  },
  header: { display: "flex", alignItems: "center", gap: 10, marginBottom: 4 },
  title: { fontSize: 17, fontWeight: 600, color: "var(--ink)" },
  badge: {
    fontSize: 11,
    fontWeight: 500,
    padding: "1px 8px",
    borderRadius: 999,
    border: "1px solid var(--line)",
    color: SECONDARY_INK,
    background: "var(--soft)",
  },
  subtitle: { color: SECONDARY_INK, fontSize: 13, marginBottom: 14 },
  rows: { borderTop: "1px solid var(--line)" },
  row: { display: "flex", gap: 12, padding: "8px 0", borderBottom: "1px solid var(--line)", alignItems: "flex-start" },
  label: { width: 88, flex: "none", color: SECONDARY_INK, fontSize: 12.5, fontWeight: 500, paddingTop: 1 },
  value: {
    flex: 1,
    minWidth: 0,
    wordBreak: "break-all" as const,
    fontFamily: MONO_FONT,
    fontSize: 12.5,
  },
  mono: { fontFamily: MONO_FONT, fontSize: 12.5 },
  chips: { display: "flex", flexWrap: "wrap" as const, gap: 6 },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    padding: "1px 9px",
    borderRadius: 999,
    border: "1px solid var(--line)",
    background: "var(--soft)",
    color: "var(--ink)",
    fontSize: 12,
  },
  box: {
    marginTop: 12,
    padding: "10px 12px",
    borderRadius: 10,
    border: "1px solid var(--line)",
    background: "var(--soft)",
    color: "var(--ink)",
    fontSize: 13,
  },
  boxTitle: { fontWeight: 600, marginBottom: 4 },
  pre: {
    marginTop: 8,
    padding: 10,
    borderRadius: 8,
    background: "var(--surface)",
    border: "1px solid var(--line)",
    fontSize: 12,
    overflowX: "auto" as const,
    whiteSpace: "pre" as const,
    fontFamily: MONO_FONT,
  },
  actions: { display: "flex", alignItems: "center", gap: 10, marginTop: 16, flexWrap: "wrap" as const },
  primaryBtn: {
    padding: "6px 14px",
    borderRadius: 999,
    background: "var(--sessionDae-btn-bg)",
    border: "1px solid var(--sessionDae-btn-border)",
    color: "var(--sessionDae-btn-ink)",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
  },
  secondaryBtn: {
    padding: "6px 14px",
    borderRadius: 999,
    background: "transparent",
    border: "1px solid var(--line)",
    color: "var(--ink)",
    fontSize: 13,
    cursor: "pointer",
  },
  smallBtn: {
    padding: "3px 10px",
    borderRadius: 999,
    background: "transparent",
    border: "1px solid var(--line)",
    color: "var(--ink)",
    fontSize: 12,
    cursor: "pointer",
    flex: "none",
  },
  ok: { color: "var(--green)", fontSize: 12.5 },
  err: { color: "var(--red, #cf222e)", fontSize: 12.5 },
  muted: { color: SECONDARY_INK, fontSize: 12 },
  sectionLabel: { color: SECONDARY_INK, fontSize: 12.5, fontWeight: 600, marginTop: 14, marginBottom: 8 },
  choiceList: { display: "flex", flexDirection: "column" as const, gap: 10 },
  choiceCard: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    width: "100%",
    textAlign: "left" as const,
    padding: "12px 14px",
    borderRadius: 12,
    border: "1px solid var(--line)",
    background: "var(--soft)",
    color: "var(--ink)",
    cursor: "pointer",
    font: "inherit",
    transition: "border-color 120ms ease, background 120ms ease",
  },
  choiceIcon: {
    flex: "none",
    width: 30,
    height: 30,
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--surface)",
    color: SECONDARY_INK,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 14,
    fontWeight: 600,
  },
  choiceBody: { flex: 1, minWidth: 0 },
  choiceTitle: { fontSize: 13.5, fontWeight: 600, color: "var(--ink)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" as const },
  choiceDesc: { display: "block", fontSize: 12.5, color: SECONDARY_INK, marginTop: 2, lineHeight: 1.5 },
  choicePath: { display: "block", fontFamily: MONO_FONT, fontSize: 11.5, color: SECONDARY_INK, marginTop: 4, wordBreak: "break-all" as const },
  pill: {
    fontSize: 11,
    fontWeight: 500,
    padding: "0 7px",
    borderRadius: 999,
    border: "1px solid var(--line)",
    color: SECONDARY_INK,
    background: "var(--surface)",
  },
  form: { display: "flex", flexDirection: "column" as const, gap: 12, marginTop: 14 },
  field: { display: "flex", flexDirection: "column" as const, gap: 5 },
  fieldLabel: { fontSize: 12.5, fontWeight: 600, color: "var(--ink)" },
  fieldHint: { fontSize: 12, color: SECONDARY_INK },
  inputRow: { display: "flex", gap: 8, alignItems: "center" },
  input: {
    flex: 1,
    minWidth: 0,
    padding: "7px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--bg)",
    color: "var(--ink)",
    fontSize: 13,
    fontFamily: "inherit",
    outline: "none",
  },
  inputMono: {
    flex: 1,
    minWidth: 0,
    padding: "7px 10px",
    borderRadius: 8,
    border: "1px solid var(--line)",
    background: "var(--bg)",
    color: "var(--ink)",
    fontSize: 12.5,
    fontFamily: MONO_FONT,
    outline: "none",
  },
};

/** 本地配置面板组件。 */
export function LocalConfigPanel({ variant = "panel", on_applied }: LocalConfigPanelProps) {
  const [status, setStatus] = React.useState<AuthStatusPayload | null>(null);
  const [models, setModels] = React.useState<ModelInfo[]>([]);
  const [modelsSource, setModelsSource] = React.useState("");
  const [busy, setBusy] = React.useState<string>("");
  const [feedback, setFeedback] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showExample, setShowExample] = React.useState(false);
  const [view, setView] = React.useState<ConfigureView>("overview");
  const [hovered, setHovered] = React.useState<string>("");
  const [baseUrl, setBaseUrl] = React.useState("");
  const [apiKey, setApiKey] = React.useState("");
  const [model, setModel] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);

  const refresh = React.useCallback(async () => {
    const [st, md] = await Promise.all([FetchAuthStatus_(), FetchModelsSnapshot_()]);
    if (st) setStatus(st);
    setModels(md.models);
    setModelsSource(md.source);
    return st;
  }, []);

  React.useEffect(() => {
    void refresh();
    const onChanged = () => { void refresh(); };
    window.addEventListener("sessionDae:local-config-changed", onChanged);
    return () => window.removeEventListener("sessionDae:local-config-changed", onChanged);
  }, [refresh]);

  const configOk = status?.config_ok === true || status?.logged_in === true;
  const errorCode = (status?.config_error || null) as LocalConfigErrorCode | null;
  const configPath = status?.config_path || ".sedae-config.yaml";
  const baseUrlValue = status?.local_base_url || "";
  const keyAlias = status?.key_alias || "";
  const sourceValue = status?.config_source || "";
  const configModel = status?.config_model || "";
  const importSources = status?.import_sources || null;

  // 首次进入（gate 且配置未生效）时自动展示配置方式选择；配置生效后回到概览。
  React.useEffect(() => {
    if (variant === "gate" && status !== null && !configOk) {
      setView((prev) => (prev === "manual" ? "manual" : "choose"));
    }
  }, [variant, status, configOk]);

  const finishApplied = async (result: LocalLoginResponse, okText: string) => {
    setFeedback({
      kind: "ok",
      text: result.token_invalid
        ? "配置已保存，但网关拒绝了密钥，请检查 API Key 是否正确；模型列表已回退为配置文件中的模型。"
        : okText,
    });
    await refresh();
    if (on_applied) on_applied();
    else window.location.reload();
  };

  const apply = async () => {
    if (busy) return;
    setBusy("apply");
    setFeedback(null);
    const result = await ApplyLocalConfig_();
    setBusy("");
    if (result.ok) {
      await finishApplied(result, "已重新读取并应用本地配置。");
      return;
    }
    const code = (result.code || "LOCAL_CONFIG_MISSING") as LocalConfigErrorCode;
    setFeedback({ kind: "err", text: result.message || ERROR_HINTS[code] || "应用失败，请检查配置文件。" });
    await refresh();
  };

  const doImport = async (source: ImportSource) => {
    if (busy) return;
    setBusy(`import:${source}`);
    setFeedback(null);
    const result = await ImportLocalConfig_(source);
    setBusy("");
    if (result.ok) {
      const label = source === "claude" ? "Claude 配置" : "Codex 配置";
      await finishApplied(result, `已从 ${label} 导入并写入本地配置文件。`);
      return;
    }
    setFeedback({ kind: "err", text: result.message || "读取配置失败，请检查对应配置文件，或改为手动填写。" });
    await refresh();
  };

  const doSave = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const url = baseUrl.trim();
    const key = apiKey.trim();
    if (!url) {
      setFeedback({ kind: "err", text: "请填写网关地址（Base URL）。" });
      return;
    }
    if (!key) {
      setFeedback({ kind: "err", text: "请填写 API Key。" });
      return;
    }
    setBusy("save");
    setFeedback(null);
    const result = await SaveLocalConfig_({ base_url: url, api_key: key, model: model.trim() });
    setBusy("");
    if (result.ok) {
      setApiKey("");
      await finishApplied(result, "已保存本地配置文件并生效。");
      return;
    }
    const code = (result.code || "") as LocalConfigErrorCode;
    setFeedback({ kind: "err", text: result.message || ERROR_HINTS[code] || "保存失败，请检查填写内容。" });
    await refresh();
  };

  const choiceCardStyle = (id: string): React.CSSProperties => ({
    ...styles.choiceCard,
    ...(hovered === id && !busy
      ? { borderColor: "var(--accent-line)", background: "var(--accent-bg)" }
      : {}),
  });

  const titleText = "本地配置";
  const badgeText = variant === "gate"
    ? (configOk ? "本地模式" : "首次配置")
    : "自动生效";

  const feedbackBox = feedback && (
    <div style={{ ...styles.box, ...(feedback.kind === "ok" ? styles.ok : styles.err) }} role="status">
      {feedback.text}
    </div>
  );

  // ---------- 手动填写 URL 与 API Key ----------
  if (view === "manual") {
    return (
      <div style={styles.card} role="region" aria-label="本地配置">
        <div style={styles.header}>
          <span style={styles.title}>{titleText}</span>
          <span style={styles.badge}>{badgeText}</span>
        </div>
        <div style={styles.subtitle}>
          填写网关地址与 API Key，保存后会写入应用自有配置文件 <span style={styles.mono}>{configPath}</span>。
          无需飞书登录或 relay 服务。
        </div>
        <form style={styles.form} onSubmit={(e) => void doSave(e)}>
          <div style={styles.field}>
            <label style={styles.fieldLabel} htmlFor="sessionDae-local-base-url">网关地址 Base URL <span style={styles.err}>*</span></label>
            <input
              id="sessionDae-local-base-url"
              style={styles.inputMono}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.deepseek.com/anthropic"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              disabled={!!busy}
            />
            <div style={styles.fieldHint}>支持 http/https，例如 Anthropic 兼容网关地址（不要以 /v1 结尾也可以）。</div>
          </div>
          <div style={styles.field}>
            <label style={styles.fieldLabel} htmlFor="sessionDae-local-api-key">API Key <span style={styles.err}>*</span></label>
            <div style={styles.inputRow}>
              <input
                id="sessionDae-local-api-key"
                style={styles.inputMono}
                type={showKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-…"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                disabled={!!busy}
              />
              <button type="button" className="sessionDae-btn" style={styles.smallBtn} onClick={() => setShowKey((v) => !v)}>
                {showKey ? "隐藏" : "显示"}
              </button>
            </div>
            <div style={styles.fieldHint}>密钥只保存在本机配置文件中（权限 0600），界面仅显示脱敏值。</div>
          </div>
          <div style={styles.field}>
            <label style={styles.fieldLabel} htmlFor="sessionDae-local-model">默认模型（可选）</label>
            <input
              id="sessionDae-local-model"
              style={styles.inputMono}
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="例如 deepseek-v4-flash"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={!!busy}
            />
            <div style={styles.fieldHint}>留空时使用网关 /v1/models 返回的模型列表。</div>
          </div>
          {feedbackBox}
          <div style={styles.actions}>
            <button type="submit" className="sessionDae-btn" style={styles.primaryBtn} disabled={!!busy}>
              {busy === "save" ? "正在保存…" : "保存并启用"}
            </button>
            <button type="button" className="sessionDae-btn" style={styles.secondaryBtn} disabled={!!busy} onClick={() => { setFeedback(null); setView("choose"); }}>
              返回选择方式
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ---------- 选择配置方式（配置缺失/无效，或主动更换） ----------
  if (view === "choose") {
    const claudePath = importSources?.claude?.path || "~/.claude/settings.json";
    const codexPath = importSources?.codex?.path || "~/.codex/config.toml";
    const claudeAvailable = importSources?.claude?.available;
    const codexAvailable = importSources?.codex?.available;
    return (
      <div style={styles.card} role="region" aria-label="本地配置">
        <div style={styles.header}>
          <span style={styles.title}>{titleText}</span>
          <span style={styles.badge}>{badgeText}</span>
        </div>
        <div style={styles.subtitle}>
          {configOk
            ? "选择一种新的方式更新本地配置；原有配置会在成功后被覆盖。"
            : (<>未找到可用的本地配置文件 <span style={styles.mono}>{configPath}</span>。请选择一种方式完成配置，结果会保存到这份文件。</>)}
        </div>

        {!configOk && errorCode && (
          <div style={styles.box} role="alert">
            <div style={styles.boxTitle}>需要完成配置</div>
            <div>{ERROR_HINTS[errorCode] || "请选择一种方式完成配置。"}</div>
          </div>
        )}

        {/* 导入/保存反馈紧跟在上方（不要放列表底部，小屏会被裁到可视区外看不到） */}
        {feedbackBox}

        <div style={styles.sectionLabel}>选择配置方式</div>
        <div style={styles.choiceList}>
          <button
            type="button"
            className="sessionDae-btn"
            style={choiceCardStyle("claude")}
            disabled={!!busy}
            onMouseEnter={() => setHovered("claude")}
            onMouseLeave={() => setHovered("")}
            onClick={() => void doImport("claude")}
          >
            <span style={styles.choiceIcon}>C</span>
            <span style={styles.choiceBody}>
              <span style={styles.choiceTitle}>
                读取 Claude 配置
                <span style={styles.pill}>{claudeAvailable === false ? "未检测到文件" : claudeAvailable === true ? "已检测到" : "只读导入"}</span>
                {busy === "import:claude" && <span style={styles.muted}>正在读取…</span>}
              </span>
              <span style={styles.choiceDesc}>读取 Claude Code 的网关地址、密钥与模型，一次性导入到本地配置文件；不会修改 Claude 配置本身。</span>
              <span style={styles.choicePath}>{claudePath}</span>
            </span>
          </button>

          <button
            type="button"
            className="sessionDae-btn"
            style={choiceCardStyle("codex")}
            disabled={!!busy}
            onMouseEnter={() => setHovered("codex")}
            onMouseLeave={() => setHovered("")}
            onClick={() => void doImport("codex")}
          >
            <span style={styles.choiceIcon}>X</span>
            <span style={styles.choiceBody}>
              <span style={styles.choiceTitle}>
                读取 Codex 配置
                <span style={styles.pill}>{codexAvailable === false ? "未检测到文件" : codexAvailable === true ? "已检测到" : "只读导入"}</span>
                {busy === "import:codex" && <span style={styles.muted}>正在读取…</span>}
              </span>
              <span style={styles.choiceDesc}>读取 Codex 的 model_providers 配置（base_url、env_key / bearer token 或 auth.json）与默认模型。</span>
              <span style={styles.choicePath}>{codexPath}</span>
            </span>
          </button>

          <button
            type="button"
            className="sessionDae-btn"
            style={choiceCardStyle("manual")}
            disabled={!!busy}
            onMouseEnter={() => setHovered("manual")}
            onMouseLeave={() => setHovered("")}
            onClick={() => { setFeedback(null); setView("manual"); }}
          >
            <span style={styles.choiceIcon}>✎</span>
            <span style={styles.choiceBody}>
              <span style={styles.choiceTitle}>自己填写 URL 和 API Key</span>
              <span style={styles.choiceDesc}>手动输入网关地址、API Key 与可选的默认模型，保存到本地配置文件。</span>
            </span>
          </button>
        </div>

        <div style={styles.actions}>
          <button
            type="button"
            className="sessionDae-btn"
            style={styles.secondaryBtn}
            disabled={!!busy}
            onClick={async () => { setFeedback(null); const st = await refresh(); if (st && (st.config_ok === true || st.logged_in === true)) setView("overview"); }}
          >
            刷新状态
          </button>
          {configOk && (
            <button type="button" className="sessionDae-btn" style={styles.secondaryBtn} disabled={!!busy} onClick={() => { setFeedback(null); setView("overview"); }}>
              返回当前配置
            </button>
          )}
        </div>
      </div>
    );
  }

  // ---------- 已生效配置概览 ----------
  return (
    <div style={styles.card} role="region" aria-label="本地配置">
      <div style={styles.header}>
        <span style={styles.title}>{titleText}</span>
        <span style={styles.badge}>{badgeText}</span>
      </div>
      <div style={styles.subtitle}>
        本地模式使用应用自有配置文件维护网关地址、密钥与模型，不再自动读取 Claude 配置；
        文件变化后自动生效，无需飞书登录或 relay 服务。
      </div>

      <div style={styles.rows}>
        <div style={styles.row}>
          <div style={styles.label}>配置文件</div>
          <div style={styles.value}>{configPath}</div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>配置来源</div>
          <div style={styles.value}>
            {sourceValue
              ? (SOURCE_LABEL[sourceValue] || sourceValue)
              : <span style={styles.muted}>（尚未配置）</span>}
          </div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>状态</div>
          <div style={styles.value}>
            {status === null
              ? <span style={styles.muted}>正在读取…</span>
              : configOk
                ? <span style={styles.ok}>● 已生效</span>
                : <span style={styles.err}>● 未生效{errorCode ? `（${errorCode}）` : ""}</span>}
          </div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>网关地址</div>
          <div style={styles.value}>{baseUrlValue || <span style={styles.muted}>（未配置 base_url）</span>}</div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>密钥</div>
          <div style={styles.value}>{keyAlias || <span style={styles.muted}>（未配置 api_key）</span>}</div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>默认模型</div>
          <div style={styles.value}>{configModel || <span style={styles.muted}>（未指定，使用模型列表）</span>}</div>
        </div>
        <div style={styles.row}>
          <div style={styles.label}>可用模型</div>
          <div style={styles.value}>
            {models.length === 0
              ? <span style={styles.muted}>（暂无可用模型；可在 .sedae-config.yaml 中设置 model，或确认网关 /v1/models 可用）</span>
              : (
                <div style={styles.chips}>
                  {models.map((m) => (
                    <span key={m.id} style={{ ...styles.chip, ...(m.id === configModel ? { borderColor: "var(--accent-line)", background: "var(--accent-bg)" } : {}) }} title={m.id}>
                      {m.display_name || m.id}
                    </span>
                  ))}
                </div>
              )}
            {models.length > 0 && (
              <div style={styles.muted}>
                来源：{modelsSource === "local" ? "网关 /v1/models" : modelsSource === "local-config" || modelsSource === "local-settings" ? "配置文件模型（网关列表不可用）" : modelsSource || "未知"}
              </div>
            )}
          </div>
        </div>
      </div>

      {status !== null && !configOk && (
        <div style={styles.box} role="alert">
          <div style={styles.boxTitle}>需要完成配置</div>
          <div>{errorCode && ERROR_HINTS[errorCode] ? ERROR_HINTS[errorCode] : "请选择读取 Claude 配置、读取 Codex 配置，或手动填写 URL 与 API Key。"}</div>
        </div>
      )}

      {feedbackBox}

      <div style={styles.actions}>
        <button type="button" className="sessionDae-btn" style={styles.primaryBtn} disabled={!!busy} onClick={() => void apply()}>
          {busy === "apply" ? "正在读取…" : "重新检测"}
        </button>
        <button type="button" className="sessionDae-btn" style={styles.secondaryBtn} disabled={!!busy} onClick={() => void refresh()}>
          刷新状态
        </button>
        <button type="button" className="sessionDae-btn" style={styles.secondaryBtn} disabled={!!busy} onClick={() => { setFeedback(null); setView("choose"); }}>
          更换配置方式
        </button>
        <button type="button" className="sessionDae-btn" style={styles.secondaryBtn} onClick={() => setShowExample((v) => !v)}>
          {showExample ? "收起示例" : "查看配置示例"}
        </button>
      </div>
      {variant === "panel" && (
        <div style={{ ...styles.muted, marginTop: 10 }}>修改 .sedae-config.yaml 后会自动热更新，无需重启。</div>
      )}
      {showExample && (
        <pre style={styles.pre}>{EXAMPLE_SNIPPET}</pre>
      )}
    </div>
  );
}

export default LocalConfigPanel;
