// Only opt-in list GETs use this protocol. Every part, including its cursor,
// travels inside the existing encrypted node-api-request envelope. Relay and
// old peers still see ordinary RPCs. No partial body reaches the HTTP caller.
import { randomUUID } from "node:crypto";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { Within } from "./node-read-policy.mjs";

const compress = promisify(gzip);
const inflate = promisify(gunzip);
const lists = new Set(["/api/sessions", "/api/agents", "/api/relay/canon/models"]);
export function IsListRead(method, path) {
  return method === "GET" && lists.has(path);
}

// One outstanding part per read. A slow uplink cannot queue a whole session
// list in front of the next heartbeat or input acknowledgement. Each pull
// consumes the original read deadline, including the initial compression.
const PART = 24 * 1024;
const MAX = 8 * 1024 * 1024;
const BUSY = { ok: false, code: "lookup_unavailable", error: "read_transfer_unavailable" };
export function NewListTransfers() {
  const pending = new Map();
  let retained = 0, compressing = 0, generation = 0;
  function drop(id) {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    retained -= entry.bytes.length;
    pending.delete(id);
  }
  function pull(path, { id, offset } = {}) {
    const item = pending.get(id);
    if (!item || item.path !== path || item.offset !== offset) return BUSY;
    const data = item.bytes.subarray(offset, offset + PART);
    item.offset += data.length;
    if (item.offset === item.bytes.length) drop(id);
    return { list_part: { id, offset, total: item.bytes.length, data: data.toString("base64") } };
  }
  return {
    pull,
    async start(path, result, deadline) {
      if (result?.result?.status !== 200 || result.result.body.length < 4096) return result;
      if (compressing >= 4 || pending.size >= 16) return BUSY;
      const raw = Buffer.from(JSON.stringify(result));
      if (raw.length > MAX) return BUSY;
      const epoch = generation;
      let bytes;
      compressing++;
      try { bytes = await compress(raw, { level: 3 }); }
      finally { compressing--; }
      if (generation !== epoch) return BUSY;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { ok: false, code: "timeout", error: "timeout" };
      if (pending.size >= 16 || bytes.length + retained > MAX) return BUSY;
      const id = randomUUID();
      const timer = setTimeout(() => drop(id), remaining);
      timer.unref?.();
      pending.set(id, { bytes, path, offset: 0, timer });
      retained += bytes.length;
      return pull(path, { id, offset: 0 });
    },
    clear() { generation++; for (const id of pending.keys()) drop(id); },
  };
}

export async function ReceiveList(first, next) {
  if (!first?.list_part) return first;
  const { id, total } = first.list_part;
  if (typeof id !== "string" || id.length !== 36 || !Number.isSafeInteger(total) || total < 1 || total > MAX) return BUSY;
  const chunks = [];
  let response = first;
  for (let offset = 0; offset < total; offset += PART) {
    if (offset) response = await next({ id, offset });
    if (response?.ok === false) return response;
    const part = response?.list_part;
    if (part?.id !== id || part.total !== total || part.offset !== offset ||
        typeof part.data !== "string" || part.data.length > PART * 4 / 3) return BUSY;
    const data = Buffer.from(part.data, "base64");
    if (data.length !== Math.min(total - offset, PART)) return BUSY;
    chunks.push(data);
  }
  try {
    const raw = await inflate(Buffer.concat(chunks), { maxOutputLength: MAX });
    const result = JSON.parse(raw.toString("utf8"));
    return result?.ok === true && result.result?.status === 200 && typeof result.result.body === "string" ? result : BUSY;
  } catch {
    return BUSY;
  }
}

// At most one bulk list part on the wire per machine and consumer. For legacy
// nodes the part is the entire reply. Other nodes, heartbeats and writes
// never wait on this queue. Queue time belongs to the original deadline.
export function NewListScheduler() {
  const tails = new Map();
  return {
    async run(id, deadline, send) {
      const previous = tails.get(id);
      let release;
      const turn = new Promise(resolve => { release = resolve; });
      tails.set(id, turn);
      try {
        if (previous) await previous;
        const remaining = deadline - performance.now();
        const expired = { ok: false, code: "timeout", error: "timeout", not_sent: true };
        if (remaining <= 0) return expired;
        // A dead transport must not retain this machine's queue indefinitely.
        return await Within(send(), remaining, { ...expired, not_sent: false });
      } finally {
        release();
        if (tails.get(id) === turn) tails.delete(id);
      }
    },
    reset(id) { if (id === undefined) tails.clear(); else tails.delete(id); },
  };
}
