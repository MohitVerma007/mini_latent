import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import type {
  ApiResponse,
  DatasetManifestResponse,
  MetricsJsonResponse,
  VerifyDatasetResponse,
} from '../lib/api';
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

interface DeterminismCheck {
  name: string;
  pass: boolean;
  detail: string;
}

function readExportCounters(m: MetricsJsonResponse | null): { ok: number; noop: number; error: number } {
  return {
    ok: m?.counters['dataset_exports_total{outcome="ok"}'] ?? 0,
    noop: m?.counters['dataset_exports_total{outcome="noop"}'] ?? 0,
    error: m?.counters['dataset_exports_total{outcome="error"}'] ?? 0,
  };
}

export function DatasetsScreen() {
  const {
    api,
    tenantValid,
    currentTenantData,
    selectedSessionId,
    selectedDatasetId,
    setSelectedDatasetId,
    addDatasetEntry,
  } = useApp();

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    selectedSessionId ? [selectedSessionId] : [],
  );
  const [t0, setT0] = useState('1700000000000000000');
  const [t1, setT1] = useState('1700000002000000000');
  const [streams, setStreams] = useState<Record<StreamName, boolean>>({
    cam: true,
    imu: true,
    log: false,
  });

  const [exportBusy, setExportBusy] = useState(false);
  const [exportRes, setExportRes] = useState<ApiResponse<unknown> | null>(null);
  const [exportNetErr, setExportNetErr] = useState<string | null>(null);
  const [exportMetricNote, setExportMetricNote] = useState<string | null>(null);

  const [detBusy, setDetBusy] = useState(false);
  const [detResults, setDetResults] = useState<DeterminismCheck[]>([]);

  const [addById, setAddById] = useState('');
  const [manifest, setManifest] = useState<DatasetManifestResponse | null>(null);
  const [manifestRes, setManifestRes] = useState<ApiResponse<unknown> | null>(null);
  const [verifyReport, setVerifyReport] = useState<VerifyDatasetResponse | null>(null);
  const [verifyRes, setVerifyRes] = useState<ApiResponse<unknown> | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const activeDatasetId =
    selectedDatasetId && currentTenantData.datasets.some((d) => d.id === selectedDatasetId)
      ? selectedDatasetId
      : currentTenantData.datasets[0]?.id ?? '';

  useEffect(() => {
    if (selectedSessionId && !selectedIds.includes(selectedSessionId)) {
      setSelectedIds((prev) => (prev.length === 0 ? [selectedSessionId] : prev));
    }
  }, [selectedSessionId]);

  useEffect(() => {
    if (!activeDatasetId) {
      setManifest(null);
      setManifestRes(null);
      setVerifyReport(null);
      setVerifyRes(null);
      return;
    }
    void api.getDataset(activeDatasetId).then((res) => {
      setManifestRes(res);
      if (res.status === 200 && res.body) setManifest(res.body);
      else setManifest(null);
    });
    setVerifyReport(null);
    setVerifyRes(null);
  }, [api, activeDatasetId]);

  const fillRangeFromSelected = () => {
    const chosen = currentTenantData.sessions.filter((s) => selectedIds.includes(s.id));
    const chunks = chosen.flatMap((s) => s.chunks);
    if (chunks.length === 0) return;
    const min = chunks.map((c) => BigInt(c.tMin)).reduce((a, b) => (a < b ? a : b));
    const max = chunks.map((c) => BigInt(c.tMax)).reduce((a, b) => (a > b ? a : b));
    setT0(min.toString());
    setT1((max + 1n).toString());
  };

  const activeStreamList = STREAMS.filter((s) => streams[s]);

  const handleExport = async () => {
    setExportBusy(true);
    setExportNetErr(null);
    setExportMetricNote(null);
    try {
      const beforeM = await api.getMetricsJson(true).catch(() => null);
      const beforeC = readExportCounters(beforeM?.status === 200 ? beforeM.body : null);

      const res = await api.createDataset({
        session_ids: selectedIds,
        t0: t0.trim(),
        t1: t1.trim(),
        streams: activeStreamList,
      });
      setExportRes(res);

      const afterM = await api.getMetricsJson(true).catch(() => null);
      const afterC = readExportCounters(afterM?.status === 200 ? afterM.body : null);

      if (res.status === 200 && res.body?.dataset_id) {
        const dOk = afterC.ok - beforeC.ok;
        const dNoop = afterC.noop - beforeC.noop;
        setExportMetricNote(
          dOk > 0
            ? `dataset_exports_total{outcome="ok"} +${dOk} (new export)`
            : dNoop > 0
              ? `dataset_exports_total{outcome="noop"} +${dNoop} (repeat / deterministic hit)`
              : 'Metrics delta unavailable',
        );
        addDatasetEntry({
          id: res.body.dataset_id,
          sessionIds: selectedIds,
          t0: t0.trim(),
          t1: t1.trim(),
          streams: activeStreamList,
          createdAt: new Date().toISOString(),
        });
        setSelectedDatasetId(res.body.dataset_id);
      }
    } catch (err) {
      setExportNetErr(err instanceof Error ? err.message : 'Network error');
    } finally {
      setExportBusy(false);
    }
  };

  const handleDeterminismChecks = async () => {
    if (selectedIds.length === 0) return;
    setDetBusy(true);
    const checks: DeterminismCheck[] = [];
    try {
      const r1 = await api.createDataset({
        session_ids: selectedIds,
        t0: t0.trim(),
        t1: t1.trim(),
        streams: activeStreamList,
      });
      const r2 = await api.createDataset({
        session_ids: selectedIds,
        t0: t0.trim(),
        t1: t1.trim(),
        streams: activeStreamList,
      });
      const id1 = r1.status === 200 ? r1.body?.dataset_id : undefined;
      const id2 = r2.status === 200 ? r2.body?.dataset_id : undefined;
      checks.push({
        name: 'Export twice (identical request -> same dataset_id)',
        pass: Boolean(id1 && id2 && id1 === id2),
        detail: id1 && id2 ? `${id1.slice(0, 12)}… vs ${id2.slice(0, 12)}…` : `Statuses: ${r1.status}, ${r2.status}`,
      });

      const shuffled =
        selectedIds.length >= 2 ? [...selectedIds].reverse() : [selectedIds[0]!, selectedIds[0]!];
      const rShuf = await api.createDataset({
        session_ids: shuffled,
        t0: t0.trim(),
        t1: t1.trim(),
        streams: activeStreamList,
      });
      const idShuf = rShuf.status === 200 ? rShuf.body?.dataset_id : undefined;
      checks.push({
        name:
          selectedIds.length >= 2
            ? 'Shuffled session_ids -> same dataset_id'
            : 'Duplicate session_ids [id, id] -> same dataset_id (select >=2 for order shuffle)',
        pass: Boolean(id1 && idShuf && id1 === idShuf),
        detail: id1 && idShuf ? `${id1.slice(0, 12)}… vs ${idShuf.slice(0, 12)}…` : `Status: ${rShuf.status}`,
      });

      const t0Plus1 = (BigInt(t0.trim()) + 1n).toString();
      const rDiff = await api.createDataset({
        session_ids: selectedIds,
        t0: t0Plus1,
        t1: t1.trim(),
        streams: activeStreamList,
      });
      const idDiff = rDiff.status === 200 ? rDiff.body?.dataset_id : undefined;
      checks.push({
        name: 't0 + 1 -> different dataset_id',
        pass: Boolean(id1 && idDiff && id1 !== idDiff),
        detail: id1 && idDiff ? `${id1.slice(0, 12)}… != ${idDiff.slice(0, 12)}…` : `Status: ${rDiff.status}`,
      });

      if (id1) {
        addDatasetEntry({
          id: id1,
          sessionIds: selectedIds,
          t0: t0.trim(),
          t1: t1.trim(),
          streams: activeStreamList,
          createdAt: new Date().toISOString(),
        });
        setSelectedDatasetId(id1);
      }
      setDetResults(checks);
    } finally {
      setDetBusy(false);
    }
  };

  const handleAddDatasetById = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = addById.trim();
    if (!id) return;
    const res = await api.getDataset(id);
    setManifestRes(res);
    if (res.status === 200 && res.body) {
      addDatasetEntry({
        id,
        sessionIds: res.body.sources.map((s) => s.session_id),
        t0: res.body.query.t0,
        t1: res.body.query.t1,
        streams: res.body.query.streams,
        createdAt: new Date().toISOString(),
      });
      setSelectedDatasetId(id);
      setManifest(res.body);
      setAddById('');
    }
  };

  const handleVerify = async () => {
    if (!activeDatasetId) return;
    setVerifyBusy(true);
    try {
      const res = await api.verifyDataset(activeDatasetId);
      setVerifyRes(res);
      if (res.status === 200 && res.body) {
        setVerifyReport(res.body);
      } else {
        setVerifyReport(null);
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Card
            title="Export Dataset"
            subtitle="POST /v1/datasets — reproducible export across FINALIZED sessions"
            actions={
              <button
                type="button"
                onClick={fillRangeFromSelected}
                disabled={selectedIds.length === 0}
                className={btnSecondary}
              >
                Use Selected Bounds
              </button>
            }
          >
            <div className="space-y-3">
              <div>
                <div className="mb-1 text-xs font-medium">Source Sessions (from registry)</div>
                {currentTenantData.sessions.length === 0 ? (
                  <p className="text-xs text-zinc-500">No sessions in registry yet.</p>
                ) : (
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
                    {currentTenantData.sessions.map((s) => (
                      <label key={s.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-2 font-mono">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(s.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) =>
                                e.target.checked
                                  ? [...prev, s.id]
                                  : prev.filter((item) => item !== s.id),
                              )
                            }
                          />
                          <span className="truncate" title={s.id}>
                            {s.id}
                          </span>
                        </span>
                        <Badge tone={s.serverState === 'FINALIZED' ? 'green' : 'amber'}>
                          {s.serverState}
                        </Badge>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs">
                  <span className="mb-1 block font-medium">t0 (decimal string)</span>
                  <input
                    type="text"
                    value={t0}
                    onChange={(e) => setT0(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </label>
                <label className="block text-xs">
                  <span className="mb-1 block font-medium">t1 (decimal string)</span>
                  <input
                    type="text"
                    value={t1}
                    onChange={(e) => setT1(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </label>
              </div>

              <div className="flex items-center gap-3 text-xs">
                <span className="font-medium">Streams:</span>
                {STREAMS.map((s) => (
                  <label key={s} className="flex items-center gap-1.5 font-mono">
                    <input
                      type="checkbox"
                      checked={streams[s]}
                      onChange={(e) => setStreams((p) => ({ ...p, [s]: e.target.checked }))}
                    />
                    {s}
                  </label>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || exportBusy || !tenantValid}
                  onClick={() => void handleExport()}
                  className={btnPrimary}
                >
                  {exportBusy ? 'Exporting…' : 'Export Dataset'}
                </button>
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || detBusy || !tenantValid}
                  onClick={() => void handleDeterminismChecks()}
                  className={btnSecondary}
                >
                  {detBusy ? 'Testing…' : 'Run Determinism Suite'}
                </button>
              </div>

              {exportMetricNote && (
                <div className="rounded bg-indigo-500/10 px-2.5 py-1.5 font-mono text-xs text-indigo-700 dark:text-indigo-300">
                  {exportMetricNote}
                </div>
              )}

              {(exportRes || exportNetErr) && (
                <ResponseBanner
                  response={exportRes}
                  networkError={exportNetErr}
                  successText="Dataset exported."
                />
              )}

              {detResults.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-xs font-semibold">Determinism Verification</div>
                  {detResults.map((c, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-2 rounded border border-zinc-200 px-2.5 py-1.5 text-xs dark:border-zinc-800"
                    >
                      <div>
                        <div className="font-medium">{c.name}</div>
                        <div className="font-mono text-[11px] text-zinc-500">{c.detail}</div>
                      </div>
                      <Badge tone={c.pass ? 'green' : 'red'}>{c.pass ? 'PASS' : 'FAIL'}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>

          <Card title="Saved Datasets (Registry)" subtitle="Add by dataset_id or pick a saved export">
            <form onSubmit={(e) => void handleAddDatasetById(e)} className="mb-3 flex gap-2">
              <input
                type="text"
                value={addById}
                onChange={(e) => setAddById(e.target.value)}
                placeholder="Paste 64-hex dataset_id…"
                className={`${inputCls} font-mono`}
              />
              <button type="submit" disabled={!tenantValid} className={btnSecondary}>
                Add by ID
              </button>
            </form>

            {currentTenantData.datasets.length === 0 ? (
              <p className="py-4 text-center text-xs text-zinc-500">No datasets recorded yet.</p>
            ) : (
              <ul className="max-h-60 space-y-1.5 overflow-y-auto">
                {currentTenantData.datasets.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedDatasetId(d.id)}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left text-xs ${
                        d.id === activeDatasetId
                          ? 'border-indigo-500 bg-indigo-500/10'
                          : 'border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-950'
                      }`}
                    >
                      <div className="truncate font-mono font-medium" title={d.id}>
                        {d.id}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {d.sessionIds.length} session(s) · {d.streams.join(',')} · [{d.t0}, {d.t1})
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-4 lg:col-span-7">
          <Card
            title="Provenance Manifest & Integrity Verify"
            subtitle={activeDatasetId ? <MonoValue value={activeDatasetId} full /> : 'Select or export a dataset'}
            actions={
              activeDatasetId && (
                <button
                  type="button"
                  disabled={verifyBusy}
                  onClick={() => void handleVerify()}
                  className={btnPrimary}
                >
                  {verifyBusy ? 'Verifying…' : 'Verify Dataset (GET /verify)'}
                </button>
              )
            }
          >
            {verifyReport && (
              <div
                className={`mb-4 rounded-lg border p-3 text-xs ${
                  verifyReport.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10'
                    : 'border-red-500/40 bg-red-500/15'
                }`}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold">
                    {verifyReport.ok
                      ? 'PASS — All 4 integrity checks succeeded'
                      : 'TAMPER DETECTED (ok=false, HTTP 200) — Integrity verification failed'}
                  </span>
                  <Badge tone={verifyReport.ok ? 'green' : 'red'}>
                    {verifyReport.ok ? 'PASS' : 'TAMPER DETECTED'}
                  </Badge>
                </div>
                <div className="space-y-1.5">
                  {verifyReport.checks.map((chk) => (
                    <div
                      key={chk.name}
                      className="flex items-start justify-between gap-2 rounded bg-white/70 px-2.5 py-1.5 dark:bg-zinc-950/70"
                    >
                      <div>
                        <div className="font-mono font-semibold">{chk.name}</div>
                        <div className="text-zinc-600 dark:text-zinc-400">{chk.detail}</div>
                      </div>
                      <Badge tone={chk.ok ? 'green' : 'red'}>{chk.ok ? 'OK' : 'FAIL'}</Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {verifyRes && verifyRes.status !== 200 && (
              <div className="mb-4">
                <ResponseBanner response={verifyRes} />
              </div>
            )}

            {manifest ? (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-zinc-200 p-2.5 text-xs dark:border-zinc-800">
                    <div className="text-zinc-500">schema_version</div>
                    <div className="font-mono text-sm font-bold">{manifest.schema_version}</div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-2.5 text-xs dark:border-zinc-800">
                    <div className="text-zinc-500">records_count</div>
                    <div className="font-mono text-sm font-bold">{manifest.output.records_count}</div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 p-2.5 text-xs dark:border-zinc-800">
                    <div className="text-zinc-500">content_sha256</div>
                    <div className="mt-0.5">
                      <MonoValue value={manifest.output.content_sha256} />
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                  <div className="font-semibold">Query Provenance</div>
                  <div className="mt-1 font-mono text-zinc-600 dark:text-zinc-400">
                    t0={manifest.query.t0} · t1={manifest.query.t1} · streams={manifest.query.streams.join(',')}
                  </div>
                </div>

                <div className="space-y-3">
                  {manifest.sources.map((src) => (
                    <div key={src.session_id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold">Source Session: </span>
                          <MonoValue value={src.session_id} />
                        </div>
                        <div>
                          <span className="text-zinc-500">manifest: </span>
                          <MonoValue value={src.session_manifest_sha256} />
                        </div>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left font-mono text-xs">
                          <thead>
                            <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                              <th className="py-1 pr-3">stream</th>
                              <th className="py-1 pr-3">idx</th>
                              <th className="py-1 pr-3">bytes</th>
                              <th className="py-1">sha256</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {src.chunks.map((c) => (
                              <tr key={`${c.stream}-${c.idx}`}>
                                <td className="py-1 pr-3">{c.stream}</td>
                                <td className="py-1 pr-3">{c.idx}</td>
                                <td className="py-1 pr-3">{c.bytes}</td>
                                <td className="py-1">
                                  <MonoValue value={c.sha256} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              manifestRes &&
              manifestRes.status !== 200 && <ResponseBanner response={manifestRes} />
            )}
          </Card>
        </div>
      </div>

      <EndpointFooter
        endpoints={[
          'POST /v1/datasets',
          'GET /v1/datasets/:id',
          'GET /v1/datasets/:id/verify',
          'GET /metrics.json',
        ]}
      />
    </div>
  );
}
