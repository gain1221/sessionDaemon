// web/server/history-cli.mjs
//
// CLI entrypoint: sessionDae logs
//
// 把某个用户（或全员）的 AI 会话历史从 history-api 导出到本地目录。
// 对接 POST /v1/history/export 的流式分块导出 + manifest 完整性校验。
//
// 身份 = 本机 relay device token（~/.sessionDae/relay-device.json），
// 原样转发给服务端；服务端反调 relay 校验。
//
// 退出码（脚本契约）：
//   0 — 成功
//   1 — 其他错误（参数非法 / 网络错误 / 服务端 5xx）
//   2 — 未登录（缺少或无法读取 relay 凭证）
//   3 — 无权限（不在白名单）
//   4 — 限流或排队满
//   5 — NOT_COVERED（窗口含未导入日期）
//   6 — 需要确认但未确认
//   7 — 完整性校验失败（服务端 failed 或本地复核不符）
//
// Usage: sessionDae logs [--email <addr> [...]] --start YYYY-MM-DD --end YYYY-MM-DD
//                         --out-dir <dir> [--raw] [--yes] [--concat] [--all-users]

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { RelayDeviceCredentialStore } from "./services/relay-device-credential-store.mjs";

const TAG = "sessionDae logs";
const DEFAULT_ENDPOINT = "https://valuescan.sessiondae.invalid";
const POLL_INTERVAL_MS = 2000;
const MAX_PART_FAILURES = 5;
// 控制面（状态/manifest）瞬时故障重试：网络错误、5xx、429 指数退避，
// 2s 起步、单次封顶 60s，连续失败 MAX_CONTROL_RETRIES 次（累计约 10 分钟）才放弃。
const MAX_CONTROL_RETRIES = 12;
const CONTROL_BACKOFF_BASE_MS = 2000;
const CONTROL_BACKOFF_CAP_MS = 60000;

// ── USAGE_TEXT ──

export const USAGE_TEXT = `Usage: sessionDae logs --email <addr> [--email <addr> ...] --start YYYY-MM-DD --end YYYY-MM-DD
                         --out-dir <dir> [--raw] [--yes] [--concat] [--all-users]

导出 AI 会话历史到本地目录（最长 31 天，全员模式最长 7 天）。

参数：
  --email <addr>       要导出谁的历史，可重复（最多 10 人）；缺省 = 自己
  --start YYYY-MM-DD   起始日期（含，北京日期）
  --end   YYYY-MM-DD   结束日期（含，北京日期），与 start 最多相差 30 天
  --out-dir <dir>      输出目录（必填，不存在则创建，权限 0700）
  --raw                输出 JSONL 格式；缺省为 Markdown transcript
  --yes                超过估算确认线时不交互确认
  --concat             额外生成 all.md（或 all.jsonl）拼接全量
  --all-users          管理员模式：导出窗口内所有人的记录（与 --email 互斥）
  --help               显示本帮助

退出码：0 成功 · 1 其他错误 · 2 未登录 · 3 无权限 · 4 限流/排队满
       5 NOT_COVERED · 6 需确认未确认 · 7 完整性校验失败`;

// ── ParseArgs_ ──

/**
 * 解析命令行参数。新接口删除了旧参数（--level / --page-size / --all / --json /
 * --out / --include-dept / --full），不保留别名。
 *
 * @param {string[]} argv
 * @returns {{kind:'run', emails:string[], start:string, end:string,
 *            outDir:string, raw:boolean, yes:boolean, concat:boolean,
 *            allUsers:boolean}
 *          |{kind:'help'}
 *          |{kind:'error', message:string}}
 */
export function ParseArgs_(argv = []) {
  const opts = {
    kind: /** @type {'run'} */ ("run"),
    emails: /** @type {string[]} */ ([]),
    start: "",
    end: "",
    outDir: "",
    raw: false,
    yes: false,
    concat: false,
    allUsers: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
      case "help":
        return { kind: "help" };
      case "--email":
        opts.emails.push(String(argv[++i] ?? "").trim());
        break;
      case "--start":
        opts.start = String(argv[++i] ?? "").trim();
        break;
      case "--end":
        opts.end = String(argv[++i] ?? "").trim();
        break;
      case "--out-dir":
        opts.outDir = String(argv[++i] ?? "").trim();
        break;
      case "--raw":
        opts.raw = true;
        break;
      case "--yes":
        opts.yes = true;
        break;
      case "--concat":
        opts.concat = true;
        break;
      case "--all-users":
        opts.allUsers = true;
        break;
      default:
        return { kind: "error", message: `未知参数 '${arg}'` };
    }
  }

  // --all-users 与 --email 互斥
  if (opts.allUsers && opts.emails.length > 0) {
    return { kind: "error", message: "--all-users 与 --email 不能同时使用" };
  }
  if (opts.emails.length > 10) {
    return { kind: "error", message: "--email 最多指定 10 人" };
  }

  // 日期格式
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.start)) {
    return { kind: "error", message: "--start 必须是 YYYY-MM-DD" };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.end)) {
    return { kind: "error", message: "--end 必须是 YYYY-MM-DD" };
  }

  // 日期解析（两端都用 T00:00:00+08:00，用差值算日历天数）
  const startMs = Date.parse(opts.start + "T00:00:00+08:00");
  const endMs = Date.parse(opts.end + "T00:00:00+08:00");
  if (isNaN(startMs) || isNaN(endMs)) {
    return { kind: "error", message: "--start / --end 日期不合法" };
  }
  if (endMs < startMs) {
    return { kind: "error", message: "--end 必须在 --start 之后" };
  }
  const daySpan = Math.ceil((endMs - startMs) / 86400000) + 1;
  const maxDays = opts.allUsers ? 7 : 31;
  if (daySpan > maxDays) {
    return {
      kind: "error",
      message: `窗口最长 ${maxDays} 天，当前 ${daySpan} 天`,
    };
  }

  // out-dir 必填
  if (!opts.outDir) {
    return { kind: "error", message: "--out-dir 是必填参数" };
  }

  return opts;
}

