import React, { useState } from 'react';
import { describeApiError, statusTone, toneClasses, type StatusTone } from '../lib/errors';
import type { ApiResponse } from '../lib/api';

export function Badge({
  children,
  tone = 'grey',
  className = '',
}: {
  children: React.ReactNode;
  tone?: StatusTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium ${toneClasses(tone)} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: number | null }) {
  const tone = statusTone(status);
  return (
    <Badge tone={tone} className="font-mono">
      {status === null || status === 0 ? 'NET ERR' : status}
    </Badge>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={`Copy ${text}`}
      className="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

export function MonoValue({
  value,
  head = 8,
  tail = 6,
  full = false,
}: {
  value: string;
  head?: number;
  tail?: number;
  full?: boolean;
}) {
  const display =
    full || value.length <= head + tail + 3
      ? value
      : `${value.slice(0, head)}…${value.slice(-tail)}`;
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs">
      <span title={value} className="select-all">
        {display}
      </span>
      <CopyButton text={value} />
    </span>
  );
}

export function JsonExpander({
  title = 'Raw JSON',
  data,
  defaultOpen = false,
}: {
  title?: string;
  data: unknown;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const formatted = typeof data === 'string' ? data : JSON.stringify(data, null, 2);

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-xs font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
      >
        {open ? `Hide ${title}` : `Show ${title}`}
      </button>
      {open && (
        <pre className="mt-1.5 max-h-64 overflow-auto rounded border border-zinc-200 bg-zinc-950 p-2.5 font-mono text-xs text-zinc-100 dark:border-zinc-800">
          {formatted}
        </pre>
      )}
    </div>
  );
}

export function ResponseBanner({
  response,
  networkError,
  successText,
}: {
  response: ApiResponse<unknown> | null;
  networkError?: string | null;
  successText?: string;
}) {
  if (networkError) {
    return (
      <div className="rounded-lg border border-zinc-400/40 bg-zinc-500/10 p-3 text-sm text-zinc-700 dark:text-zinc-300">
        <div className="flex items-center gap-2">
          <StatusBadge status={0} />
          <span className="font-medium">Network failure</span>
        </div>
        <p className="mt-1 text-xs">{networkError}</p>
      </div>
    );
  }
  if (!response) return null;

  const isOk = response.status >= 200 && response.status < 300;
  const tone = statusTone(response.status);
  const message = isOk
    ? successText ?? `Request succeeded (${response.status})`
    : describeApiError(response.status, response.body);

  return (
    <div className={`rounded-lg border p-3 text-sm ${toneClasses(tone)}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusBadge status={response.status} />
          <span className="font-medium">{message}</span>
        </div>
        <span className="font-mono text-xs opacity-80">{response.durationMs} ms</span>
      </div>
      {(response.rawText.length > 0 || response.body !== null) && (
        <JsonExpander title="response payload" data={response.body ?? response.rawText} />
      )}
    </div>
  );
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  className = '',
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 ${className}`}
    >
      {(title || actions) && (
        <header className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            {title && <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function EndpointFooter({ endpoints }: { endpoints: string[] }) {
  return (
    <footer className="mt-6 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
      <span className="font-medium">Endpoints used: </span>
      <span className="font-mono">{endpoints.join(' · ')}</span>
    </footer>
  );
}

export const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-indigo-500';

export const btnSecondary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700';

export const inputCls =
  'w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100';
