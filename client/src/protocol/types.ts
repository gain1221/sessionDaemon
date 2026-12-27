// sessionDae/client/src/protocol/types.ts
//
// 消息载荷与核心数据结构的 TypeScript 类型（手写，带注释）。
// 字段来源：sessionDae/server/protocol.mjs、ws/*.mjs、services/*.mjs 的构造与校验逻辑，
// 以及前端模块中对应的解构用法。src/modules/** 内部实现使用宽松类型，
// 本文件是协议边界上的权威契约。

/** 会话运行状态（session.status）。 */
export type SessionStatus = "idle" | "running" | "error" | "stopped" | "suspended" | string;

/** 会话的模型/推理参数（创建会话时提交，可在会话内切换）。 */
export interface SessionFeatures {
  model: string;
  thinking: string;
  effort: string;
  provider: string;
  bypass_permissions?: boolean;
}

/** 会话记录（sessions.json 的行的网络投影，字段按需扩展）。 */
export interface SessionRecord {
  id: string;
  name: string;
  workspace: string;
  status: SessionStatus;
  features: SessionFeatures;
  created_at?: number;
  last_active_at?: number;
  pid?: number | null;
  agents?: number;
  bg?: number;
  cli_backend_id?: "sessionDae" | "pi" | string;
  parent_session_id?: string | null;
  dispatch_meta?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/** 模型条目（/api/relay/canon/models 与 provider 列表）。 */
export interface ModelInfo {
  id: string;
  display_name?: string;
  provider?: string;
  /** 仅 relay/bifrost 来源携带（推理强度决策用）。 */
  reasoning?: boolean;
  tags?: string[];
}

/** 供应商条目（provider-list 消息只带 id/name；模型由 /api/relay/canon/models 拉取）。 */
export interface ProviderInfo {
  id: string;
  name: string;
}

/** server-hello：连接建立后服务端首个消息。 */
export interface ServerHelloMessage {
  type: "server-hello";
  version: string;
  hostname?: string;
  cli_backend_caps?: { sessionDae?: { bubble?: boolean; raw_version?: string }; pi?: { bubble?: boolean } } | null;
  build_id?: string | null;
  workspace_files?: boolean;
  side_sessions?: boolean;
  local_open?: boolean;
  session_filter?: boolean;
  wake_on_send?: boolean;
  node_legacy?: boolean;
  dek_pending?: boolean;
}

/** provider-list：供应商列表变化（模型变化见 /api/relay/canon/models）。 */
export interface ProviderListMessage {
  type: "provider-list";
  providers: ProviderInfo[];
}

/** local-config-changed：本地配置文件（.sedae-config.yaml）热更新成功后的增量广播（本地模式）。 */
export interface LocalConfigChangedMessage {
  type: "local-config-changed";
  ok: boolean;
  /** 当前生效的网关地址（已去尾斜杠）。 */
  base_url: string | null;
  /** 脱敏密钥，如 `sk-7…c14c`；绝不包含完整密钥。 */
  key_alias: string;
  /** 配置来源：manual | claude | codex。 */
  source?: "manual" | "claude" | "codex" | string;
  /** 模型列表来源：gateway（{base_url}/v1/models）或回退的配置字段合成。 */
  models_source: "local" | "local-config" | "local-settings" | string;
  config_error: string | null;
  changed_at: number;
}

/** 本地配置错误码（与 server/services/local-config.mjs 一致）。 */
export type LocalConfigErrorCode =
  | "LOCAL_CONFIG_MISSING"
  | "LOCAL_CONFIG_INVALID"
  | "LOCAL_CONFIG_MISSING_BASE_URL"
  | "LOCAL_CONFIG_MISSING_API_KEY"
  | "LOCAL_CONFIG_WRITE_FAILED"
  | "CLAUDE_CONFIG_MISSING"
  | "CLAUDE_CONFIG_INVALID"
  | "CLAUDE_CONFIG_MISSING_BASE_URL"
  | "CODEX_CONFIG_MISSING"
  | "CODEX_CONFIG_INVALID"
  | "CODEX_CONFIG_MISSING_BASE_URL"
  | "CODEX_CONFIG_MISSING_API_KEY"
  | "IMPORT_UNKNOWN_SOURCE"
  | "NOT_LOCAL_MODE"
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE";

/** 首次配置页面的导入来源可用性（只检查文件是否存在，不含密钥）。 */
export interface LocalImportSourceInfo {
  available: boolean;
  path: string | null;
}

/** GET /api/auth/status 的响应（本地模式形状；relay 模式字段见 routes/auth-api.mjs）。 */
export interface AuthStatusPayload {
  authed: boolean;
  logged_in?: boolean;
  provider?: "local" | "relay" | string;
  /** 登录/配置模式（本地模式为 "local"）。 */
  mode?: "local" | "key" | "relay" | "portal" | string;
  /** 认证模式（增量字段）：local = 使用应用自有 .sedae-config.yaml。 */
  auth_mode?: "local" | "relay";
  claimed?: boolean;
  instance?: InstanceIdentity | null;
  /** 本地模式增量字段 */
  local_base_url?: string | null;
  config_path?: string | null;
  config_ok?: boolean;
  config_error?: LocalConfigErrorCode | string | null;
  /** 配置来源：manual | claude | codex。 */
  config_source?: "manual" | "claude" | "codex" | string | null;
  /** 配置中的默认模型（.sedae-config.yaml 的 model 字段）。 */
  config_model?: string | null;
  /** 可用的导入来源（读取 Claude / Codex 配置）。 */
  import_sources?: {
    claude?: LocalImportSourceInfo;
    codex?: LocalImportSourceInfo;
  } | null;
  key_alias?: string;
  models_count?: number;
  local_token_required?: boolean;
  key_login_preauth?: boolean;
  user_email?: string;
  user_name?: string;
  user_avatar_url?: string;
  federation_enabled?: boolean;
}

/** /api/instance 的实例身份（登录前可见，仅披露非敏感信息）。 */
export interface InstanceIdentity {
  os_user: string;
  hostname: string | null;
  machine_id_prefix: string | null;
  version: string | null;
}

/**
 * POST /api/auth/local/login、/api/config/save、/api/config/import 的响应
 * （本地模式：不要求网关验证成功才返回）。
 */
export interface LocalLoginResponse {
  ok: boolean;
  mode?: "local";
  source?: "manual" | "claude" | "codex" | string;
  base_url?: string;
  key_alias?: string;
  models?: ModelInfo[];
  models_source?: "local" | "local-config" | "local-settings" | string;
  token_invalid?: boolean;
  config_path?: string | null;
  /** 导入来源文件路径（import 接口）。 */
  source_path?: string | null;
  code?: LocalConfigErrorCode | string;
  message?: string;
}

/** 结构化事件（OSC 9997 经服务端 wire encoder 增强后的记录；常用类型）。 */
export interface StructuredEventRecord {
  id: string;
  session_id: string;
  turn: string;
  time: number;
  seq: number;
  type:
    | "user_message"
    | "assistant_message"
    | "tool_call"
    | "tool_result"
    | "status_change"
    | "task_started"
    | "task_progress"
    | "task_notification"
    | "param_change"
    | "error"
    | "system"
    | "tui_dialog"
    | "task_end"
    | "todo_update"
    | "queue_state"
    | string;
  message_id?: string;
  status?: "streaming" | "complete" | string;
  agent_id?: string;
  agent_type?: string;
  parent_agent_id?: string;
  content?: Record<string, any>;
  metadata?: Record<string, any> & { source?: "claude_cli" | string; truncated?: boolean };
}

/** structured-event：按 16ms 批次下发的结构化事件。 */
export interface StructuredEventMessage {
  type: "structured-event";
  session_id: string;
  events: StructuredEventRecord[];
}

/** status：会话状态/Tab 统计的节流广播（字段按需扩展）。 */
export interface StatusMessage {
  type: "status";
  session_id: string;
  status: SessionStatus;
  context_tokens?: number;
  context_limit?: number;
  cost_usd?: number;
  bg?: number;
  agents?: number;
  pending_dialog?: { request_id: string | null; kind: string | null; opened_at: number } | null;
  pending_schedules?: unknown[];
  [key: string]: unknown;
}

/** session-list：连接时下发 / 会话增删改时广播的全量列表。 */
export interface SessionListMessage {
  type: "session-list";
  sessions: SessionRecord[];
  [key: string]: unknown;
}

/** session-status-snapshot：重连时下发的权威状态快照（bg/agents/status）。 */
export interface SessionStatusSnapshotMessage {
  type: "session-status-snapshot";
  sessions?: SessionRecord[];
  [key: string]: unknown;
}

/** ui-prefs-snapshot / ui-prefs-changed。 */
export interface UiPrefsMessage {
  type: "ui-prefs-snapshot" | "ui-prefs-changed";
  prefs: Record<string, any>;
}

/** error：服务端错误提示。 */
export interface ErrorMessage {
  type: "error";
  code?: string;
  message?: string;
  session_id?: string;
  submission_id?: string;
  text?: string;
  limit?: number;
}

/** 其余 S→C 消息的最小通用形状（细分见各功能模块）。 */
export interface GenericServerMessage {
  type: string;
  [key: string]: unknown;
}

/** 客户端 → 服务端消息（常用类型）。 */
export interface InputMessage { type: "input"; session_id?: string; data: string }
export interface InputSubmitMessage { type: "input-submit"; session_id?: string; text: string; submission_id?: string }
export interface ResizeMessage { type: "resize"; session_id?: string; cols: number; rows: number }
export interface SessionCreateMessage {
  type: "session-create";
  name?: string;
  workspace?: string;
  features?: Partial<SessionFeatures>;
  side_parent_id?: string;
  side_request_id?: string;
  [key: string]: unknown;
}
export interface SessionIdMessage { type: string; session_id?: string; [key: string]: unknown }
export interface DialogRespondMessage {
  type: "dialog-respond";
  session_id?: string;
  request_id: string;
  response: Record<string, any>;
}
export interface InterruptMessage {
  type: "interrupt";
  session_id?: string;
  intent_id?: string;
  run_owner?: string;
  run_id?: string;
  key?: "esc" | "ctrl_c" | "button" | string;
  budget_ms?: number;
  [key: string]: unknown;
}
export interface ClientInterestsMessage { type: "client-interests"; sessions: string[] }
export interface UiPrefsUpdateMessage { type: "ui-prefs-update"; patch: Record<string, any> }
export interface GenericClientMessage { type: string; [key: string]: unknown }

export type ClientMessage =
  | InputMessage
  | InputSubmitMessage
  | ResizeMessage
  | SessionCreateMessage
  | DialogRespondMessage
  | InterruptMessage
  | ClientInterestsMessage
  | UiPrefsUpdateMessage
  | SessionIdMessage
  | GenericClientMessage;

export type ServerMessage =
  | ServerHelloMessage
  | ProviderListMessage
  | LocalConfigChangedMessage
  | StructuredEventMessage
  | StatusMessage
  | SessionListMessage
  | SessionStatusSnapshotMessage
  | UiPrefsMessage
  | ErrorMessage
  | GenericServerMessage;

/** 穷尽检查辅助：在 switch 的 default 分支调用，遗漏分支时编译期报错。 */
export function AssertNever_(value: never, context = "value"): never {
  throw new Error(`Unexpected ${context}: ${JSON.stringify(value)}`);
}