// ── ReadCredential_ ──

/**
 * 读取本机 relay device token。
 * @param {string|null} homeDir
 * @returns {string|null}
 */
export function ReadCredential_(homeDir) {
  try {
    const store = new RelayDeviceCredentialStore(homeDir);
    const result = store.Read();
    if (!result || result.ok !== true) return null;
    return typeof result.token === "string" && result.token ? result.token : null;
  } catch {
    return null;
  }
}

// ── 指纹（与 CH groupBitXor / Python int.from_bytes 一致） ──

/**
 * 计算单个请求的指纹：sha256(id + "|" + 毫秒时间戳十进制) 前 8 字节
 * 按小端解释为 UInt64（BigInt）。
 *
 * 样例：id='abc'、ts=2026-11-30T10:00:00.123Z → 11247332654734594539
 *
 * @param {string} id - 请求 ID
 * @param {number} timestampMs - 毫秒级 Unix 时间戳
 * @returns {bigint}
 */
export function ComputeRequestFingerprint_(id, timestampMs) {
  const input = `${id}|${timestampMs}`;
  const hash = createHash("sha256").update(input).digest();
  // 前 8 字节按小端解释为 UInt64
  let val = 0n;
  for (let i = 7; i >= 0; i -= 1) {
    val = (val << 8n) | BigInt(hash[i]);
  }
  return val;
}

/**
 * 请求集合的 XOR 聚合指纹。
 * @param {Array<{id:string, timestampMs:number}>} items
 * @returns {string} 十进制 BigInt 字符串
 */
export function ComputeFingerprintXor_(items) {
  let result = 0n;
  for (const item of items) {
    result ^= ComputeRequestFingerprint_(item.id, item.timestampMs);
  }
  return result.toString();
}

// ── ReadJson_（控制面响应：zstd 包装 JSON，兼容明文 JSON） ──

/**
 * 读取控制面响应体。服务端约定 202/状态/manifest/错误一律 application/zstd
 * 包装 JSON；为容错也接受明文 JSON。解析失败抛错，不静默吞掉。
 * @param {Response} resp
 * @returns {Promise<any>}
 */
export async function ReadJson_(resp) {
  const buf = Buffer.from(await resp.arrayBuffer());
  const ctype = String(resp.headers?.get?.("content-type") || "");
  const isZstd = ctype.includes("zstd") ||
    (buf.length >= 4 && buf.readUInt32LE(0) === 0xfd2fb528);
  const raw = isZstd ? zlib.zstdDecompressSync(buf) : buf;
  return JSON.parse(raw.toString("utf8"));
}

// ── FetchControlWithRetry_（控制面 GET 瞬时故障退避重试） ──

/**
 * 控制面 GET：网络错误 / 5xx / 429 视为瞬时故障，指数退避重试；
 * 其余非 2xx（401/403/404/425 等）立即返回给调用方处理。
 * 重试耗尽抛错（调用方以退出码 1 结束，已下载块保留可续传）。
 * @param {Function} fetchImpl
 * @param {string} url
 * @param {object} init
 * @param {(ms:number)=>Promise<void>} sleep
 * @param {(msg:string)=>void} printErr
 * @param {string} what - 日志用的请求描述
 * @returns {Promise<Response>}
 */
export async function FetchControlWithRetry_(fetchImpl, url, init, sleep, printErr, what) {
  let lastError = "";
  for (let attempt = 0; attempt <= MAX_CONTROL_RETRIES; attempt += 1) {
    if (attempt > 0) {
      const delay = Math.min(CONTROL_BACKOFF_BASE_MS * 2 ** (attempt - 1), CONTROL_BACKOFF_CAP_MS);
      printErr(`${TAG}: ${what}${lastError}，${Math.round(delay / 1000)}s 后重试（${attempt}/${MAX_CONTROL_RETRIES}）`);
      await sleep(delay);
    }
    let resp;
    try {
      resp = await fetchImpl(url, init);
    } catch (err) {
      lastError = `失败: ${err?.message || err}`;
      continue;
    }
    if (resp.status >= 500 || resp.status === 429) {
      lastError = ` HTTP ${resp.status}`;
      continue;
    }
    return resp;
  }
  throw new Error(`${what}连续 ${MAX_CONTROL_RETRIES + 1} 次失败（最后一次${lastError}）`);
}

// ── ExitCodeFor_ ──

/**
 * HTTP 状态码 + 错误码 → 退出码映射。
 * @param {number} status
 * @param {string} code
 * @returns {number}
 */
