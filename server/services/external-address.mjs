// web/server/services/external-address.mjs
//
// 对外访问地址（目标架构 5.8 规则 5）。容器里的实例监听 8890，浏览器实际访问的是
// 「宿主机地址:映射端口」。SESSIONDAE_EXTERNAL_ADDRESS 让日志和安装器显示后者。
//
// 只用于显示：不改变监听地址，不参与任何鉴权判定。值不合法时当作未配置并告警，
// 一个显示用的设置不能让服务起不来。

/** @returns {string|null} 规范化后的 URL；未配置或不合法时为 null。 */
export function ParseExternalAddress_(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const with_scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url;
  try {
    url = new URL(with_scheme);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname === "" || url.username !== "" || url.password !== "") return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  return url.origin;
}

/** 同上；配置了但不合法时告警，让操作者知道自己的配置没有生效。 */
export function ParseExternalAddressOrWarn_(raw, warn = console.warn) {
  const parsed = ParseExternalAddress_(raw);
  if (parsed === null && typeof raw === "string" && raw.trim() !== "") {
    warn(`SESSIONDAE_EXTERNAL_ADDRESS is not a valid address (expected host:port); ignoring: ${JSON.stringify(raw)}`);
  }
  return parsed;
}
