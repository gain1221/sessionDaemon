// sessionDae/client/src/modules/workspace/attachment-upload.ts
// @ts-nocheck —— 模块内部使用宽松类型。
//
// 附件分片上传（懒加载 chunk）：分片/重试/退避、缩略图生成、上传状态查询。

import { ATTACHMENT_MAX_BYTES_, ClampUploadChunkBytes_, ClampUploadChunkSize_, EncodeBase64JsonPayload_, GrowUploadChunk_, MS_PER_SECOND, NODE_ROSTER_REFRESH_MS, ParsePositiveIntOrNull_, RandomUuid_, ShrinkUploadChunk_ } from "../shared/part-1.ts";
import { ApiFetch, GetRemoteNodeContext_ } from "../nodes/part-1.ts";


var CHUNK_SIZE_BYTES = ATTACHMENT_MAX_BYTES_,
  SIZE_CONFIRM_THRESHOLD_BYTES = 52428800,
  MAX_CONSECUTIVE_FAILURES = 5,
  IO_TIMEOUT_MS = 3e4,
  BACKOFF_BASE_MS = 250,
  BACKOFF_CAP_MS = 2e3,
  Const_0 = 128;
function NeedsSizeConfirm_(e) {
  return e.size > SIZE_CONFIRM_THRESHOLD_BYTES;
}
function ClassifyChunkFailure_(e, t) {
  return e === 0 ? {
    kind: `transient`,
    reason: `网络连接中断,请重试`
  } : e === 404 ? {
    kind: `terminal`,
    reason: `服务端会话已重启或附件已移除,请重试`
  } : e === 413 ? t === `CHUNK_TOO_LARGE` ? {
    kind: `terminal`,
    reason: `文件过大,超出单片上传上限`
  } : {
    kind: `transient`,
    reason: `上传分片过大,正在缩小分片重试`,
    shrink_chunk: !0
  } : e === 401 || e === 403 ? {
    kind: `terminal`,
    reason: `登录状态已失效,请重新登录后再试`
  } : e === 400 ? t === `GAP` ? {
    kind: `transient`,
    reason: `上传进度需重新对齐`
  } : t === `SIZE_MISMATCH` ? {
    kind: `transient`,
    reason: `上传数据需重新补齐`
  } : t === `RELAY_DISABLED` ? {
    kind: `terminal`,
    reason: `该会话不支持附件上传`
  } : t === `INVALID_PARAMS` ? {
    kind: `terminal`,
    reason: `上传请求被拒绝,对方节点版本可能过旧`
  } : {
    kind: `terminal`,
    reason: `上传请求参数有误,请重试`
  } : e >= 500 ? {
    kind: `transient`,
    reason: `服务端暂时不可用,请稍后重试`
  } : {
    kind: `transient`,
    reason: `服务端响应异常,请重试`
  };
}
function Helper_1(e) {
  return Math.min(MS_PER_SECOND * 2 ** (e - 1), NODE_ROSTER_REFRESH_MS);
}
function Helper_2(e) {
  return new Promise(t => setTimeout(t, e));
}
function Helper_3() {
  let e = new AbortController(),
    t = setTimeout(() => e.abort(), IO_TIMEOUT_MS);
  return {
    signal: e.signal,
    clear: () => clearTimeout(t)
  };
}
function Helper_4(e) {
  return Math.min(250 * 2 ** (e - 1), BACKOFF_CAP_MS);
}
async function UploadAttachmentFile(e, t, n, r = ApiFetch, i = {}) {
  if (t.size <= 0) n.on_error(Error(`attachment "${t.name}" is empty; total_bytes must be >= 1`), `文件为空,无法上传`);else try {
    let a = n.upload_id ?? RandomUuid_(),
      o = await UploadRetry_(e, t, a, {
        filename: t.name,
        ...(i.relpath == null ? {} : {
          relpath: i.relpath
        }),
        ...(i.root == null ? {} : {
          root: i.root
        }),
        ...(i.root_token == null ? {} : {
          root_token: i.root_token
        })
      }, n.on_progress, r, {
        mode: i.mode,
        should_cancel: i.should_cancel ?? n.should_cancel,
        sleep_fn: i.sleep_fn,
        resume: i.resume
      });
    if (o == null || !o.ok) {
      n.on_error(Error(`upload ${a} failed: ${o?.reason ?? `no finalize response`}`), o?.reason);
      return;
    }
    n.on_done(o.entry);
    let s = await MakeThumbBlob_(t);
    if (s == null) return;
    await UploadThumbBlob_(e, a, s, r);
  } catch (e) {
    n.on_error(e);
  }
}
async function QueryUploadStatus(e, t, n = ApiFetch) {
  return (await QueryUploadStatusEx_(e, t, n)).received;
}
async function QueryUploadStatusEx_(e, t, n = ApiFetch) {
  let r = new URLSearchParams();
  r.set(`session_id`, e), r.set(`upload_id`, t);
  let i = Helper_3(),
    a;
  try {
    a = await n(`/api/upload/status?${r.toString()}`, {
      signal: i.signal
    });
  } catch {
    return i.clear(), {
      received: 0,
      caps: null
    };
  }
  if (!a.ok) return i.clear(), {
    received: 0,
    caps: null
  };
  let o = null;
  try {
    o = await a.json();
  } catch {
    return i.clear(), {
      received: 0,
      caps: null
    };
  }
  i.clear();
  let s = o?.received,
    c = o?.caps,
    l = null;
  return typeof c == `object` && c && typeof c.folder == `boolean` && typeof c.b64_passthrough == `boolean` && (l = c), typeof s == `number` && Number.isFinite(s) && s >= 0 ? {
    received: s,
    caps: l
  } : {
    received: 0,
    caps: l
  };
}
async function UploadThumbBlob_(e, t, n, r = ApiFetch) {
  try {
    await UploadRetry_(e, n, RandomUuid_(), {
      kind: `thumb`,
      for_upload_id: t
    }, void 0, r);
  } catch {}
}
async function MakeThumbBlob_(e) {
  if (!e.type.startsWith(`image/`)) return null;
  let t;
  try {
    t = await createImageBitmap(e, {
      imageOrientation: `from-image`
    });
  } catch {
    return null;
  }
  try {
    let e = Math.min(Const_0 / t.width, Const_0 / t.height, 1),
      n = Math.max(1, Math.round(t.width * e)),
      r = Math.max(1, Math.round(t.height * e)),
      i = Helper_11(n, r);
    if (i == null) return null;
    let a = i.getContext(`2d`);
    return a == null ? null : (a.drawImage(t, 0, 0, n, r), await Helper_12(i));
  } catch {
    return null;
  } finally {
    t.close?.();
  }
}
function Helper_5(e, t, n, r, i, a) {
  let o = new URLSearchParams();
  return o.set(`session_id`, e), o.set(`upload_id`, t), n.kind != null && o.set(`kind`, n.kind), n.for_upload_id != null && o.set(`for_upload_id`, n.for_upload_id), n.filename != null && o.set(`filename`, n.filename), n.relpath != null && o.set(`relpath`, n.relpath), n.root != null && o.set(`root`, n.root), n.root_token != null && o.set(`root_token`, n.root_token), o.set(`total_bytes`, String(r)), o.set(`offset`, String(i)), a && o.set(`finalize`, `1`), o.toString();
}
async function UploadRetry_(n, r, i, s, u, d, f = {}) {
  let p = r.size,
    m = s.kind !== `thumb`,
    h = f.mode ?? GetRemoteNodeContext_(),
    g = h.remote,
    _ = {
      chunk_bytes: g ? ClampUploadChunkSize_(h.machine_id) : ATTACHMENT_MAX_BYTES_,
      ok_streak: 0
    },
    v = null,
    y = 0,
    C = 0;
  f.resume === !0 && (y = await QueryUploadStatus(n, i, d));
  let T = 0;
  for (; y < p;) {
    if (g && f.should_cancel?.()) return {
      ok: !1,
      reason: `已取消`
    };
    let o = g ? ClampUploadChunkBytes_(_.chunk_bytes, v) : ATTACHMENT_MAX_BYTES_,
      c = Math.min(y + o, p),
      D = r.slice(y, c),
      O = c >= p,
      k = Helper_5(n, i, s, p, y, O),
      j = g ? await Helper_9(d, `/api/upload/chunk?${k}`, D, O, m) : await Helper_8(d, `/api/upload/chunk?${k}`, D, O, m),
      M;
    if (j.ok) {
      if (j.max_env != null && (v = j.max_env), `entry` in j) return u?.(p, p), {
        ok: !0,
        entry: j.entry
      };
      if (j.received > y) {
        g && (_ = GrowUploadChunk_(_, h.machine_id)), y = j.received, j.received > T && (T = j.received, C = 0), u?.(y, p);
        continue;
      }
      M = {
        kind: `transient`,
        reason: `上传进度未推进,请重试`
      };
    } else M = ClassifyChunkFailure_(j.status, j.code), g && M.kind === `transient` && M.shrink_chunk && (_ = ShrinkUploadChunk_(_, h.machine_id));
    if (C++, M.kind === `terminal` || !g && C >= 5) return {
      ok: !1,
      reason: M.reason
    };
    let F = g ? Helper_1(C) : Helper_4(C);
    await (f.sleep_fn ?? Helper_2)(F);
    let I = await QueryUploadStatus(n, i, d);
    I > T && (T = I, C = 0), y = I;
  }
  return m ? await Helper_7(n, r, i, s, u, d, h) : null;
}
async function Helper_7(e, t, n, r, i, a, o) {
  let s = t.size,
    c = Helper_5(e, n, r, s, s, !0),
    l = Helper_3(),
    u,
    d;
  try {
    u = o.remote ? await a(`/api/upload/chunk?${c}`, {
      method: `POST`,
      headers: {
        "Content-Type": `application/json`
      },
      body: JSON.stringify({
        b64: ``
      }),
      signal: l.signal
    }) : await a(`/api/upload/chunk?${c}`, {
      method: `POST`,
      headers: {
        "Content-Type": `application/octet-stream`
      },
      body: t.slice(s, s),
      signal: l.signal
    });
  } catch {
    return l.clear(), {
      ok: !1,
      reason: ClassifyChunkFailure_(0).reason
    };
  }
  if (!u.ok) {
    let e;
    try {
      let t = await u.json();
      t != null && typeof t.code == `string` && (e = t.code);
    } catch {}
    return l.clear(), {
      ok: !1,
      reason: ClassifyChunkFailure_(u.status, e).reason
    };
  }
  try {
    d = await u.json();
  } catch {
    return l.clear(), {
      ok: !1,
      reason: ClassifyChunkFailure_(0).reason
    };
  }
  l.clear();
  let f = (d ?? {}).attachment;
  return i?.(s, s), typeof f == `object` && f ? {
    ok: !0,
    entry: f
  } : {
    ok: !0,
    entry: {
      id: n,
      filename: r.filename ?? ``
    }
  };
}
async function Helper_8(e, t, n, r, i) {
  let a = Helper_3(),
    o;
  try {
    o = await e(t, {
      method: `POST`,
      headers: {
        "Content-Type": `application/octet-stream`
      },
      body: n,
      signal: a.signal
    });
  } catch (e) {
    return a.clear(), {
      ok: !1,
      err: e,
      status: 0
    };
  }
  return await Helper_10(o, a, r, i);
}
async function Helper_9(e, t, n, r, a) {
  let o = Helper_3(),
    s;
  try {
    s = await e(t, {
      method: `POST`,
      headers: {
        "Content-Type": `application/json`
      },
      body: await EncodeBase64JsonPayload_(n),
      signal: o.signal
    });
  } catch (e) {
    return o.clear(), {
      ok: !1,
      err: e,
      status: 0
    };
  }
  return await Helper_10(s, o, r, a);
}
async function Helper_10(e, t, r, i) {
  let a = ParsePositiveIntOrNull_(e.headers?.get?.(`x-relay-max-envelope-bytes`) ?? null),
    o;
  if (!e.ok) {
    let n;
    try {
      let t = await e.json();
      t != null && typeof t.code == `string` && (n = t.code);
    } catch {}
    return t.clear(), {
      ok: !1,
      err: Error(`chunk POST failed with HTTP ${e.status}`),
      status: e.status,
      code: n
    };
  }
  try {
    o = await e.json();
  } catch (e) {
    return t.clear(), {
      ok: !1,
      err: e,
      status: 0
    };
  }
  t.clear();
  let s = o ?? {};
  if (r && i) {
    let t = s.attachment;
    return typeof t != `object` || !t ? {
      ok: !1,
      err: Error(`finalize response missing "attachment"`),
      status: e.status
    } : {
      ok: !0,
      entry: t,
      max_env: a
    };
  }
  let c = s.received;
  return typeof c != `number` || !Number.isFinite(c) || c < 0 ? {
    ok: !1,
    err: Error(`chunk response missing "received"`),
    status: e.status
  } : {
    ok: !0,
    received: c,
    max_env: a
  };
}
function Helper_11(e, t) {
  if (typeof document < `u` && typeof document.createElement == `function`) {
    let n = document.createElement(`canvas`);
    return n.width = e, n.height = t, n;
  }
  return typeof OffscreenCanvas < `u` ? new OffscreenCanvas(e, t) : null;
}
async function Helper_12(e) {
  let t = e;
  if (typeof t.toBlob == `function`) return await new Promise(e => {
    t.toBlob(t => e(t), `image/webp`);
  });
  let n = e;
  return typeof n.convertToBlob == `function` ? await n.convertToBlob({
    type: `image/webp`
  }) : null;
}

export { BACKOFF_BASE_MS, BACKOFF_CAP_MS, CHUNK_SIZE_BYTES, ClassifyChunkFailure_, IO_TIMEOUT_MS, MAX_CONSECUTIVE_FAILURES, MakeThumbBlob_, RandomUuid_ as MakeUploadId, NeedsSizeConfirm_, QueryUploadStatus, QueryUploadStatusEx_, SIZE_CONFIRM_THRESHOLD_BYTES, UploadAttachmentFile, UploadThumbBlob_ };
