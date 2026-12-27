// sessionDae/server/services/node-event-queue.mjs
//
// 跨节点事件发布队列：按发布策略排队、合并与重放节点事件。

import { randomBytes, webcrypto } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { NODE_EVENT_REPLAY_TYPES } from './node-events-schema.mjs';

const compress = promisify(gzip);
const critical = item => NODE_EVENT_REPLAY_TYPES.has(item.event.type);

// Reserve the uncompressed base64 wire size including the AES-GCM envelope.
// One batch in flight; the remaining queue has independent byte/count caps.
export function NewNodeEventQueue({ maxBytes = 32 * 1024 * 1024, maxCount = 1000,
  batchBytes = 8 * 1024 * 1024, onDrop = () => {} } = {}) {
  let items = [], bytes = 0;
  function drop(item) {
    bytes -= item.cost;
    onDrop(item.event);
  }
  function trim() {
    if (bytes <= maxBytes && items.length <= maxCount) return;
    let count = items.length;
    // Prefer evicting stale volatile state. Preserve FIFO among survivors.
    for (const replay of [false, true]) {
      items = items.filter(item => {
        if ((bytes <= maxBytes && count <= maxCount) || critical(item) !== replay) return true;
        drop(item);
        count--;
        return false;
      });
    }
  }
  return {
    get length() { return items.length; },
    get bytes() { return bytes; },
    push(event, decision) {
      const cost = Buffer.byteLength(JSON.stringify(event)) + 20 + 4 * Math.ceil((decision.buffer.length + 29) / 3);
      if (cost > maxBytes) { onDrop(event); return; }
      bytes += cost;
      items.push({ event, decision, cost });
      trim();
    },
    take() {
      let n = 0, total = 0;
      for (const item of items) {
        if (n === 500 || (n && total + item.cost > batchBytes)) break;
        n++;
        total += item.cost;
      }
      bytes -= total;
      return items.splice(0, n);
    },
    restore(batch, onlyCritical = false) {
      items = batch.concat(items);
      for (const item of batch) bytes += item.cost;
      if (onlyCritical) items = items.filter(item => {
        if (critical(item) && item.event.localId) return true;
        drop(item);
        return false;
      });
      trim();
    },
    clear() { items = []; bytes = 0; },
  };
}

// Same envelope as _EncryptWithDataKey. Move large gzip/AES work off the
// event loop; retain ciphertext and localId unchanged across retries.
export async function SealLargeNodeEvent(decision, key) {
  const raw = decision.compress ? await compress(decision.buffer) : decision.buffer;
  const iv = randomBytes(12);
  const aes = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, raw);
  return Buffer.concat([Buffer.of(0), iv, Buffer.from(sealed)]).toString('base64');
}
