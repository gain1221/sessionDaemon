// Thin unix-socket client for the sessionDae resident engine (protocol:
// 4-byte big-endian length + UTF-8 JSON frame). Used by headless-runner when
// SESSIONDAE_ENGINE=1 so a headless run can be created inside a warm engine
// process instead of spawning a cold CLI.
import { createConnection } from "node:net";

const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export function EncodeFrame_(frame) {
  const payload = Buffer.from(JSON.stringify(frame), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(payload.length, 0);
  return Buffer.concat([head, payload]);
}

export function DecodeFrame_(buf) {
  const frames = [];
  let offset = 0;
  while (buf.length - offset >= 4) {
    const len = buf.readUInt32BE(offset);
    if (len > MAX_FRAME_BYTES) throw new Error(`frame too large: ${len}`);
    if (buf.length - offset - 4 < len) break;
    frames.push(JSON.parse(buf.subarray(offset + 4, offset + 4 + len).toString("utf8")));
    offset += 4 + len;
  }
  return { frames, rest: buf.subarray(offset) };
}

/**
 * Run one headless session through the engine socket.
 * @returns {Promise<{ok: boolean, stdout: string, stderr: string, exit_code: number|null, error?: string}>}
 */
export function RunHeadlessViaEngine_(socket_path, opts, timeout_ms) {
  return new Promise((resolve_) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    let stdout = "";
    let stderr = "";
    let session_id = null;
    let timer = null;
    const sock = createConnection(socket_path);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve_(result);
    };
    const send = (frame) => {
      try { sock.write(EncodeFrame_(frame)); } catch {}
    };
    timer = setTimeout(() => finish({ ok: false, stdout, stderr, exit_code: null, error: "timeout" }), timeout_ms);
    sock.on("error", (err) => {
      finish({ ok: false, stdout, stderr, exit_code: null, error: `connect_error: ${err.code || err.message}` });
    });
    sock.on("connect", () => {
      send({ type: "hello", protocol: 1, clientVersion: "web-server" });
      send({
        type: "create-session",
        requestId: opts.run_id,
        kind: "headless",
        prompt: opts.prompt ?? "",
        cwd: opts.workspace,
        options: { outputFormat: "json", model: opts.model, maxTurns: opts.max_turns },
      });
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      let frames;
      try {
        const decoded = DecodeFrame_(buf);
        frames = decoded.frames;
        buf = decoded.rest;
      } catch (e) {
        finish({ ok: false, stdout, stderr, exit_code: null, error: `protocol_error: ${e.message}` });
        return;
      }
      for (const f of frames) {
        if (f.type === "session-created") {
          session_id = f.sessionId;
        } else if (f.type === "output") {
          if (f.stream === "stderr") stderr += f.data;
          else stdout += f.data;
        } else if (f.type === "session-ended") {
          finish({ ok: true, stdout, stderr, exit_code: f.exitCode, session_id: session_id ?? opts.run_id });
          return;
        } else if (f.type === "error") {
          finish({ ok: false, stdout, stderr, exit_code: null, error: `engine_error: ${f.message}` });
          return;
        }
      }
    });
  });
}
