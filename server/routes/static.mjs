// web/server/routes/static.mjs
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, extname, resolve, sep } from "node:path";

// CSP frame-ancestors: allow same-origin and the Canon host (same-domain
// reverse-proxy SSO). Relay portal origins are gone with the relay migration.
const FRAME_ANCESTORS = ["'self'", "https://canon.sessiondae.invalid"].join(" ");

const MIME_TYPES = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  // 2026-11-17 公式渲染（spec §4.6）：KaTeX 自托管字体。缺这三项时
  // fallback 到 application/octet-stream，@font-face 只能靠浏览器容错。
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

// 只有文本类才需要 `; charset=utf-8`。二进制（字体/图片/未知）带上它是
// 无意义后缀 —— 旧实现无条件拼接，.png/.ico 一直带着错误的 charset，
// 只是浏览器不校验。字体扩展名让这个既有缺陷第一次有实际后果，故一次收口。
const TEXT_EXTENSIONS = new Set([".html", ".js", ".css", ".json", ".svg"]);

// Hash 产物 /assets/* 可以永久缓存（文件名含内容 hash）；index.html 与
// SPA fallback 必须每次校验，否则部署后旧页面会引用已消失的 chunk。
// 首开性能背景见 docs/superpowers/specs/2026-11-07-webai-first-open-perf-design.md §4A。
const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";
const DOCUMENT_CACHE_CONTROL = "no-cache";

function ContentTypeFor_(file_path) {
  const ext = extname(file_path);
  const content_type = MIME_TYPES[ext] || "application/octet-stream";
  return TEXT_EXTENSIONS.has(ext) ? `${content_type}; charset=utf-8` : content_type;
}

function CacheControlFor_(url_path) {
  return url_path.startsWith("/assets/") ? ASSET_CACHE_CONTROL : DOCUMENT_CACHE_CONTROL;
}

// Weak validator：WAF 可能对响应做 br 压缩，字节一致性不成立；弱 ETag 只用于
// revalidation，足够让浏览器命中 304。
function EtagFor_(stat) {
  return `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
}

// If-None-Match 优先（支持逗号列表 + 弱比较 + `*` 通配）；无该头时退回
// If-Modified-Since（HTTP-date 秒级粒度）。
function IsNotModified_(req, etag, stat) {
  const headers = req?.headers;
  if (!headers || typeof headers !== "object") return false;
  const inm = headers["if-none-match"] ?? headers["If-None-Match"];
  if (typeof inm === "string" && inm.length > 0) {
    // RFC 7232 §3.2: `*` matches any current representation.
    if (inm.trim() === "*") return true;
    const target = etag.replace(/^W\//, "");
    for (const raw of inm.split(",")) {
      if (raw.trim().replace(/^W\//, "") === target) return true;
    }
    return false;
  }
  const ims = headers["if-modified-since"] ?? headers["If-Modified-Since"];
  if (typeof ims === "string" && ims.length > 0) {
    const since_ms = Date.parse(ims);
    if (!Number.isNaN(since_ms)) {
      return Math.floor(stat.mtimeMs / 1000) * 1000 <= since_ms;
    }
  }
  return false;
}

function SendFile_(req, res, file_path, url_path) {
  let stat;
  try {
    stat = statSync(file_path);
  } catch {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end("Internal Server Error");
    return;
  }

  const etag = EtagFor_(stat);
  const cache_control = CacheControlFor_(url_path);
  const last_modified = stat.mtime.toUTCString();

  if (IsNotModified_(req, etag, stat)) {
    // 304 只回校验头，不带 body / Content-Length。
    res.writeHead(304, {
      "Cache-Control": cache_control,
      "ETag": etag,
      "Last-Modified": last_modified,
    });
    res.end();
    return;
  }

  res.writeHead(200, {
    "Content-Type": ContentTypeFor_(file_path),
    "Content-Security-Policy": `frame-ancestors ${FRAME_ANCESTORS}`,
    "Cache-Control": cache_control,
    "ETag": etag,
    "Last-Modified": last_modified,
    "Content-Length": String(stat.size),
  });
  const stream = createReadStream(file_path);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end("Internal Server Error");
  });
  stream.pipe(res);
}

export function ServeStatic(ctx, req, res) {
  const url_path = req.pathname;
  const client_dist = ctx.config.client_dist;

  let file_path = join(client_dist, url_path === "/" ? "index.html" : url_path);

  // Path traversal guard — ensure resolved path stays within client_dist.
  const resolved = resolve(file_path);
  const dist_root = resolve(client_dist);
  if (!resolved.startsWith(dist_root + sep) && resolved !== dist_root) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  file_path = resolved;

  // Try to serve static file from dist (streamed to avoid blocking event loop).
  if (existsSync(file_path)) {
    SendFile_(req, res, file_path, url_path);
    return;
  }

  // Asset-miss hard 404(2026-10-29 旧 tab 懒加载 chunk 失效修复):vite 把
  // 全部 hash 制品放在 /assets/ 下,这里的 miss 只可能是「重装后旧 tab 引用
  // 已消失的 chunk」。拿 index.html(200 text/html)冒充 JS 会让浏览器模块
  // 加载器抛 MIME 错且用户只见「上传中断」无从自愈,还把 miss 伪装成 200
  // 让服务端日志永远看不到(观测盲)。SPA fallback 只保留给导航路径。
  if (url_path.startsWith("/assets/")) {
    console.warn(`[static] asset miss 404: ${url_path}`);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  // SPA fallback — serve index.html for non-file routes.
  const index_path = join(client_dist, "index.html");
  if (existsSync(index_path)) {
    SendFile_(req, res, index_path, url_path);
    return;
  }

  // No dist built yet — show dev mode message.
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `frame-ancestors ${FRAME_ANCESTORS}`,
  });
  res.end(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>sessionDae</title></head>
<body style="background:#0d1117;color:#e6edf3;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
<div style="text-align:center">
<h2>sessionDae — Dev Mode</h2>
<p>Frontend dev server: <a href="http://localhost:5173" style="color:#58a6ff">http://localhost:5173</a></p>
<p style="color:#8b949e">Run <code>cd web/client &amp;&amp; npx vite</code> to start the Vite dev server.</p>
</div></body></html>`);
}