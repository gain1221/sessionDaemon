// web/server/startup/logging.mjs
//
// Pure startup logging helpers. These functions only emit already-computed
// values and must not read or write disk, start services, or mutate boot state.

export function LogStartupSummary({ config, providers }) {
  console.log(`[server] sessionDae — multi-session`);
  console.log(`[server] CLI:  ${config.cli_path}`);
  console.log(`[server] Data: ${config.data_dir}`);
  console.log(`[server] Static: ${config.client_dist}`);
  for (const p of providers) {
    console.log(`[server] API Provider: ${p.name} (${p.id}) → ${p.base_url}`);
  }
}

export function LogServerVersion(server_version) {
  console.log(`[server] Version: ${server_version}`);
}
