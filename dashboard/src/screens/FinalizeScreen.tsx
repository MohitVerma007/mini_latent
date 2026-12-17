import { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import type { ApiResponse, SessionStatusResponse } from '../lib/api';
import type { StreamName } from '../lib/registry';
import { manifestJson, sessionManifestSha256 } from '../lib/sessionManifest';
import {
  Card,
  EndpointFooter,
  JsonExpander,
  MonoValue,
  ResponseBanner,
  btnPrimary,
  btnSecondary,
  inputCls,
} from '../components/ui';

function flipLastHexChar(hex: string): string {
  const last = hex.slice(-1).toLowerCase();
  const replacement = last === '0' ? '1' : '0';
  return `${hex.slice(0, -1)}${replacement}`;
}

export function FinalizeScreen() {
  const {
    api,
    tenantValid,
    currentTenantData,
    selectedSessionId,
    setSelectedSessionId,
    markSessionEntry,
    navigateTo,
  } = useApp();

  const sessionId = selectedSessionId || currentTenantData.sessions[0]?.id || '';
  const session = currentTenantData.sessions.find((s) => s.id === sessionId);

  const [manifestHash, setManifestHash] = useState<string>('');
  const [canonicalText, setCanonicalText] = useState<string>('[]');
  const [serverStatus, setServerStatus] = useState<SessionStatusResponse | null>(null);
  const [finalizeRes, setFinalizeRes] = useState<ApiResponse<unknown> | null>(null);
  const [finalizeNetErr, setFinalizeNetErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const compute = async () => {
      if (!session) {
        setManifestHash('');
        setCanonicalText('[]');
        return;
      }
      const chunks = session.chunks.map((c) => ({
        stream: c.stream,
        idx: c.idx,
        sha256: c.sha256,
        bytes: c.bytes,
      }));
      const json = manifestJson(chunks);
      const hash = await sessionManifestSha256(chunks);
      if (!active) return;
      setCanonicalText(json);
      setManifestHash(hash);
    };
    void compute();
    return () => {
      active = false;
    };
  }, [session]);

  useEffect(() => {
    if (!sessionId) {
      setServerStatus(null);
      return;
    }
    void api.getSession(sessionId).then((res) => {
      if (res.status === 200 && res.body) setServerStatus(res.body);
    });
  }, [api, sessionId]);

  const sendFinalize = async (hashToSend: string) => {
    if (!sessionId) return;
    setBusy(true);
    setFinalizeNetErr(null);
    try {
      const res = await api.finalizeSession(sessionId, hashToSend);
      setFinalizeRes(res);
      if (res.status === 200) {
        markSessionEntry(sessionId, { serverState: 'FINALIZED' });
        const latest = await api.getSession(sessionId);
        if (latest.status === 200 && latest.body) setServerStatus(latest.body);
      }
    } catch (err) {
      setFinalizeNetErr(err instanceof Error ? err.message : 'Network error');
    } finally {
      setBusy(false);
    }
  };

  const incompleteMissing =
    finalizeRes?.status === 409 &&
    typeof finalizeRes.body === 'object' &&
    finalizeRes.body !== null &&
    (finalizeRes.body as { error?: string }).error === 'incomplete'
      ? ((finalizeRes.body as { missing?: Partial<Record<StreamName, number[]>> }).missing ?? null)
      : null;

  const mismatchWarning =
    finalizeRes?.status === 409 &&
    typeof finalizeRes.body === 'object' &&
    finalizeRes.body !== null &&
    (finalizeRes.body as { error?: string }).error === 'manifest_mismatch';

  const expectedMap = serverStatus?.expected ?? session?.expected ?? {};

  return (
    <div className="space-y-4">
      <Card
        title="Finalize Session"
        subtitle="POST /v1/sessions/:id/finalize — computes canonical chunk manifest SHA-256 and locks session"
        actions={
          sessionId && (
            <button
              type="button"
              onClick={() => navigateTo('slice', { sessionId })}
              className={btnSecondary}
            >
              Open in Slice Explorer
            </button>
          )
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-xs">
            <span className="mb-1 block font-medium">Session</span>
            <select
              value={sessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className={`${inputCls} font-mono`}
            >
              <option value="">-- Select session --</option>
              {currentTenantData.sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id} ({s.serverState})
                </option>
              ))}
            </select>
          </label>

          <div className="text-xs">
            <span className="mb-1 block font-medium">Computed manifest_sha256</span>
            <div className="flex h-8 items-center rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 dark:border-zinc-800 dark:bg-zinc-950">
              {manifestHash ? <MonoValue value={manifestHash} full /> : <span className="text-zinc-500">N/A</span>}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!sessionId || !manifestHash || busy || !tenantValid}
            onClick={() => void sendFinalize(manifestHash)}
            className={btnPrimary}
          >
            {busy ? 'Sending…' : 'Finalize with Computed Hash'}
          </button>
          <button
            type="button"
            disabled={!sessionId || !manifestHash || busy || !tenantValid}
            onClick={() => void sendFinalize(flipLastHexChar(manifestHash))}
            className={btnSecondary}
          >
            Send Wrong Hash (409)
          </button>
          <button
            type="button"
            disabled={!sessionId || !manifestHash || busy || !tenantValid}
            onClick={() => void sendFinalize(manifestHash)}
            className={btnSecondary}
          >
            Identical Retry (200)
          </button>
          <button
            type="button"
            disabled={!sessionId || !manifestHash || busy || !tenantValid}
            onClick={() => void sendFinalize(flipLastHexChar(manifestHash))}
            className={btnSecondary}
          >
            Different-Hash Retry (409)
          </button>
        </div>

        {(finalizeRes || finalizeNetErr) && (
          <div className="mt-4">
            <ResponseBanner
              response={finalizeRes}
              networkError={finalizeNetErr}
              successText="200 OK (empty body) — Session is FINALIZED."
            />
          </div>
        )}

        {mismatchWarning && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/15 p-3 text-xs text-amber-800 dark:text-amber-200">
            Server reported <code className="font-mono">manifest_mismatch</code>. Note: local registry may differ
            from server chunks if chunks were uploaded outside this browser; compare expected counts or inspect
            canonical JSON below without guessing.
          </div>
        )}

        {incompleteMissing && (
          <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
            <div className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
              Missing Chunks Reported by Server (409 incomplete)
            </div>
            <div className="space-y-2">
              {(Object.keys(expectedMap) as StreamName[]).map((stream) => {
                const total = expectedMap[stream] ?? 0;
                const missingList = new Set(incompleteMissing[stream] ?? []);
                return (
                  <div key={stream} className="flex flex-wrap items-center gap-2">
                    <span className="w-10 font-mono text-xs font-semibold">{stream}</span>
                    <div className="flex flex-wrap gap-1">
                      {Array.from({ length: total }, (_, idx) => {
                        const isMissing = missingList.has(idx);
                        return (
                          <span
                            key={idx}
                            className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                              isMissing
                                ? 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
                                : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {idx} {isMissing ? 'miss' : 'ok'}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <JsonExpander title="canonical manifest JSON" data={canonicalText} />
      </Card>

      <Card
        title="Local Chunk Manifest Table"
        subtitle={
          session
            ? `${session.chunks.length} locally recorded chunks for this session`
            : 'No session selected'
        }
      >
        {!session || session.chunks.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">
            No locally recorded chunks for this session yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                  <th className="py-2 pr-3">Stream</th>
                  <th className="py-2 pr-3">Idx</th>
                  <th className="py-2 pr-3">Bytes</th>
                  <th className="py-2 pr-3">tMin</th>
                  <th className="py-2 pr-3">tMax</th>
                  <th className="py-2">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 font-mono dark:divide-zinc-800">
                {session.chunks.map((c) => (
                  <tr key={`${c.stream}-${c.idx}`}>
                    <td className="py-1.5 pr-3">{c.stream}</td>
                    <td className="py-1.5 pr-3">{c.idx}</td>
                    <td className="py-1.5 pr-3">{c.bytes}</td>
                    <td className="py-1.5 pr-3">{c.tMin}</td>
                    <td className="py-1.5 pr-3">{c.tMax}</td>
                    <td className="py-1.5">
                      <MonoValue value={c.sha256} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <EndpointFooter endpoints={['GET /v1/sessions/:id', 'POST /v1/sessions/:id/finalize']} />
    </div>
  );
}
