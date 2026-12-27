// web/server/services/auto-update-client-constants.mjs

export const PROJECT_ID = "sessionDae";
export const PROJECT_LABEL = "session-daemon";
export const RELAY_UPDATE_SERVER = "https://relay.sessiondae.invalid:11001";
export const CHECK_INTERVAL_MS = 60 * 1000;
export const STARTUP_DELAY_MS = 5_000;
export const SERVER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const VERSION_FETCH_TIMEOUT_MS = 15_000;
export const ARTIFACT_IDLE_TIMEOUT_MS = 60_000;
export const DOWNLOAD_MAX_RETRIES = 3;
export const DOWNLOAD_RETRY_DELAY_MS = 5000;
export const ARTIFACT_MIN_SIZE_BYTES = 1024;

export const AUTO_UPDATE_CONSTANTS = {
  PROJECT_ID,
  PROJECT_LABEL,
  CHECK_INTERVAL_MS,
  ARTIFACT_MIN_SIZE_BYTES,
  RELAY_UPDATE_SERVER,
};