export function ExitCodeFor_(status, code) {
  if (code === "UNAUTHENTICATED") return 2;
  if (code === "NOT_ALLOWLISTED" || code === "VK_NOT_FOUND" || code === "VK_AMBIGUOUS") return 3;
  if (code === "RATE_LIMITED" || code === "QUEUE_FULL") return 4;
  if (code === "NOT_COVERED") return 5;
  if (code === "NEEDS_CONFIRM") return 6;
  if (status === 401) return 2;
  if (status === 403) return 3;
  if (status === 429) return 4;
  if (status === 422) return 5;
  return 1;
}

// ── DownloadPart_（流式下载，内存不持有整块） ──

/**
 * 流式下载一个已封块：经 zlib.createZstdDecompress() 解压写入 .tmp，
 * 同时算压缩数据的 sha256，校验通过后 rename 为正式文件。
 * 全程流式传递，内存里不保留整块数据。
 *
 * @param {Function} fetchImpl - fetch 实现
 * @param {string} url - 下载 URL
 * @param {string} token - Bearer token
 * @param {string} tmpPath - .tmp 路径
 * @param {string} finalPath - 正式文件路径
 * @param {string} expectedSha256 - 期望的 sha256 hex
 * @returns {Promise<string>} 实际 sha256 hex（校验通过时返回）
 */
