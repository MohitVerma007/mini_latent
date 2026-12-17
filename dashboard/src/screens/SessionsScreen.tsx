import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import type { ApiResponse, SessionStatusResponse } from '../lib/api';
import type { StreamName } from '../lib/registry';
import {
  Badge,
  Card,
  EndpointFooter,
  MonoValue,
  ResponseBanner,
  btnPrimary,
  btnSecondary,
  inputCls,
} from '../components/ui';

const STREAMS: StreamName[] = ['cam', 'imu', 'log'];

export function SessionsScreen() {
  const {
    api,
    tenant,
    tenantValid,
    registry,
    currentTenantData,
    upsertSessionEntry,
    markSessionEntry,
    importRegistryFromText,
    clearCurrentTenantRegistry,
    selectedSessionId,
    setSelectedSessionId,
    navigateTo,
  } = useApp();

  const [enabledStreams, setEnabledStreams] = useState<Record<StreamName, boolean>>({
    cam: true,
    imu: true,
    log: false,
  });
  const [counts, setCounts] = useState<Record<StreamName, number>>({ cam: 4, imu: 4, log: 2 });
  const [customUuid, setCustomUuid] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createRes, setCreateRes] = useState<ApiResponse<unknown> | null>(null);
  const [createNetErr, setCreateNetErr] = useState<string | null>(null);

  const [addByIdInput, setAddByIdInput] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusData, setStatusData] = useState<SessionStatusResponse | null>(null);
  const [statusRes, setStatusRes] = useState<ApiResponse<unknown> | null>(null);
  const [statusNetErr, setStatusNetErr] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [registryMsg, setRegistryMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeId =
    selectedSessionId && currentTenantData.sessions.some((s) => s.id === selectedSessionId)
      ? selectedSessionId
      : currentTenantData.sessions[0]?.id ?? '';

  const fetchSessionStatus = useCallback(
    async (id: string, isPoll = false) => {
      if (!id) return;
      setStatusBusy(true);
      setStatusNetErr(null);
      try {
        const res = await api.getSession(id, { isPoll });
        setStatusRes(res);
        if (res.status === 200 && res.body) {
          setStatusData(res.body);
          upsertSessionEntry({
            id: res.body.session_id,
            expected: res.body.expected,
            chunks: [],
            incidentTs: null,
            serverState: res.body.state,
            corrupt: res.body.corrupt,
            createdAt: new Date().toISOString(),
          });
          markSessionEntry(res.body.session_id, {
            serverState: res.body.state,
            corrupt: res.body.corrupt,
            expected: res.body.expected,
          });
        } else {
          setStatusData(null);
        }
      } catch (err) {
        setStatusNetErr(err instanceof Error ? err.message : 'Network error');
      } finally {
        setStatusBusy(false);
      }
    },
    [api, markSessionEntry, upsertSessionEntry],
  );

  useEffect(() => {
    if (activeId) {
      void fetchSessionStatus(activeId, false);
    } else {
      setStatusData(null);
      setStatusRes(null);
    }
  }, [activeId, fetchSessionStatus]);

  useEffect(() => {
    if (!autoRefresh || !activeId) return;
    const timer = window.setInterval(() => {
      void fetchSessionStatus(activeId, true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, activeId, fetchSessionStatus]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const streams: Partial<Record<StreamName, number>> = {};
    for (const s of STREAMS) {
      if (enabledStreams[s]) streams[s] = counts[s];
    }
    setCreateBusy(true);
    setCreateNetErr(null);
    try {
      const payload = customUuid.trim()
        ? { streams, session_id: customUuid.trim() }
        : { streams };
      const res = await api.createSession(payload);
      setCreateRes(res);
      if (res.status === 201 && res.body?.session_id) {
        upsertSessionEntry({
          id: res.body.session_id,
          expected: streams,
          chunks: [],
          incidentTs: null,
          serverState: 'OPEN',
          corrupt: false,
          createdAt: new Date().toISOString(),
        });
        setSelectedSessionId(res.body.session_id);
        setCustomUuid('');
      }
    } catch (err) {
      setCreateNetErr(err instanceof Error ? err.message : 'Network error');
    } finally {
      setCreateBusy(false);
    }
  };

  const handleAddById = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = addByIdInput.trim();
    if (!id) return;
    setSelectedSessionId(id);
    await fetchSessionStatus(id, false);
    setAddByIdInput('');
  };

  const handleExportRegistry = () => {
    const blob = new Blob([JSON.stringify(registry, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `minilatent-registry-${tenant}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importRegistryFromText(text);
      setRegistryMsg('Registry JSON imported.');
    } catch (err) {
      setRegistryMsg(err instanceof Error ? err.message : 'Invalid registry JSON');
    } finally {
      e.target.value = '';
    }
  };

  const selectedEntry = currentTenantData.sessions.find((s) => s.id === activeId);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Card title="Create Session" subtitle="POST /v1/sessions">
            <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
              <div className="space-y-2">
                <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Streams & expected chunk counts
                </div>
                {STREAMS.map((stream) => (
                  <div key={stream} className="flex items-center gap-3">
                    <label className="flex w-20 items-center gap-1.5 font-mono text-xs">
                      <input
                        type="checkbox"
                        checked={enabledStreams[stream]}
                        onChange={(e) =>
                          setEnabledStreams((prev) => ({ ...prev, [stream]: e.target.checked }))
                        }
                      />
                      {stream}
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={!enabledStreams[stream]}
                      value={counts[stream]}
                      onChange={(e) =>
                        setCounts((prev) => ({
                          ...prev,
                          [stream]: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      aria-label={`${stream} expected chunks`}
                      className={inputCls}
                    />
                  </div>
                ))}
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  Optional session_id (UUID)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customUuid}
                    onChange={(e) => setCustomUuid(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className={`${inputCls} font-mono`}
                  />
                  <button
                    type="button"
                    onClick={() => setCustomUuid(crypto.randomUUID())}
                    className={btnSecondary}
                  >
                    Generate
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={createBusy || !tenantValid}
                className={btnPrimary}
              >
                {createBusy ? 'Creating…' : 'Create Session'}
              </button>
            </form>

            {(createRes || createNetErr) && (
              <div className="mt-3">
                <ResponseBanner
                  response={createRes}
                  networkError={createNetErr}
                  successText="Session created and added to local registry."
                />
              </div>
            )}
          </Card>

          <Card
            title={`Client Registry (${tenant})`}
            subtitle="LocalStorage index (server has no list endpoint)"
            actions={
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={handleExportRegistry} className={btnSecondary}>
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={btnSecondary}
                >
                  Import JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={(e) => void handleImportFile(e)}
                />
                <button type="button" onClick={clearCurrentTenantRegistry} className={btnSecondary}>
                  Clear Tenant
                </button>
              </div>
            }
          >
            <form onSubmit={(e) => void handleAddById(e)} className="mb-3 flex gap-2">
              <input
                type="text"
                value={addByIdInput}
                onChange={(e) => setAddByIdInput(e.target.value)}
                placeholder="Add existing session UUID by ID…"
                className={`${inputCls} font-mono`}
              />
              <button type="submit" disabled={!tenantValid} className={btnSecondary}>
                Add by ID
              </button>
            </form>

            {registryMsg && <p className="mb-2 text-xs text-indigo-600 dark:text-indigo-300">{registryMsg}</p>}

            {currentTenantData.sessions.length === 0 ? (
              <p className="py-4 text-center text-xs text-zinc-500">
                No sessions in registry for tenant <code className="font-mono">{tenant}</code>.
              </p>
            ) : (
              <ul className="max-h-72 space-y-1.5 overflow-y-auto">
                {currentTenantData.sessions.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedSessionId(s.id)}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs ${
                        s.id === activeId
                          ? 'border-indigo-500 bg-indigo-500/10'
                          : 'border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-950'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono font-medium" title={s.id}>
                          {s.id}
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          {Object.entries(s.expected)
                            .map(([k, v]) => `${k}:${v}`)
                            .join(' · ')}{' '}
                          · {s.chunks.length} local chunks
                        </div>
                      </div>
                      <Badge
                        tone={
                          s.corrupt
                            ? 'red'
                            : s.serverState === 'FINALIZED'
                              ? 'green'
                              : s.serverState === 'OPEN'
                                ? 'amber'
                                : 'grey'
                        }
                      >
                        {s.corrupt ? 'CORRUPT' : s.serverState}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="lg:col-span-7">
          <Card
            title="Session Detail"
            subtitle={activeId ? <MonoValue value={activeId} full /> : 'Select or create a session'}
            actions={
              activeId && (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={autoRefresh}
                      onChange={(e) => setAutoRefresh(e.target.checked)}
                    />
                    Auto-refresh (2s)
                  </label>
                  <button
                    type="button"
                    disabled={statusBusy}
                    onClick={() => void fetchSessionStatus(activeId, false)}
                    className={btnSecondary}
                  >
                    Refresh
                  </button>
                </div>
              )
            }
          >
            {!activeId ? (
              <p className="py-12 text-center text-xs text-zinc-500">
                Create a session or add one by ID to inspect its live state.
              </p>
            ) : (
              <div className="space-y-4">
                {statusData && (
                  <>
                    {statusData.corrupt && (
                      <div className="rounded-lg border border-red-500/40 bg-red-500/15 p-3 text-xs font-medium text-red-700 dark:text-red-300">
                        CORRUPT SESSION DETECTED — server reconciliation flagged missing or damaged chunk blobs.
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-zinc-500">State:</span>
                        <Badge tone={statusData.state === 'FINALIZED' ? 'green' : 'amber'}>
                          {statusData.state}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => navigateTo('ingest', { sessionId: activeId })}
                          className={btnSecondary}
                        >
                          Ingest
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateTo('finalize', { sessionId: activeId })}
                          className={btnSecondary}
                        >
                          Finalize
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateTo('slice', { sessionId: activeId })}
                          className={btnSecondary}
                        >
                          Slice
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateTo('datasets', { sessionId: activeId })}
                          className={btnPrimary}
                        >
                          Export
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                        Expected vs Committed Chunks
                      </div>
                      {(Object.keys(statusData.expected) as StreamName[]).map((stream) => {
                        const expected = statusData.expected[stream] ?? 0;
                        const committed = statusData.committed[stream] ?? 0;
                        const pct = expected > 0 ? Math.min(100, Math.round((committed / expected) * 100)) : 0;
                        return (
                          <div key={stream} className="space-y-1">
                            <div className="flex justify-between font-mono text-xs">
                              <span>{stream}</span>
                              <span>
                                {committed} / {expected} ({pct}%)
                              </span>
                            </div>
                            <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                              <div
                                className={`h-full transition-all ${
                                  committed >= expected ? 'bg-emerald-500' : 'bg-indigo-500'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {selectedEntry && (
                      <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                        <div className="font-semibold">Local Registry Metadata</div>
                        <div className="mt-1 text-zinc-500">
                          Recorded chunks: {selectedEntry.chunks.length}
                          {selectedEntry.incidentTs && (
                            <>
                              {' '}
                              · Incident ts: <code className="font-mono">{selectedEntry.incidentTs}</code>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <ResponseBanner
                  response={statusRes}
                  networkError={statusNetErr}
                  successText="Fetched latest session status."
                />
              </div>
            )}
          </Card>
        </div>
      </div>

      <EndpointFooter endpoints={['POST /v1/sessions', 'GET /v1/sessions/:id']} />
    </div>
  );
}
