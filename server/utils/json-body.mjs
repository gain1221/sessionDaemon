// web/server/utils/json-body.mjs

function SendJsonError_(res, status, message) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: message }));
}

function ParseJsonBody_(body, res, on_body, opts) {
  if (body === "" && opts.empty !== undefined) {
    on_body(opts.empty);
    return;
  }
  let payload;
  try { payload = JSON.parse(body); }
  catch {
    opts.reject(res, "invalid_json");
    return;
  }
  on_body(payload);
}

/**
 * `opts` (all optional; without it a body the route cannot use gets the historical `{ error }` answer):
 *   reject(res, reason)  how such a body is answered; `reason` is "too_large" (413) or "invalid_json" (400). A route
 *                        family whose contract is `{ error, code }` answers in its own shape without copying the reader.
 *   aborted(res)         the request failed while being read (the client went away). Default: nothing.
 *   empty                what `on_body` gets for an empty body, instead of refusing it as invalid JSON.
 */
function ReaderOpts_(opts) {
  const reject = typeof opts?.reject === "function" ? opts.reject : (res, reason) => {
    if (reason === "too_large") SendJsonError_(res, 413, "Payload too large");
    else SendJsonError_(res, 400, "Invalid JSON");
  };
  return { reject, aborted: typeof opts?.aborted === "function" ? opts.aborted : null, empty: opts?.empty };
}

// Chunks are buffered and decoded ONCE: `body += chunk` decodes each chunk independently and corrupts a
// multi-byte UTF-8 character split across a TCP boundary (review: a Chinese payload near the cap). The size
// cap is measured in bytes — the unit the transport actually carries.
function AppendChunk_(state, chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  state.chunks.push(buf);
  state.size += buf.length;
  return state.size;
}

const BodyOf_ = (state) => Buffer.concat(state.chunks).toString("utf8");

// The ONE reader behind both exported variants; they differ only in what happens to a request whose body
// went over the cap (`over_limit`: destroy it, or drain it so the client can still read the 413). Everything
// else — the size cap, the single decode, the error guard, the options — is written once here.
function ReadJsonBody_(req, res, max_body, on_body, opts, over_limit) {
  const reader = ReaderOpts_(opts);
  const { reject } = reader;
  const state = { chunks: [], size: 0 };
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    if (AppendChunk_(state, chunk) > max_body) {
      aborted = true;
      reject(res, "too_large");
      over_limit(req);
    }
  });
  // 客户端半途断开(ECONNRESET 等):不挂 req 'error' 监听就是 unhandled
  // 'error' → uncaughtException。修在 helper 内部而非各调用点 —— delete/
  // feedback/skills/plugin/api 共用本 helper 的路由同属一个根因路径。
  // 置 aborted 终结本流;连接已死、响应无从送达,不再写 res,也不再解析
  // 半个请求体。
  req.on("error", () => {
    aborted = true;
    reader.aborted?.(res);
  });
  req.on("end", () => {
    if (aborted) return;
    ParseJsonBody_(BodyOf_(state), res, on_body, reader);
  });
}

/** Over the cap: the 413 goes out, then the request is destroyed (the older handlers' contract). */
export function ReadJsonBodyDestroy(req, res, max_body, on_body, opts = {}) {
  ReadJsonBody_(req, res, max_body, on_body, opts, (r) => r.destroy());
}

/** Over the cap: the 413 goes out, then the rest of the body is drained with resume() so the client can read it. */
export function ReadJsonBodyDrain(req, res, max_body, on_body, opts = {}) {
  ReadJsonBody_(req, res, max_body, on_body, opts, (r) => r.resume());
}

/**
 * The route families' shared JSON-body wrapper (review 810, round 3 #4/#7/#8: the standby and pet-shell
 * families each carried a structurally identical one that had already drifted — one answered twice on a
 * body-over-cap-then-read-error, the other not at all — and both had the hole that `Promise.resolve(cb(payload))`
 * evaluates the callback BEFORE the catch attaches, so a handler throwing synchronously escaped into the
 * request's 'end' event as an uncaughtException). ONE factory builds the wrapper: the content-type gate, the
 * one-answer-per-request guard, the cap / invalid-JSON / not-an-object refusals (and the aborted read, when the
 * family carries a code for it), and the SAFE catch — the callback runs inside `.then`, a synchronous throw is a
 * rejection like any other, and the 500 is written only when no answer is already on its way. Each family passes
 * its own code table (`codes`), its own error texts (`texts`), its own JSON writer (`send`), its handler-failure
 * log line (`on_error` — its own redaction) and its own 500 (`fail_500`).
 */
export function MakeRouteJsonBodyReader({ max_body, codes, texts, send, on_error, fail_500 } = {}) {
  if (typeof max_body !== "number" || codes == null || texts == null || typeof send !== "function" || typeof fail_500 !== "function") {
    throw new Error("MakeRouteJsonBodyReader needs max_body, codes, texts, send and fail_500");
  }
  return function ReadJsonBody(req, res, cb) {
    const ct = String(req.headers["content-type"] ?? "");
    // A media type is `type/subtype` plus optional parameters: the type must be EXACTLY application/json —
    // `application/jsonp` is not it — while `; charset=utf-8` and friends are.
    if (ct.split(";")[0].trim().toLowerCase() !== "application/json") {
      send(res, 415, { error: texts.json_required, code: codes.json_required });
      return;
    }
    let answered = false;
    const refuse = (status, error, code) => {
      if (answered) return; // one answer per request (a body over the cap may still report a read error after)
      answered = true;
      send(res, status, { error, code });
    };
    ReadJsonBodyDrain(req, res, max_body, (payload) => {
      if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
        refuse(400, texts.not_object, codes.not_object);
        return;
      }
      // The callback runs INSIDE the promise chain: a synchronous throw is a rejection like any other, and the
      // catch answers 500 only when no answer is on its way (a refusal above, or a handler that answered before
      // it failed — writing to an already-answered response throws ERR_HTTP_HEADERS_SENT past this point).
      Promise.resolve()
        .then(() => cb(payload))
        .catch((e) => {
          try { on_error(e); } catch { /* a logger that throws must not take the answer down with it */ }
          if (answered || res.headersSent === true || res.writableEnded === true) return;
          fail_500(res);
        });
    }, {
      reject: (_, reason) => (reason === "too_large"
        ? refuse(413, texts.too_large, codes.too_large)
        : refuse(400, texts.invalid_json, codes.invalid_json)),
      ...(codes.aborted != null ? { aborted: () => refuse(400, texts.aborted, codes.aborted) } : {}),
      empty: {}, // an empty body is an empty object, as both families have always read it
    });
  };
}
