// sessionDae/client/src/modules/transcript/part-5.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：transcript — 对话渲染：气泡/终端双模式、结构化事件折叠、Markdown/代码/公式、工具调用卡片、最小地图与运行统计。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as jsxRuntime from "react/jsx-runtime";
import { Icon } from "../icons/part-1.ts";
import { Helper_1275_aX } from "../shared/part-4.ts";
import { PrimaryRgb3 } from "../shared/part-5.ts";

// ── FunctionDeclaration · Input16
export function Input16(e) {
  let t = e.mobile ? {
    ...PrimaryRgb3.select,
    ...PrimaryRgb3.select_mobile
  } : PrimaryRgb3.select;
  return jsxRuntime.jsxs(`div`, {
    style: PrimaryRgb3.card,
    "data-advanced-section": !0,
    children: [jsxRuntime.jsxs(`button`, {
      type: `button`,
      style: PrimaryRgb3.head,
      onClick: e.on_toggle,
      "aria-expanded": e.open,
      "data-advanced-toggle": !0,
      children: [jsxRuntime.jsx(Icon, {
        name: e.open ? `chevron-down` : `chevron-right`,
        size: 14
      }), jsxRuntime.jsx(`span`, {
        style: PrimaryRgb3.title,
        children: `高级选项`
      }), jsxRuntime.jsx(`span`, {
        style: PrimaryRgb3.summary,
        title: e.summary,
        "data-advanced-summary": !0,
        children: e.summary
      })]
    }), e.open && jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb3.body,
      "data-advanced-body": !0,
      children: [jsxRuntime.jsxs(`div`, {
        children: [jsxRuntime.jsx(`label`, {
          style: PrimaryRgb3.label,
          children: `CLI 后端`
        }), jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb3.backend_row,
          children: [jsxRuntime.jsx(`button`, {
            type: `button`,
            onClick: () => e.on_change_backend(`sessionDae`),
            style: {
              ...PrimaryRgb3.backend_btn,
              ...(e.cli_backend_id === `sessionDae` ? PrimaryRgb3.backend_active : {})
            },
            children: `sessionDae (Claude Code)`
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            onClick: () => e.on_change_backend(`pi`),
            disabled: !e.pi_bubble_supported,
            title: `pi 版本未达 0.79.12 或服务端未探测到 pi`,
            style: {
              ...PrimaryRgb3.backend_btn,
              ...(e.cli_backend_id === `pi` ? PrimaryRgb3.backend_active : {}),
              ...(e.pi_bubble_supported ? {} : PrimaryRgb3.backend_disabled)
            },
            children: `pi agent`
          })]
        }), e.cli_backend_id === `pi` && jsxRuntime.jsx(`span`, {
          style: PrimaryRgb3.hint,
          children: `pi 会话暂不支持 Agent / Bypass 选择；气泡渲染需 pi ≥ 0.79.12。`
        })]
      }), e.cli_backend_id === `sessionDae` && (e.agents.length > 0 || e.workspace_fetch_error || e.cache_missing) && jsxRuntime.jsxs(`div`, {
        children: [jsxRuntime.jsx(`label`, {
          style: PrimaryRgb3.label,
          children: `Agent（可选）`
        }), e.agents.length > 0 && jsxRuntime.jsxs(`select`, {
          style: t,
          className: `sessionDae-select`,
          value: e.selected_agent,
          onChange: t => {
            let n = t.target.value;
            if (!n) {
              e.on_change_agent(``);
              return;
            }
            let r = e.agents.find(e => e.name === n);
            e.on_change_agent(n, r);
          },
          children: [jsxRuntime.jsx(`option`, {
            value: ``,
            children: `不使用 Agent（普通会话）`
          }), e.agents.map(e => jsxRuntime.jsxs(`option`, {
            value: e.name,
            children: [e.name, e.description ? ` — ${e.description}` : ``]
          }, e.name))]
        }), e.workspace_fetch_error && jsxRuntime.jsx(`div`, {
          style: PrimaryRgb3.error_text,
          children: `项目 Agent 加载失败`
        }), e.cache_missing && jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb3.warning_text,
          children: [`⚠ `, e.selected_agent, `（当前 workspace 未找到，但已缓存，可创建）`]
        })]
      }), e.providers.length > 1 && jsxRuntime.jsxs(`div`, {
        children: [jsxRuntime.jsx(`label`, {
          style: PrimaryRgb3.label,
          children: `API 供应商`
        }), jsxRuntime.jsx(`select`, {
          style: t,
          className: `sessionDae-select`,
          value: e.provider_id,
          onChange: t => e.on_change_provider(t.target.value),
          children: e.providers.map(e => jsxRuntime.jsx(`option`, {
            value: e.id,
            children: e.name
          }, e.id))
        })]
      }), jsxRuntime.jsxs(`div`, {
        children: [jsxRuntime.jsx(`label`, {
          style: PrimaryRgb3.label,
          children: `思考`
        }), jsxRuntime.jsxs(`select`, {
          style: t,
          className: `sessionDae-select`,
          value: e.thinking,
          onChange: t => e.on_change_thinking(t.target.value),
          children: [jsxRuntime.jsx(`option`, {
            value: `enabled`,
            children: `enabled`
          }), jsxRuntime.jsx(`option`, {
            value: `adaptive`,
            children: `adaptive`
          }), jsxRuntime.jsx(`option`, {
            value: `disabled`,
            children: `disabled`
          })]
        })]
      }), e.cli_backend_id === `sessionDae` && jsxRuntime.jsxs(`label`, {
        style: PrimaryRgb3.checkbox_label,
        children: [jsxRuntime.jsx(`input`, {
          type: `checkbox`,
          checked: e.bypass,
          onChange: t => e.on_change_bypass(t.target.checked)
        }), `Bypass 权限`]
      }), e.last_agent_error && jsxRuntime.jsx(`div`, {
        style: PrimaryRgb3.agent_error,
        "data-agent-error": !0,
        children: Helper_1275_aX(e.last_agent_error.code, e.last_agent_error.agent_name, e.last_agent_error.fallback_message)
      }), e.session_data_root && jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb3.data_path,
        children: [`会话数据（当前服务器）：`, e.session_data_root]
      })]
    })]
  });
}
