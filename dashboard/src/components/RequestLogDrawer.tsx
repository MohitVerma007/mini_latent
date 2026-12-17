import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import type { RequestLogEntry } from '../lib/api';
import { CopyButton, StatusBadge, btnSecondary, inputCls } from './ui';

type StatusFilter = 'all' | '2xx' | '4xx' | '429' | '5xx' | 'net';

function matchesStatusFilter(status: number, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === '2xx') return status >= 200 && status < 300;
  if (filter === '4xx') return status >= 400 && status < 500;
  if (filter === '429') return status === 429;
  if (filter === '5xx') return status >= 500;
  return status === 0;
}

function LogRow({
  entry,
  onReplay,
}: {
  entry: RequestLogEntry;
  onReplay: (entry: RequestLogEntry) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [replaying, setReplaying] = useState(false);

  const handleReplay = async () => {
    setReplaying(true);
    try {
      await onReplay(entry);
    } finally {
      setReplaying(false);
    }
  };

  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <StatusBadge status={entry.status} />
          <span className="rounded bg-zinc-200 px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:bg-zinc-800">
            {entry.method}
          </span>
          <span className="truncate font-mono text-zinc-800 dark:text-zinc-200" title={entry.path}>
            {entry.path}
          </span>
          {entry.isPoll && (
            <span className="rounded bg-zinc-200/70 px-1 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800">
              poll
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-zinc-500">{entry.durationMs}ms</span>
          <CopyButton text={entry.curl} label="cURL" />
          {entry.replayable && (
            <button
              type="button"
              disabled={replaying}
              onClick={() => void handleReplay()}
              className="rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
            >
              {replaying ? '…' : 'Replay'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
          >
            {expanded ? 'Less' : 'Inspect'}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="mt-2.5 space-y-2 border-t border-zinc-200 pt-2 dark:border-zinc-800">
          <div className="text-[11px] text-zinc-500">
            <span>{entry.timestamp}</span> · <span className="font-mono">{entry.targetUrl}</span>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <div className="mb-1 font-semibold text-zinc-600 dark:text-zinc-400">Request Headers</div>
              <pre className="max-h-32 overflow-auto rounded bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100">
                {JSON.stringify(entry.requestHeaders, null, 2)}
              </pre>
            </div>
            <div>
              <div className="mb-1 font-semibold text-zinc-600 dark:text-zinc-400">Response Headers</div>
              <pre className="max-h-32 overflow-auto rounded bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100">
                {JSON.stringify(entry.responseHeaders, null, 2)}
              </pre>
            </div>
          </div>
          {entry.requestBodyPreview && (
            <div>
              <div className="mb-1 font-semibold text-zinc-600 dark:text-zinc-400">Request Body</div>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100">
                {entry.requestBodyPreview}
              </pre>
            </div>
          )}
          <div>
            <div className="mb-1 font-semibold text-zinc-600 dark:text-zinc-400">Response Body</div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100">
              {entry.responseBodyPreview}
            </pre>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between font-semibold text-zinc-600 dark:text-zinc-400">
              <span>cURL</span>
              <CopyButton text={entry.curl} label="Copy cURL" />
            </div>
            <pre className="overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900 p-2 font-mono text-[11px] text-zinc-100">
              {entry.curl}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function RequestLogDrawer() {
  const { drawerOpen, setDrawerOpen, requestLogs, clearRequestLogs, replayRequestLog } = useApp();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [endpointQuery, setEndpointQuery] = useState('');
  const [hidePolls, setHidePolls] = useState(true);

  const filtered = useMemo(() => {
    const q = endpointQuery.trim().toLowerCase();
    return requestLogs.filter((entry) => {
      if (hidePolls && entry.isPoll) return false;
      if (!matchesStatusFilter(entry.status, statusFilter)) return false;
      if (q && !entry.path.toLowerCase().includes(q) && !entry.method.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [requestLogs, hidePolls, statusFilter, endpointQuery]);

  if (!drawerOpen) return null;

  return (
    <aside
      aria-label="Global Request Log"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-2xl flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div>
          <h2 className="text-sm font-semibold">Global Request Log</h2>
          <p className="text-xs text-zinc-500">
            Showing {filtered.length} of {requestLogs.length} captured HTTP calls
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={clearRequestLogs} className={btnSecondary}>
            Clear
          </button>
          <button type="button" onClick={() => setDrawerOpen(false)} className={btnSecondary}>
            Close
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <select
          aria-label="Filter by status class"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          className="rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
        >
          <option value="all">All statuses</option>
          <option value="2xx">2xx Success</option>
          <option value="4xx">4xx Client / Conflict</option>
          <option value="429">429 Backpressure</option>
          <option value="5xx">5xx Server Error</option>
          <option value="net">Network Error</option>
        </select>

        <div className="min-w-[180px] flex-1">
          <input
            type="search"
            value={endpointQuery}
            onChange={(e) => setEndpointQuery(e.target.value)}
            placeholder="Filter by endpoint or method..."
            className={inputCls}
          />
        </div>

        <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={hidePolls}
            onChange={(e) => setHidePolls(e.target.checked)}
          />
          Hide background polls
        </label>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        {filtered.length === 0 ? (
          <p className="py-12 text-center text-xs text-zinc-500">
            No matching requests logged yet.
          </p>
        ) : (
          filtered.map((entry) => (
            <LogRow key={entry.id} entry={entry} onReplay={replayRequestLog} />
          ))
        )}
      </div>
    </aside>
  );
}