export async function DownloadPart_(
  fetchImpl, url, token, tmpPath, finalPath, expectedSha256,
) {
  const resp = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} downloading part`);
  }

  const hasher = createHash("sha256");
  const decompressor = zlib.createZstdDecompress();
  const writeStream = createWriteStream(tmpPath);

  // Transform: 透传数据同时喂 hasher（hash 的是压缩字节 = HTTP 响应体原文）
  const hashTap = new Transform({
    transform(chunk, _encoding, callback) {
      hasher.update(chunk);
      this.push(chunk);
      callback();
    },
  });

  const nodeReadable = Readable.fromWeb(resp.body);

  try {
    await pipeline(nodeReadable, hashTap, decompressor, writeStream);
  } catch (err) {
    try { await unlink(tmpPath); } catch { /* 清理最佳出力 */ }
    throw new Error(`下载失败: ${err?.message || err}`);
  }

  const actualSha256 = hasher.digest("hex");
  if (actualSha256 !== expectedSha256) {
    try { await unlink(tmpPath); } catch { /* 清理最佳出力 */ }
    throw new Error(
      `SHA256 校验失败: 期望 ${expectedSha256}，实际 ${actualSha256}`,
    );
  }

  await rename(tmpPath, finalPath);
  return actualSha256;
}

// ── 块内容解析 ──

/**
 * 把一条机读请求记录规整为复核项；字段缺失或非法时抛错（不跳过）。
 * @param {any} rec
 * @param {string} where
 * @returns {{id:string, timestampMs:number, status:string, reason:string}}
 */
function NormalizeRequestRecord_(rec, where) {
  const id = rec?.id;
  const tsMs = rec?.ts_ms;
  const status = rec?.status;
  if (typeof id !== "string" || !id) throw new Error(`${where}: 缺少 id`);
  if (!Number.isSafeInteger(tsMs)) throw new Error(`${where}: 缺少或非法 ts_ms`);
  if (status !== "full" && status !== "no_body") {
    throw new Error(`${where}: 非法 status '${status}'`);
  }
  const reason = status === "no_body" ? String(rec.reason || "") : "";
  if (status === "no_body" && !reason) throw new Error(`${where}: no_body 缺少 reason`);
  return { id, timestampMs: tsMs, status, reason };
}

/**
 * 解析 raw 格式块（JSONL）：每个非空行是一个请求，必须含 id / ts_ms / status
 * （no_body 时含 reason）。任何一行无法解析即抛错——复核不允许跳过行。
 * @param {string} content
 * @returns {Array<{id:string, timestampMs:number, status:string, reason:string}>}
 */
export function ParseRawBlock_(content) {
  const requests = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let rec;
    try {
      rec = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`第 ${i + 1} 行 JSON 解析失败: ${err?.message || err}`);
    }
    requests.push(NormalizeRequestRecord_(rec, `第 ${i + 1} 行`));
  }
  return requests;
}

const TRANSCRIPT_MARKER_PREFIX = "<!-- req ";
const TRANSCRIPT_MARKER_SUFFIX = " -->";

/**
 * 解析 transcript 块：每个请求前有一行机读标记
 * `<!-- req {"id":…,"ts_ms":…,"status":"full|no_body","reason":…} -->`。
 * 标记行格式非法即抛错。
 * @param {string} content
 * @returns {Array<{id:string, timestampMs:number, status:string, reason:string}>}
 */
export function ParseTranscriptBlock_(content) {
  const requests = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith(TRANSCRIPT_MARKER_PREFIX)) continue;
    if (!line.endsWith(TRANSCRIPT_MARKER_SUFFIX)) {
      throw new Error(`第 ${i + 1} 行请求标记不完整`);
    }
    const body = line.slice(TRANSCRIPT_MARKER_PREFIX.length, -TRANSCRIPT_MARKER_SUFFIX.length);
    let rec;
    try {
      rec = JSON.parse(body);
    } catch (err) {
      throw new Error(`第 ${i + 1} 行请求标记解析失败: ${err?.message || err}`);
    }
    requests.push(NormalizeRequestRecord_(rec, `第 ${i + 1} 行`));
  }
  return requests;
}

/**
 * 毫秒时间戳 → 北京自然日 YYYY-MM-DD（与 manifest days[].day 一致）。
 * @param {number} tsMs
 * @returns {string}
 */
export function BeijingDay_(tsMs) {
  return new Date(tsMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// ── VerifyManifest_ ──

/**
 * 本地完整性复核：按块内实际请求逐 vkey、逐天复算 count 与指纹，
 * 要求 full + no_body == expected 且指纹一致。
 *
 * @param {object} manifest - 服务端 manifest
 * @param {string} outDir - 输出目录
 * @param {boolean} isRaw - 是否 raw 格式
 * @param {(path:string)=>Promise<string>} [readFileImpl]
 * @returns {Promise<{passed:boolean, errors:string[],
 *   summaries:Array<{vkey:string, expected:number, delivered:number,
 *     full:number, noBody:Record<string,number>,
 *     fingerprintLocal:string, fingerprintManifest:string}>}>}
 */
export async function VerifyManifest_(manifest, outDir, isRaw, readFileImpl) {
  const readF = readFileImpl || ((p) => readFile(p, "utf-8"));
  const errors = [];

  // 按 vkey → part n 映射
  /** @type {Record<string, number[]>} */
  const vkeyPartMap = {};
  for (const part of manifest.parts || []) {
    const vk = part.vkey || "_unknown_";
    (vkeyPartMap[vk] ||= []).push(part.n);
  }

  const perVkey = manifest.per_vkey || {};
  const summaries = [];

  for (const [vkey, vkeyInfo] of Object.entries(perVkey)) {
    const expected = Number(vkeyInfo.expected ?? 0);
    const partNums = (vkeyPartMap[vkey] || []).slice().sort((a, b) => a - b);
    /** @type {Array<{id:string, timestampMs:number, status:string, reason:string}>} */
    const localItems = [];
    /** @type {Record<string, number>} */
    const noBodyCounts = {};

    // 读取该 vkey 所有块
    for (const n of partNums) {
      const ext = isRaw ? "jsonl" : "md";
      const p = join(outDir, `part-${String(n).padStart(4, "0")}.${ext}`);
      let content;
      try {
        content = await readF(p);
      } catch {
        errors.push(`vkey=${vkey}: 无法读取块 part-${String(n).padStart(4, "0")}.${ext}`);
        continue;
      }
      let items;
      try {
        items = isRaw ? ParseRawBlock_(content) : ParseTranscriptBlock_(content);
      } catch (err) {
        errors.push(`vkey=${vkey} part-${String(n).padStart(4, "0")}.${ext}: ${err?.message || err}`);
        continue;
      }
      for (const r of items) {
        localItems.push(r);
        if (r.status === "no_body") {
          const reason = r.reason || "unknown";
          noBodyCounts[reason] = (noBodyCounts[reason] || 0) + 1;
        }
      }
    }

    const seenKeys = new Set();
    for (const r of localItems) {
      const k = `${r.id}|${r.timestampMs}`;
      if (seenKeys.has(k)) errors.push(`vkey=${vkey}: 请求重复交付 ${r.id} @${r.timestampMs}`);
      seenKeys.add(k);
    }
    const manifestNoBody = vkeyInfo.no_body || {};
    for (const reason of new Set([...Object.keys(manifestNoBody), ...Object.keys(noBodyCounts)])) {
      if (Number(manifestNoBody[reason] || 0) !== (noBodyCounts[reason] || 0)) {
        errors.push(
          `vkey=${vkey}: no_body(${reason}) 本地 ${noBodyCounts[reason] || 0} != manifest ${manifestNoBody[reason] || 0}`,
        );
      }
    }
    const fullCount = localItems.filter((r) => r.status !== "no_body").length;
    if (Number(vkeyInfo.full ?? NaN) !== fullCount) {
      errors.push(`vkey=${vkey}: full 本地 ${fullCount} != manifest ${vkeyInfo.full}`);
    }
    const delivered = fullCount + Object.values(noBodyCounts).reduce((a, b) => a + b, 0);

    // 逐天复核
    /** @type {Record<string, Array<{id:string, timestampMs:number}>>} */
    const dayMap = {};
    for (const r of localItems) {
      const day = BeijingDay_(r.timestampMs);
      (dayMap[day] ||= []).push({ id: r.id, timestampMs: r.timestampMs });
    }

    const manifestDays = vkeyInfo.days || [];
    for (const dayInfo of manifestDays) {
      const localDayItems = dayMap[dayInfo.day] || [];
      const localCount = localDayItems.length;
      const expectedDay = Number(dayInfo.expected ?? NaN);
      if (Number(dayInfo.delivered ?? NaN) !== expectedDay) {
        errors.push(
          `vkey=${vkey} day=${dayInfo.day}: 服务端 delivered ${dayInfo.delivered} != expected ${dayInfo.expected}`,
        );
      }
      if (localCount !== expectedDay) {
        errors.push(
          `vkey=${vkey} day=${dayInfo.day}: 计数不符（本地 ${localCount}, 服务端 ${expectedDay}）`,
        );
      }
      {
        const localDayFp = ComputeFingerprintXor_(localDayItems);
        const svcDayFp = String(dayInfo.fingerprint ?? "");
        if (localDayFp !== svcDayFp) {
          errors.push(
            `vkey=${vkey} day=${dayInfo.day}: 指纹不符（本地 ${localDayFp}, 服务端 ${svcDayFp.slice(0, 16)}…）`,
          );
        }
      }
    }

    // 本地有但 manifest 无的天
    for (const day of Object.keys(dayMap)) {
      if (!manifestDays.some((d) => d.day === day)) {
        errors.push(
          `vkey=${vkey} day=${day}: 本地有 ${dayMap[day].length} 条但 manifest 未列出该天`,
        );
      }
    }

    // 总数校验
    if (delivered !== expected) {
      errors.push(
        `vkey=${vkey}: ${delivered} != ${expected}（full ${fullCount} + no_body ${
          Object.entries(noBodyCounts).map(([k, v]) => `${k}:${v}`).join(", ") || "0"
        }）`,
      );
    }

    // 整体指纹（仅在逐天无错时检查，因为逐天错必然导致整体错）
    const localFp = ComputeFingerprintXor_(localItems);
    const svcFp = String(vkeyInfo.fingerprint ?? "");
    if (localFp !== svcFp) {
      errors.push(
        `vkey=${vkey}: 整体指纹不符（本地 ${localFp}, 服务端 ${svcFp}）`,
      );
    }

    summaries.push({
      vkey,
      expected,
      delivered,
      full: fullCount,
      noBody: noBodyCounts,
      fingerprintLocal: localFp,
      fingerprintManifest: svcFp,
    });
  }

  for (const part of manifest.parts || []) {
    if (!(part.vkey in perVkey)) errors.push(`块 ${part.n} 的 vkey=${part.vkey} 不在 manifest.per_vkey 中`);
  }
  if (Object.keys(perVkey).length === 0) errors.push("manifest.per_vkey 为空");
  return { passed: errors.length === 0, errors, summaries };
}

// ── GenerateIndex_ ──

/**
 * 生成 INDEX.md：vkey → 按天/按会话汇总。
 * raw 模式可从 JSONL 解析 session_id 做按会话分组；
 * transcript 模式只输出按天和 no_body 汇总。
 *
 * @param {object} manifest
 * @param {string} outDir
 * @param {boolean} isRaw
 * @param {(path:string)=>Promise<string>} [readFileImpl]
 * @returns {Promise<string>}
 */
export async function GenerateIndex_(manifest, outDir, isRaw, readFileImpl) {
  const readF = readFileImpl || ((p) => readFile(p, "utf-8"));
  const lines = [];
  const emails = Array.isArray(manifest.emails) ? manifest.emails : [];
  const window = manifest.window || {};

  lines.push("# 历史导出索引");
  lines.push("");
  lines.push(`- **导出时间**: ${new Date().toISOString().slice(0, 19)}`);
  lines.push(`- **人员**: ${emails.length > 0 ? emails.join(", ") : "(全员)"}`);
  lines.push(`- **窗口**: ${window.start || "?"} ~ ${window.end || "?"}`);
  lines.push(`- **格式**: ${isRaw ? "JSONL (raw)" : "Markdown transcript"}`);
  lines.push(`- **分块大小**: 每块 ≤ 64 MiB 原始（zstd 压缩后约 8–15 MiB）`);
  lines.push("");

  const perVkey = manifest.per_vkey || {};

  // 按 vkey 遍历
  for (const [vkey, vkeyInfo] of Object.entries(perVkey)) {
    lines.push(`## ${vkey}`);
    lines.push("");

    const expected = vkeyInfo.expected ?? 0;
    const full = vkeyInfo.full ?? 0;
    const noBody = vkeyInfo.no_body || {};
    const noBodyTotal = Object.values(noBody).reduce((a, b) => Number(a) + Number(b), 0);

    lines.push("### 摘要");
    lines.push("");
    lines.push("| 指标 | 值 |");
    lines.push("|------|----|");
    lines.push(`| 期望请求数 | ${expected} |`);
    lines.push(`| 完整正文 | ${full} |`);
    for (const [reason, count] of Object.entries(noBody)) {
      lines.push(`| 无正文 (${reason}) | ${count} |`);
    }
    lines.push(`| **实收合计** | **${Number(full) + noBodyTotal}** |`);
    lines.push("");

    // 按天
    if (vkeyInfo.days?.length > 0) {
      lines.push("### 按天");
      lines.push("");
      lines.push("| 日期 | 期望 | 交付 | 指纹（前 16 位） |");
      lines.push("|------|------|------|--------------------|");
      for (const d of vkeyInfo.days) {
        const fpShort = String(d.fingerprint || "").slice(0, 16);
        lines.push(
          `| ${d.day} | ${d.expected ?? "-"} | ${d.delivered ?? "-"} | \`${fpShort}…\` |`,
        );
      }
      lines.push("");
    }

    // 按会话（仅 raw 模式可靠）
    if (isRaw) {
      const partNums = (manifest.parts || [])
        .filter((p) => p.vkey === vkey)
        .map((p) => p.n)
        .sort((a, b) => a - b);

      if (partNums.length > 0) {
        /** @type {Map<string, {models:Set<string>, first:string, last:string, count:number, partN:number}>} */
        const sessions = new Map();

        for (const n of partNums) {
          const p = join(outDir, `part-${String(n).padStart(4, "0")}.jsonl`);
          let content;
          try { content = await readF(p); } catch { continue; }
          for (const line of content.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const req = JSON.parse(trimmed);
              const sid = req.session_id || req.id || "_unknown_";
              const ts = req.timestamp || "";
              const model = req.model || "";
              let entry = sessions.get(sid);
              if (!entry) {
                entry = { models: new Set(), first: ts, last: ts, count: 0, partN: n };
                sessions.set(sid, entry);
              }
              entry.count += 1;
              if (model) entry.models.add(model);
              if (ts && ts < entry.first) entry.first = ts;
              if (ts && ts > entry.last) entry.last = ts;
            } catch { /* skip */ }
          }
        }

        if (sessions.size > 0) {
          lines.push("### 会话");
          lines.push("");
          lines.push("| 会话 ID | 块 | 起 | 止 | 请求数 | 模型 |");
          lines.push("|---------|----|----|----|--------|------|");
          const sorted = [...sessions.entries()]
            .sort((a, b) => a[1].first.localeCompare(b[1].first));
          for (const [sid, s] of sorted) {
            const sidShort = sid.length > 12 ? sid.slice(0, 12) : sid;
            const partName = `part-${String(s.partN).padStart(4, "0")}.jsonl`;
            lines.push(
              `| \`${sidShort}…\` | ${partName} | ${s.first.slice(0, 19)} | ${s.last.slice(0, 19)} | ${s.count} | ${[...s.models].join(", ")} |`,
            );
          }
          lines.push("");
        }
      }
    }
  }

  // gaps
  if (manifest.gaps?.length > 0) {
    lines.push("## 缺失时段 (gaps)");
    lines.push("");
    for (const g of manifest.gaps) {
      lines.push(`- ${g.vkey || "?"}: ${g.from || "?"} ~ ${g.to || "?"} — ${g.reason || "?"}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

// ── FormatSummary_ ──

/**
 * 格式化导出完成摘要。
 * @param {object} manifest
 * @returns {string}
 */
export function FormatSummary_(manifest) {
  const lines = [];
  let totalExpected = 0;
  let totalDelivered = 0;
  let totalNoBody = 0;
  let totalBytes = 0;
  const partCount = (manifest.parts || []).length;

  for (const info of Object.values(manifest.per_vkey || {})) {
    totalExpected += Number(info.expected || 0);
    totalDelivered += Number(info.delivered || 0);
    const nb = info.no_body || {};
    for (const c of Object.values(nb)) totalNoBody += Number(c) || 0;
  }
  for (const part of manifest.parts || []) {
    totalBytes += Number(part.bytes || 0);
  }
  const totalFull = totalDelivered - totalNoBody;

  lines.push("── 导出完成 ──");
  lines.push(`  目录: ${manifest._outDir || "?"}`);
  lines.push(`  人数: ${Object.keys(manifest.per_vkey || {}).length}`);
  lines.push(`  块数: ${partCount}`);
  lines.push(`  请求: ${totalDelivered}/${totalExpected}${totalNoBody > 0 ? `（含无正文 ${totalNoBody}）` : ""}`);
  lines.push(`  大小: ${FormatBytes_(totalBytes)}（压缩）`);
  return lines.join("\n");
}

/**
 * 格式化字节数。
 * @param {number} bytes
 * @returns {string}
 */
export function FormatBytes_(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KiB`;
  return `${n} B`;
}

// ── ConcatParts_ ──

/**
 * 拼接所有块到 all.md / all.jsonl。
 * @param {object} manifest
 * @param {string} outDir
 * @param {boolean} isRaw
 * @param {(path:string)=>Promise<string>} [readFileImpl]
 * @returns {Promise<string>} 生成的文件路径
 */
export async function ConcatParts_(manifest, outDir, isRaw, readFileImpl) {
  const readF = readFileImpl || ((p) => readFile(p, "utf-8"));
  const ext = isRaw ? "jsonl" : "md";
  const allPath = join(outDir, `all.${ext}`);
  const chunks = [];

  const sortedParts = [...(manifest.parts || [])].sort((a, b) => a.n - b.n);
  for (const part of sortedParts) {
    const p = join(outDir, `part-${String(part.n).padStart(4, "0")}.${ext}`);
    try {
      const content = await readF(p);
      chunks.push(content.trimEnd());
    } catch { /* skip */ }
  }

  await writeFile(allPath, chunks.join("\n") + "\n", { mode: 0o600 });
  return allPath;
}

// ── 交互确认 ──

/**
 * TTY 交互确认。
 * @param {string} prompt
 * @returns {Promise<boolean>}
 */
async function ConfirmInteractive_(prompt) {
  const readline = await import("node:readline");
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(prompt, (answer) => {
      rl.close();
      const a = answer.trim().toLowerCase();
      resolve(a === "y" || a === "yes");
    });
  });
}

