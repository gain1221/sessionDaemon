// web/server/services/auto-update-client-scheduler.mjs
//
// Pure timer decision helpers for the web-side auto-update client. These
// helpers decide only the next delay; timer ownership remains in
// auto-update-client.mjs.

import { CHECK_INTERVAL_MS } from "./auto-update-client-constants.mjs";

export function NextCheckDelayMs_(recheck_after_download) {
  return recheck_after_download ? 0 : CHECK_INTERVAL_MS;
}
