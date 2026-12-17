import { TENANT_REGEX, useApp } from '../context/AppContext';

export function Header() {
  const {
    serverUrl,
    setServerUrl,
    tenant,
    setTenant,
    tenantValid,
    health,
    checkHealth,
    registry,
    requestLogs,
    drawerOpen,
    setDrawerOpen,
  } = useApp();

  const dotClass =
    health.status === 'ok'
      ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]'
      : health.status === 'checking'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-red-500';

  const nonPollCount = requestLogs.filter((l) => !l.isPoll).length;

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/95 px-4 py-2.5 backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 font-mono text-xs font-bold text-white">
            ML
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight">MiniLatent Console</h1>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Time-aligned multi-sensor telemetry & dataset provenance UI
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void checkHealth()}
            title={`GET /healthz — ${health.detail ?? 'checking'} (${health.lastChecked ?? 'never'})`}
            className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-800"
          >
            <span className={`h-2.5 w-2.5 rounded-full ${dotClass}`} aria-hidden="true" />
            <span className="font-medium">
              {health.status === 'ok' ? 'Healthy' : health.status === 'checking' ? 'Checking' : 'Offline'}
            </span>
            {health.latencyMs !== undefined && (
              <span className="font-mono text-[11px] text-zinc-500">{health.latencyMs}ms</span>
            )}
          </button>

          <label className="flex items-center gap-1.5 text-xs">
            <span className="font-medium text-zinc-500 dark:text-zinc-400">Server</span>
            <input
              type="url"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="http://localhost:3000"
              aria-label="Server URL"
              className="w-48 rounded-lg border border-zinc-300 bg-white px-2 py-1 font-mono text-xs focus:border-indigo-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950"
            />
          </label>

          <label className="flex items-center gap-1.5 text-xs">
            <span className="font-medium text-zinc-500 dark:text-zinc-400">Tenant</span>
            <input
              type="text"
              list="minilatent-saved-tenants"
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              placeholder="demo"
              aria-label="X-Tenant header value"
              className={`w-32 rounded-lg border px-2 py-1 font-mono text-xs focus:outline-none dark:bg-zinc-950 ${
                tenantValid
                  ? 'border-zinc-300 bg-white focus:border-indigo-500 dark:border-zinc-700'
                  : 'border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
              }`}
            />
            <datalist id="minilatent-saved-tenants">
              {Array.from(new Set(['demo', ...registry.savedTenants]))
                .filter((t) => TENANT_REGEX.test(t))
                .map((t) => (
                  <option key={t} value={t} />
                ))}
            </datalist>
          </label>

          <button
            type="button"
            onClick={() => setDrawerOpen(!drawerOpen)}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
              drawerOpen
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700'
            }`}
          >
            Request Log ({nonPollCount}/{requestLogs.length})
          </button>
        </div>
      </div>
    </header>
  );
}
