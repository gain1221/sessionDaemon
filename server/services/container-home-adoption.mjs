// sessionDae/server/services/container-home-adoption.mjs
//
// 容器/旧 HOME 迁移：发现并采纳 legacy projects / data / teams 目录（只读采纳，不搬移用户数据）。

import { randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { IsSafeSessionId } from "./session-id.mjs";

const USER_CONFIG_FILES = ["CLAUDE.md", "AGENTS.md"];
const USER_CONFIG_DIRS = ["agents", "skills"];
const WEB_DATA_FILES = ["sessions.json", "ui-prefs.json"];
const WEB_DATA_DIRS = ["sessions", "scrollback", "session-cwd"];

function EmptyResult_() {
  return {
    legacy_data_dirs: [],
    legacy_projects_roots: [],
    legacy_teams_roots: [],
    adopted: [],
    skipped_existing: [],
  };
}

function RootContainerLegacyHome_({ config, legacy_homes = [], root_container_workspace }) {
  if (!config?.canonical_home || !config?.claude_config_dir || !config?.factory_workspace_cwd) return null;
  if (!root_container_workspace) return null;
  if (!Array.isArray(legacy_homes) || legacy_homes.length === 0) return null;

  const canonical_home = resolve(config.canonical_home);
  const factory_workspace = resolve(config.factory_workspace_cwd);
  const root_workspace = resolve(root_container_workspace);
  if (canonical_home === root_workspace) return null;
  if (factory_workspace !== root_workspace) return null;

  return legacy_homes.find((home) => resolve(home) === root_workspace) || null;
}

function PathExistsNoFollow_(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function IsInside_(root, p) {
  const rel = relative(resolve(root), resolve(p));
  return rel === "" || (!rel.startsWith("..") && !rel.includes(":"));
}

function IsTrustedLegacyDir_(dir) {
  if (!PathExistsNoFollow_(dir)) return false;
  const st = lstatSync(dir);
  return st.isDirectory() && !st.isSymbolicLink();
}

function HasSymlinkAncestor_(root, p) {
  const resolved_root = resolve(root);
  const rel = relative(resolved_root, resolve(p));
  if (!rel || rel.startsWith("..") || rel.includes(":")) return false;

  let current = resolved_root;
  if (PathExistsNoFollow_(current) && lstatSync(current).isSymbolicLink()) return true;
  for (const part of rel.split(/[/\\]+/).filter(Boolean).slice(0, -1)) {
    current = join(current, part);
    if (PathExistsNoFollow_(current) && lstatSync(current).isSymbolicLink()) return true;
  }
  return false;
}

function EnsureWritableDestination_(src, dst, skipped_existing, dst_root) {
  if (!existsSync(src)) return null;
  const st = lstatSync(src);

  if (st.isSymbolicLink()) return null;
  if (!IsInside_(dst_root, dst)) return null;
  if (HasSymlinkAncestor_(dst_root, dst)) {
    skipped_existing.push(dst);
    return null;
  }

  if (PathExistsNoFollow_(dst)) {
    skipped_existing.push(dst);
    return null;
  }

  if (!IsInside_(dst_root, dirname(dst)) || PathExistsNoFollow_(dirname(dst))) {
    const parent_st = PathExistsNoFollow_(dirname(dst)) ? lstatSync(dirname(dst)) : null;
    if (parent_st && (!parent_st.isDirectory() || parent_st.isSymbolicLink())) {
      skipped_existing.push(dst);
      return null;
    }
  }

  return st;
}

function FsyncFileBestEffort_(path) {
  try {
    const fd = openSync(path, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch {
    // Best-effort durability only; tmp+rename still prevents partial final files.
  }
}

function TempPath_(dst) {
  return `${dst}.tmp.${process.pid}.${randomUUID()}`;
}

function AtomicWriteFileSync_(dst, content) {
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = TempPath_(dst);
  try {
    writeFileSync(tmp, content, "utf-8");
    FsyncFileBestEffort_(tmp);
    renameSync(tmp, dst);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

function NormalizeSessionsJson_(src) {
  let data = {};
  try {
    data = JSON.parse(readFileSync(src, "utf-8"));
  } catch {
    data = {};
  }

  const deleted_ids = Array.isArray(data?.deleted_ids)
    ? data.deleted_ids.filter((id) => IsSafeSessionId(id))
    : [];
  const deleted = new Set(deleted_ids);
  const sessions = Array.isArray(data?.sessions)
    ? data.sessions.filter((session) => (
        session &&
        typeof session === "object" &&
        !Array.isArray(session) &&
        IsSafeSessionId(session.id) &&
        !deleted.has(session.id)
      ))
    : [];

  return JSON.stringify({
    sessions,
    deleted_ids,
  }, null, 2);
}

function CopyFileAtomicIfMissing_(src, dst, adopted, skipped_existing, dst_root) {
  const st = EnsureWritableDestination_(src, dst, skipped_existing, dst_root);
  if (!st || !st.isFile()) return;
  mkdirSync(dirname(dst), { recursive: true });
  const tmp = TempPath_(dst);
  try {
    copyFileSync(src, tmp);
    FsyncFileBestEffort_(tmp);
    renameSync(tmp, dst);
    adopted.push(dst);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

function CopyPathIfMissing_(src, dst, adopted, skipped_existing, dst_root) {
  if (!existsSync(src)) return;
  const src_st = lstatSync(src);
  if (src_st.isSymbolicLink()) return;
  if (!IsInside_(dst_root, dst)) return;
  if (HasSymlinkAncestor_(dst_root, dst)) {
    skipped_existing.push(dst);
    return;
  }

  if (src_st.isDirectory() && PathExistsNoFollow_(dst)) {
    const dst_st = lstatSync(dst);
    if (dst_st.isDirectory() && !dst_st.isSymbolicLink()) {
      for (const entry of readdirSync(src)) {
        CopyPathIfMissing_(join(src, entry), join(dst, entry), adopted, skipped_existing, dst_root);
      }
      return;
    }
    skipped_existing.push(dst);
    return;
  }

  const st = EnsureWritableDestination_(src, dst, skipped_existing, dst_root);
  if (!st) return;

  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    adopted.push(dst);
    for (const entry of readdirSync(src)) {
      CopyPathIfMissing_(join(src, entry), join(dst, entry), adopted, skipped_existing, dst_root);
    }
    return;
  }

  if (st.isFile()) {
    CopyFileAtomicIfMissing_(src, dst, adopted, skipped_existing, dst_root);
  }
}

function CopySessionsJsonIfMissing_(src, dst, adopted, skipped_existing, dst_root) {
  const st = EnsureWritableDestination_(src, dst, skipped_existing, dst_root);
  if (!st || !st.isFile()) return;
  AtomicWriteFileSync_(dst, NormalizeSessionsJson_(src));
  adopted.push(dst);
}

function AdoptClaudeUserConfig_(config, legacy_home, result) {
  const legacy_claude_dir = join(legacy_home, ".claude");
  const canonical_claude_dir = resolve(config.claude_config_dir);
  if (!IsTrustedLegacyDir_(legacy_claude_dir)) return;

  for (const file_name of USER_CONFIG_FILES) {
    CopyPathIfMissing_(
      join(legacy_claude_dir, file_name),
      join(canonical_claude_dir, file_name),
      result.adopted,
      result.skipped_existing,
      canonical_claude_dir,
    );
  }

  for (const dir_name of USER_CONFIG_DIRS) {
    CopyPathIfMissing_(
      join(legacy_claude_dir, dir_name),
      join(canonical_claude_dir, dir_name),
      result.adopted,
      result.skipped_existing,
      canonical_claude_dir,
    );
  }
}

function AdoptWebData_(config, legacy_home, result) {
  const legacy_data_dir = join(legacy_home, ".sessionDae");
  const canonical_data_dir = resolve(config.data_dir);
  if (!IsTrustedLegacyDir_(legacy_data_dir)) return;

  result.legacy_data_dirs.push(legacy_data_dir);

  for (const file_name of WEB_DATA_FILES) {
    const copy_fn = file_name === "sessions.json"
      ? CopySessionsJsonIfMissing_
      : CopyPathIfMissing_;
    copy_fn(
      join(legacy_data_dir, file_name),
      join(canonical_data_dir, file_name),
      result.adopted,
      result.skipped_existing,
      canonical_data_dir,
    );
  }

  for (const dir_name of WEB_DATA_DIRS) {
    CopyPathIfMissing_(
      join(legacy_data_dir, dir_name),
      join(canonical_data_dir, dir_name),
      result.adopted,
      result.skipped_existing,
      canonical_data_dir,
    );
  }
}

function AdoptProjects_(config, legacy_home, result) {
  const legacy_projects_dir = join(legacy_home, ".claude", "projects");
  const canonical_projects_dir = resolve(config.projects_dir || join(config.claude_config_dir, "projects"));
  if (!IsTrustedLegacyDir_(legacy_projects_dir)) return;

  result.legacy_projects_roots.push(legacy_projects_dir);
  CopyPathIfMissing_(
    legacy_projects_dir,
    canonical_projects_dir,
    result.adopted,
    result.skipped_existing,
    canonical_projects_dir,
  );
}

function ReadTeamIndex_(path) {
  try {
    const data = JSON.parse(readFileSync(path, "utf-8"));
    return Array.isArray(data?.teams) ? data.teams : [];
  } catch {
    return [];
  }
}

function MergeTeamIndex_(src, dst, adopted, skipped_existing, dst_root) {
  if (!existsSync(src)) return;
  const src_st = lstatSync(src);
  if (!src_st.isFile() || src_st.isSymbolicLink()) return;
  if (!IsInside_(dst_root, dst) || HasSymlinkAncestor_(dst_root, dst)) {
    skipped_existing.push(dst);
    return;
  }

  const legacy_teams = ReadTeamIndex_(src);
  const canonical_teams = PathExistsNoFollow_(dst) ? ReadTeamIndex_(dst) : [];
  const seen = new Set(canonical_teams.map((team) => team?.id).filter(Boolean));
  const merged = [...canonical_teams];
  for (const team of legacy_teams) {
    if (!team || typeof team !== "object" || Array.isArray(team) || !team.id || seen.has(team.id)) continue;
    merged.push(team);
    seen.add(team.id);
  }

  if (!PathExistsNoFollow_(dst)) {
    AtomicWriteFileSync_(dst, JSON.stringify({ teams: merged }, null, 2));
    adopted.push(dst);
    return;
  }

  const dst_st = lstatSync(dst);
  if (!dst_st.isFile() || dst_st.isSymbolicLink()) {
    skipped_existing.push(dst);
    return;
  }
  if (merged.length !== canonical_teams.length) {
    AtomicWriteFileSync_(dst, JSON.stringify({ teams: merged }, null, 2));
    adopted.push(dst);
  }
}

function AdoptTeams_(config, legacy_home, result) {
  const legacy_teams_dir = join(legacy_home, ".claude", "teams");
  const canonical_teams_dir = resolve(config.teams_root || join(config.claude_config_dir, "teams"));
  if (!IsTrustedLegacyDir_(legacy_teams_dir)) return;

  result.legacy_teams_roots.push(legacy_teams_dir);
  MergeTeamIndex_(
    join(legacy_teams_dir, "index.json"),
    join(canonical_teams_dir, "index.json"),
    result.adopted,
    result.skipped_existing,
    canonical_teams_dir,
  );

  for (const entry of readdirSync(legacy_teams_dir)) {
    if (entry === "index.json") continue;
    CopyPathIfMissing_(
      join(legacy_teams_dir, entry),
      join(canonical_teams_dir, entry),
      result.adopted,
      result.skipped_existing,
      canonical_teams_dir,
    );
  }
}

export function RunContainerHomeAdoption({ config, legacy_homes = [], root_container_workspace } = {}) {
  const result = EmptyResult_();
  const legacy_home = RootContainerLegacyHome_({ config, legacy_homes, root_container_workspace });
  if (!legacy_home) return result;

  const resolved_legacy_home = resolve(legacy_home);
  AdoptClaudeUserConfig_(config, resolved_legacy_home, result);
  AdoptWebData_(config, resolved_legacy_home, result);
  AdoptProjects_(config, resolved_legacy_home, result);
  AdoptTeams_(config, resolved_legacy_home, result);
  return result;
}
