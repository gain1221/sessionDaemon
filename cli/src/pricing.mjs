// sessionDae/cli/src/pricing.mjs
//
// 费用估算：模型网关 usage 只返回 token 数；按价目表（pricing.json）换算 USD。
// 可用 SESSIONDAE_PRICING（优先）或 MOCK_CLI_PRICING 传 JSON 覆盖。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_PRICING = {
  default: { input_per_mtok: 0.28, cache_read_per_mtok: 0.028, cache_creation_per_mtok: 0.28, output_per_mtok: 0.42 },
  models: {},
};

const PRICING_URL = new URL("../pricing.json", import.meta.url);

export function LoadPricing_({ file_path = PRICING_URL, env = process.env } = {}) {
  const table = {
    default: { ...DEFAULT_PRICING.default },
    models: {},
  };
  try {
    const parsed = JSON.parse(readFileSync(file_path, "utf8"));
    if (parsed && typeof parsed === "object") {
      if (parsed.default && typeof parsed.default === "object") table.default = { ...table.default, ...parsed.default };
      if (parsed.models && typeof parsed.models === "object") {
        for (const [k, v] of Object.entries(parsed.models)) {
          if (v && typeof v === "object" && !Array.isArray(v)) table.models[k] = { ...v };
        }
      }
    }
  } catch { /* missing/invalid pricing file → defaults */ }

  const override_raw = env?.SESSIONDAE_PRICING || env?.MOCK_CLI_PRICING || "";
  if (override_raw) {
    try {
      const o = JSON.parse(override_raw);
      if (o && typeof o === "object") {
        const def = o.default && typeof o.default === "object" ? o.default : null;
        const models = o.models && typeof o.models === "object" ? o.models : o;
        if (def) table.default = { ...table.default, ...def };
        for (const [k, v] of Object.entries(models)) {
          if (def && k === "default") continue;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            table.models[k] = { ...(table.models[k] || {}), ...v };
          }
        }
      }
    } catch { /* invalid override JSON → ignore */ }
  }
  return table;
}

/** 精确匹配 → 最长前缀匹配 → default。 */
export function ResolveModelPricing_(table, model) {
  const id = String(model || "");
  const models = table?.models || {};
  let hit = models[id];
  if (!hit) {
    let best = "";
    for (const key of Object.keys(models)) {
      if (id.startsWith(key) && key.length > best.length) {
        best = key;
        hit = models[key];
      }
    }
  }
  return { ...DEFAULT_PRICING.default, ...(table?.default || {}), ...(hit || {}) };
}

/** 由一轮真实 usage 计算费用（USD）。 */
export function ComputeTurnCostUsd_(price, usage) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const input = n(usage?.input_tokens);
  const cache_read = n(usage?.cache_read_input_tokens);
  const cache_creation = n(usage?.cache_creation_input_tokens);
  const output = n(usage?.output_tokens);
  return (
    input * n(price.input_per_mtok) +
    cache_read * n(price.cache_read_per_mtok) +
    cache_creation * n(price.cache_creation_per_mtok) +
    output * n(price.output_per_mtok)
  ) / 1e6;
}

export { fileURLToPath };
