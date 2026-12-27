// web/server/services/auto-update-client-metadata.mjs
//
// Pure metadata helpers for the web-side auto-update client. Keep HTTP,
// filesystem orchestration, downloads, timers, and callbacks in
// auto-update-client.mjs.

import { PROJECT_ID, PROJECT_LABEL } from "./auto-update-client-constants.mjs";

export function BuildArtifactUrl_({ server, artifact, remote_version }) {
  return `${server}/api/artifacts/${PROJECT_ID}/${artifact}?version=${remote_version}`;
}

export function BuildMetaText_({ remote_version, artifact, server, expected_size = 0, expected_md5 = "" }) {
  return expected_size > 0 && expected_md5
    ? `${remote_version}\n${artifact}\n${PROJECT_LABEL}\n${server}\n${expected_size}\n${expected_md5}\n`
    : `${remote_version}\n${artifact}\n${PROJECT_LABEL}\n${server}\n`;
}

export function ExtractRemoteVersion_(info) {
  return info && typeof info.version === "string" ? info.version : null;
}

export function ShouldReuseStaleArtifact_(artifact_exists, expected_size = 0, expected_md5 = "") {
  return Boolean(artifact_exists && !(expected_size > 0 && expected_md5));
}