// ── Main ──

/**
 * 入口函数。所有 deps 可注入以支持测试。
 *
 * @param {string[]} [argv]
 * @param {{
 *   print?:(line:string)=>void, print_err?:(line:string)=>void,
 *   fetch_impl?:Function, home_dir?:string|null, endpoint?:string,
 *   read_credential?:(dir:string|null)=>string|null,
 *   read_file_impl?:(path:string)=>Promise<string>,
 *   write_file_impl?:(path:string,text:string)=>Promise<void>,
 *   isTTY?:boolean, sleep?:(ms:number)=>Promise<void>,
 *   confirm_fn?:()=>Promise<boolean>,
 * }} [deps]
 * @returns {Promise<number>} exit code
 */
export async function Main(argv = process.argv.slice(2), deps = {}) {
  const {
    print = (line) => process.stdout.write(line + "\n"),
    print_err = (line) => process.stderr.write(line + "\n"),
    fetch_impl = globalThis.fetch,
    home_dir = process.env.SESSIONDAE_WEB_HOME_DIR ? null : (process.env.HOME || homedir()),
    endpoint = process.env.HISTORY_API_ENDPOINT || DEFAULT_ENDPOINT,
    read_credential = ReadCredential_,
    read_file_impl,
    write_file_impl,
    isTTY = process.stdout.isTTY,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    confirm_fn,
  } = deps;

  // 1. 参数解析
  const parsed = ParseArgs_(argv);
  if (parsed.kind === "help") {
    print(USAGE_TEXT);
    return 0;
  }
  if (parsed.kind === "error") {
    print_err(`${TAG}: ${parsed.message}`);
    print_err("用 --help 查看用法");
    return 1;
  }

  // 2. 凭证
  const token = read_credential(home_dir);
  if (!token) {
    print_err(`${TAG}: 未登录或凭证不可读，请先运行 sessionDae login`);
    return 2;
  }

  // 3. 创建输出目录
  const fsWriteFile = write_file_impl || (async (p, text) => writeFile(p, text, { mode: 0o600 }));
  const fsReadFile = read_file_impl || ((p) => readFile(p, "utf-8"));
  try {
    await mkdir(parsed.outDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    print_err(`${TAG}: 无法创建输出目录 ${parsed.outDir}: ${err?.message || err}`);
    return 1;
  }

  const apiBase = endpoint.replace(/\/$/, "");

  // 4. 断点续传状态
  const resumePath = join(parsed.outDir, ".manifest.json");
  /** @type {Record<string,string>} */
  let completedParts = {};
  try {
    const raw = await fsReadFile(resumePath);
    const res = JSON.parse(raw);
    if (res && typeof res.completed_parts === "object" && res.completed_parts) {
      completedParts = res.completed_parts;
    }
  } catch { /* 全新开始 */ }

  /**
   * POST /v1/history/export
   * @param {boolean} confirm
   * @returns {Promise<{response?:Response, status:number, body:object}>}
   */
  async function PostExport(confirm) {
    const body = {
      start: parsed.start,
      end: parsed.end,
      format: parsed.raw ? "raw" : "transcript",
      confirm,
    };
    if (parsed.allUsers) {
      body.scope = "all";
    } else if (parsed.emails.length > 0) {
      body.emails = parsed.emails;
    }

    let resp;
    try {
      resp = await fetch_impl(`${apiBase}/v1/history/export`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      return { status: 0, body: { error: { code: "", message: `请求失败: ${err?.message || err}` } } };
    }

    let respBody;
    try {
      respBody = await ReadJson_(resp);
    } catch {
      respBody = { error: { code: "", message: `HTTP ${resp.status}` } };
    }
    return { response: resp, status: resp.status, body: respBody };
  }

  // 5. 发起导出（--yes 时直接带 confirm=true）
  let result = await PostExport(parsed.yes ? true : false);

  // 409 NEEDS_CONFIRM
  if (result.body?.error?.code === "NEEDS_CONFIRM") {
    if (parsed.yes) {
      result = await PostExport(true);
    } else if (isTTY) {
      const est = result.body?.estimate || {};
      print(`估算: ${est.requests ?? "?"} 请求, ${est.sessions ?? "?"} 会话`);
      let confirmed;
      if (confirm_fn) {
        confirmed = await confirm_fn();
      } else {
        confirmed = await ConfirmInteractive_("确认导出？[y/N] ");
      }
      if (!confirmed) return 6;
      result = await PostExport(true);
    } else {
      return 6; // 非 TTY 且无 --yes
    }
  }

  // 检查 POST 是否成功
  if (result.status < 200 || result.status >= 300) {
    const code = result.body?.error?.code || "";
    const msg = result.body?.error?.message || `HTTP ${result.status}`;
    print_err(`${TAG}: ${code ? code + ": " : ""}${msg}`);
    const candidates = result.body?.error?.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      print_err(`${TAG}: 候选 VK: ${candidates.join(", ")}`);
    }
    return ExitCodeFor_(result.status, code);
  }

  const jobId = result.body?.job_id;
  if (!jobId) {
    print_err(`${TAG}: 服务端未返回 job_id`);
    return 1;
  }

  print(`任务 ${jobId.slice(0, 12)}… 已创建，等待服务端封块…`);

  // 6. 轮询 + 下载
  /** @type {object|null} */
  let manifest = null;
  let lastProgress = "";
  /** @type {Record<string, number>} 每块连续下载失败次数 */
  const partFailures = {};

  pollLoop:
  while (true) {
    await sleep(POLL_INTERVAL_MS);

    let statusResp;
    try {
      statusResp = await FetchControlWithRetry_(
        fetch_impl,
        `${apiBase}/v1/history/export/${jobId}`,
        { headers: { Authorization: `Bearer ${token}` } },
        sleep, print_err, "状态查询",
      );
    } catch (err) {
      print_err(`${TAG}: ${err?.message || err}；已下载块已保留，重跑本命令可断点续传`);
      return 1;
    }

    if (!statusResp.ok) {
      print_err(`${TAG}: 状态查询失败 HTTP ${statusResp.status}`);
      return 1;
    }

    let status;
    try {
      status = await ReadJson_(statusResp);
    } catch (err) {
      print_err(`${TAG}: 状态响应解析失败: ${err?.message || err}`);
      return 1;
    }
    const parts = Array.isArray(status.parts) ? status.parts : [];

    // 下载已就绪且未本地完成的块
    for (const part of parts) {
      const partKey = String(part.n);
      if (completedParts[partKey] === part.sha256) {
        // 还要检查文件是否存在
        const ext = parsed.raw ? "jsonl" : "md";
        const finalPath = join(parsed.outDir, `part-${String(part.n).padStart(4, "0")}.${ext}`);
        try {
          await fsReadFile(finalPath);
          continue; // 文件存在且 sha 匹配 → 跳过
        } catch { /* 文件丢失，重新下载 */ }
      }

      const ext = parsed.raw ? "jsonl" : "md";
      const padN = String(part.n).padStart(4, "0");
      const tmpPath = join(parsed.outDir, `part-${padN}.${ext}.tmp`);
      const finalPath = join(parsed.outDir, `part-${padN}.${ext}`);

      try {
        await DownloadPart_(
          fetch_impl,
          `${apiBase}/v1/history/export/${jobId}/parts/${part.n}`,
          token,
          tmpPath,
          finalPath,
          part.sha256,
        );
        completedParts[partKey] = part.sha256;
        // 持久化断点
        try {
          await fsWriteFile(resumePath,
            JSON.stringify({ completed_parts: completedParts }, null, 2),
            { mode: 0o600 });
        } catch { /* 非致命 */ }
        print(
          `[${padN}] ${part.vkey || ""}  ${part.requests ?? "?"} 请求  ` +
          `(${FormatBytes_(part.bytes || 0)})`,
        );
      } catch (err) {
        print_err(`${TAG}: 块 ${partKey} 下载失败: ${err?.message || err}`);
        partFailures[partKey] = (partFailures[partKey] || 0) + 1;
        if (partFailures[partKey] >= MAX_PART_FAILURES) {
          print_err(
            `${TAG}: 块 ${partKey} 连续 ${MAX_PART_FAILURES} 次下载失败；已保留其余块，重跑本命令可断点续传`,
          );
          return 1;
        }
        // 下次轮询重试同一块
      }
    }

    // 进度
    const doneReq = status.progress?.done_requests ?? 0;
    const expectedReq = status.progress?.expected_requests ?? 0;
    const progressLine =
      `  进度: ${doneReq}/${expectedReq} 请求` +
      `${status.status ? ` (${status.status})` : ""}`;
    if (progressLine !== lastProgress) {
      print(progressLine);
      lastProgress = progressLine;
    }

    // 终态
    if (status.status === "done") {
      let manifestResp;
      try {
        manifestResp = await FetchControlWithRetry_(
          fetch_impl,
          `${apiBase}/v1/history/export/${jobId}/manifest`,
          { headers: { Authorization: `Bearer ${token}` } },
          sleep, print_err, "获取 manifest",
        );
      } catch (err) {
        print_err(`${TAG}: ${err?.message || err}；已下载块已保留，重跑本命令可断点续传`);
        return 1;
      }
      if (!manifestResp.ok) {
        print_err(`${TAG}: manifest 请求失败 HTTP ${manifestResp.status}`);
        return 1;
      }
      try {
        manifest = await ReadJson_(manifestResp);
      } catch (err) {
        print_err(`${TAG}: manifest 解析失败: ${err?.message || err}`);
        return 7;
      }
      manifest._outDir = parsed.outDir;
      break pollLoop;
    }

    if (status.status === "failed") {
      print_err(`${TAG}: 服务端导出失败: ${status.error || "未知错误"}`);
      if (status.error === "interrupted") {
        print_err(`${TAG}: 服务重启导致任务中断，请重跑同一条命令（已下载的块按 sha 跳过）`);
      }
      // 保留已下载块
      return 7;
    }
  }

  // 7. 本地完整性复核
  print("  正在校验完整性…");
  {
    const verify = await VerifyManifest_(manifest, parsed.outDir, parsed.raw, fsReadFile);
    if (!verify.passed) {
      for (const err of verify.errors) {
        print_err(`${TAG}: ${err}`);
      }
      print_err(
        `${TAG}: 完整性校验失败；已保留已下载块到 ${parsed.outDir}，修正后重跑本命令可断点续传`,
      );
      return 7;
    }
    print("  完整性校验通过");
  }

  // 8. INDEX.md
  try {
    const indexContent = await GenerateIndex_(manifest, parsed.outDir, parsed.raw, fsReadFile);
    await fsWriteFile(join(parsed.outDir, "INDEX.md"), indexContent, { mode: 0o600 });
    print("  INDEX.md 已写入");
  } catch (err) {
    print_err(`${TAG}: INDEX.md 生成失败: ${err?.message || err}`);
  }

  // 9. --concat
  if (parsed.concat) {
    try {
      const allPath = await ConcatParts_(manifest, parsed.outDir, parsed.raw, fsReadFile);
      print(`  ${allPath} 已写入`);
    } catch (err) {
      print_err(`${TAG}: concat 生成失败: ${err?.message || err}`);
    }
  }

  // 10. 清理断点文件
  try { await unlink(resumePath); } catch { /* ok */ }

  // 11. 摘要
  print(FormatSummary_(manifest));
  return 0;
}

// ── Executable guard ──

if (
  typeof import.meta.url === "string" &&
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  Main()
    .then((code) => { if (typeof code === "number") process.exitCode = code; })
    .catch((err) => {
      process.stderr.write(`${TAG}: ${err?.message || err}\n`);
      process.exitCode = 1;
    });
}