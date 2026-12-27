// web/server/services/auto-update-client-integrity.mjs
//
// Artifact integrity helpers for the web-side auto-update client. These helpers
// are pure or filesystem-read-only and do not own HTTP/download orchestration.

import { createHash } from "node:crypto";
import { existsSync, statSync, createReadStream, rmSync } from "node:fs";
import { ARTIFACT_MIN_SIZE_BYTES } from "./auto-update-client-constants.mjs";

export function NormalizeArtifactDetail_(detail) {
  if (!detail) return { size: 0, md5: "", url: "", backup_url: "" };
  const size = Number.isFinite(detail.size) && detail.size > 0 ? detail.size : 0;
  const md5 = typeof detail.md5 === "string" && /^[0-9a-f]{32}$/i.test(detail.md5)
    ? detail.md5.toLowerCase() : "";
  // Preserve the direct artifact url (BOS / object storage) when the server
  // supplies one. Callers prefer this direct link over a server-side proxy
  // so downloads can use multi-range parallel fetches. Validated loosely:
  // must be an absolute http(s) URL. Empty string when absent (old servers)
  // -> caller falls back to BuildArtifactUrl_ (the server proxy url).
  const url = typeof detail.url === "string" && /^https?:\/\//i.test(detail.url) ? detail.url : "";
  // Optional second source the server attaches next to the primary url (the
  // backup object-storage mirror, usually a short-lived presigned link).
  // Callers download from `url` first and only try this one after a failure,
  // so an absent / malformed value simply means "no fallback".
  const backup_url = typeof detail.backup_url === "string" && /^https?:\/\//i.test(detail.backup_url)
    ? detail.backup_url : "";
  return { size, md5, url, backup_url };
}

export function FindArtifactDetail_(artifact_details, name) {
  if (!Array.isArray(artifact_details)) return { size: 0, md5: "", url: "", backup_url: "" };
  const hit = artifact_details.find((d) => d && d.name === name);
  return NormalizeArtifactDetail_(hit);
}

export function ComputeFileMd5_(path) {
  return new Promise((resolve_) => {
    try {
      const h = createHash("md5");
      const s = createReadStream(path);
      s.on("data", (c) => h.update(c));
      s.on("end", () => resolve_(h.digest("hex")));
      s.on("error", () => resolve_(""));
    } catch { resolve_(""); }
  });
}

export async function IsArtifactStaged_({ artifact_path, expected_size = 0, expected_md5 = "" }) {
  try {
    if (!existsSync(artifact_path)) return false;
    const st = statSync(artifact_path);
    if (expected_size > 0 && expected_md5) {
      if (st.size !== expected_size) return false;
      const md5 = await ComputeFileMd5_(artifact_path);
      return md5 === expected_md5.toLowerCase();
    }
    return st.size >= ARTIFACT_MIN_SIZE_BYTES;
  } catch { return false; }
}

export async function VerifyDownloadedArtifact_({ artifact_path, meta_path, expected_size = 0, expected_md5 = "" }) {
  if (!(expected_size > 0 && expected_md5)) {
    return { ok: true, actual_size: 0, actual_md5: "", verified: false };
  }

  const actual_size = statSync(artifact_path).size;
  if (actual_size !== expected_size) {
    try { rmSync(artifact_path, { force: true }); } catch {}
    try { rmSync(meta_path, { force: true }); } catch {}
    return {
      ok: false,
      actual_size,
      actual_md5: "",
      verified: true,
      error: new Error(`size mismatch: got ${actual_size}, expected ${expected_size}`),
    };
  }

  const actual_md5 = await ComputeFileMd5_(artifact_path);
  if (actual_md5.toLowerCase() !== expected_md5) {
    try { rmSync(artifact_path, { force: true }); } catch {}
    try { rmSync(meta_path, { force: true }); } catch {}
    return {
      ok: false,
      actual_size,
      actual_md5,
      verified: true,
      error: new Error(`md5 mismatch: got ${actual_md5}, expected ${expected_md5}`),
    };
  }

  return { ok: true, actual_size, actual_md5, verified: true };
}
