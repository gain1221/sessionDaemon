// web/server/services/long-task-loader.mjs
//
// Long tasks load only on an instance that enabled them (SESSIONDAE_LONG_TASKS=1). The server imports this file, never
// the long-task modules themselves: a fault anywhere among those cannot stop a server that does not use them, and one
// that does starts without them, saying why. With the server's context, steps run the server's sessionDae CLI with the
// default provider's endpoint and credential and the installed plugins, read afresh at each step (as headless runs do).

export async function LoadLongTasks(config, { ctx = null, load = () => import("./long-task-service.mjs"), log = console, deps = {} } = {}) {
  if (!config?.long_tasks?.enabled) return null;
  try {
    const { CreateLongTaskService } = await load();
    const extra = ctx && !deps.executors ? { executors: await ServerExecutors_(ctx) } : {};
    return CreateLongTaskService({ cfg: config.long_tasks, ...extra, ...deps });
  } catch (e) {
    log.error?.(`[server] Long tasks unavailable: ${e?.message ?? e}`);
    return null;
  }
}

// The model endpoint and its credential for a step (spec §4.2). BuildProviderEnv carries both in key and local-provider
// modes. In canon mode it carries the endpoint and a placeholder key: interactive and headless sessions get the real
// token from the CLI's own ~/.claude/settings.json, which a step — its config dir isolated and empty — never reads, so
// it was refused (401 at the gateway, s53 2026-10-28). The token is taken where those sessions take it, at each step
// (a re-login applies to the next one), with the endpoint it was issued for.
export function StepProviderEnv(ctx, { BuildProviderEnv, GetProvider, ReadLocalProviderConfig }) {
  const env = BuildProviderEnv(ctx, GetProvider(ctx, null));
  if (env.ANTHROPIC_AUTH_TOKEN) return env;
  const own = ReadLocalProviderConfig(ctx.config.effective_home);
  if (!own.ok || !own.token) return env;
  return { ...env, ANTHROPIC_BASE_URL: own.base_url, ANTHROPIC_AUTH_TOKEN: own.token, ANTHROPIC_API_KEY: own.token };
}

async function ServerExecutors_(ctx) {
  const [{ CreateExecutors }, provider, { ReadLocalProviderConfig }, { GetInstalledPluginDirs_ }] = await Promise.all([
    import("./long-task-executors.mjs"),
    import("./provider.mjs"),
    import("./local-provider-credential-store.mjs"),
    import("./plugin-discovery.mjs"),
  ]);
  const mods = { BuildProviderEnv: provider.BuildProviderEnv, GetProvider: provider.GetProvider, ReadLocalProviderConfig };
  return CreateExecutors({
    cli_path: ctx.config.cli_path,
    provider_env: () => StepProviderEnv(ctx, mods),
    plugin_dirs: () => GetInstalledPluginDirs_(ctx.config.canonical_home),
  });
}
