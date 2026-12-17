import { hexPreview } from './chunk';
import { readNdjson, type NdjsonEvent } from './ndjson';
import type { StreamName } from './registry';

export interface ApiResponse<T = unknown> {
  status: number;
  headers: Record<string, string>;
  body: T;
  rawText: string;
  durationMs: number;
}

export interface RequestLogEntry {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  targetUrl: string;
  status: number;
  durationMs: number;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBodyPreview: string;
  responseBodyPreview: string;
  curl: string;
  isPoll?: boolean;
  binaryUpload?: boolean;
  replayable?: {
    method: string;
    path: string;
    headers: Record<string, string>;
    bodyText?: string;
    isBinary?: boolean;
  };
}

export interface SessionStatusResponse {
  session_id: string;
  state: 'OPEN' | 'FINALIZED';
  expected: Partial<Record<StreamName, number>>;
  committed: Partial<Record<StreamName, number>>;
  corrupt: boolean;
}

export interface DatasetSourceChunk {
  stream: StreamName;
  idx: number;
  sha256: string;
  bytes: number;
}

export interface DatasetManifestResponse {
  schema_version: number;
  query: { t0: string; t1: string; streams: StreamName[] };
  sources: Array<{
    session_id: string;
    session_manifest_sha256: string;
    chunks: DatasetSourceChunk[];
  }>;
  output: {
    records_count: number;
    content_sha256: string;
  };
}

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyDatasetResponse {
  ok: boolean;
  checks: VerifyCheck[];
}

export interface MetricsJsonResponse {
  counters: Record<string, number>;
  gauges: Record<string, number>;
  histograms: Record<
    string,
    {
      count: number;
      sum: number;
      p50: number;
      p99: number;
    }
  >;
}

export interface ApiClientConfig {
  serverUrl: string;
  tenant: string;
  onLog: (entry: RequestLogEntry) => void;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  skipTenant?: boolean;
  tenantOverride?: string | null;
  isPoll?: boolean;
  requestBodyPreview?: string;
}

function normalizeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildCurl(
  method: string,
  fullUrl: string,
  headers: Record<string, string>,
  bodyPreview?: string,
  isBinary?: boolean,
): string {
  const parts = [`curl -i -X ${method} ${shellEscape(fullUrl)}`];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'x-minilatent-target') continue;
    parts.push(`-H ${shellEscape(`${key}: ${value}`)}`);
  }
  if (isBinary) {
    parts.push(`--data-binary '@chunk.bin'`);
  } else if (bodyPreview && bodyPreview.length > 0 && method !== 'GET' && method !== 'HEAD') {
    parts.push(`--data-raw ${shellEscape(bodyPreview)}`);
  }
  return parts.join(' ');
}

function previewText(text: string, limit = 600): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}… (+${text.length - limit} chars)`;
}

function parseBody(text: string, contentType: string | undefined): unknown {
  if (text.length === 0) return null;
  if (contentType && contentType.includes('application/json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function joinTargetUrl(serverUrl: string, path: string): string {
  const base = serverUrl.replace(/\/+$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function createApiClient(config: ApiClientConfig) {
  const makeRequestHeaders = (opts: RequestOptions): { display: Record<string, string>; wire: Record<string, string> } => {
    const display: Record<string, string> = { ...(opts.headers ?? {}) };
    const isV1 = !opts.skipTenant;
    if (isV1 && opts.tenantOverride !== null) {
      display['X-Tenant'] = opts.tenantOverride ?? config.tenant;
    }
    const wire: Record<string, string> = { ...display };
    if (config.serverUrl.trim().length > 0) {
      wire['x-minilatent-target'] = config.serverUrl.trim();
    }
    return { display, wire };
  };

  async function request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
    const method = (opts.method ?? 'GET').toUpperCase();
    const { display, wire } = makeRequestHeaders(opts);
    const fullUrl = joinTargetUrl(config.serverUrl || 'http://localhost:3000', path);
    const isBinary = opts.body instanceof Uint8Array;
    const reqPreview =
      opts.requestBodyPreview ??
      (isBinary
        ? `<binary ${(opts.body as Uint8Array).byteLength} bytes: ${hexPreview(opts.body as Uint8Array)}>`
        : typeof opts.body === 'string'
          ? previewText(opts.body)
          : '');

    const started = performance.now();
    let res: Response;
    try {
      const fetchBody: BodyInit | undefined =
        opts.body === undefined
          ? undefined
          : opts.body instanceof Uint8Array
            ? (opts.body.buffer instanceof ArrayBuffer &&
              opts.body.byteOffset === 0 &&
              opts.body.byteLength === opts.body.buffer.byteLength
                ? (opts.body as Uint8Array<ArrayBuffer>)
                : new Uint8Array(opts.body))
            : opts.body;
      res = await fetch(`/api${path}`, {
        method,
        headers: wire,
        body: fetchBody,
        signal: opts.signal,
      });
    } catch (error) {
      const durationMs = Math.round(performance.now() - started);
      const errMsg = error instanceof Error ? error.message : 'Network error';
      config.onLog({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        method,
        path,
        targetUrl: fullUrl,
        status: 0,
        durationMs,
        requestHeaders: display,
        responseHeaders: {},
        requestBodyPreview: reqPreview,
        responseBodyPreview: errMsg,
        curl: buildCurl(method, fullUrl, display, typeof opts.body === 'string' ? opts.body : undefined, isBinary),
        isPoll: opts.isPoll,
        binaryUpload: isBinary,
      });
      throw error;
    }

    const rawText = method === 'HEAD' ? '' : await res.text();
    const durationMs = Math.round(performance.now() - started);
    const responseHeaders = normalizeHeaders(res.headers);
    const parsed = parseBody(rawText, responseHeaders['content-type']) as T;

    config.onLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      method,
      path,
      targetUrl: fullUrl,
      status: res.status,
      durationMs,
      requestHeaders: display,
      responseHeaders,
      requestBodyPreview: reqPreview,
      responseBodyPreview: rawText.length === 0 ? '<empty>' : previewText(rawText),
      curl: buildCurl(method, fullUrl, display, typeof opts.body === 'string' ? opts.body : undefined, isBinary),
      isPoll: opts.isPoll,
      binaryUpload: isBinary,
      replayable: isBinary
        ? undefined
        : {
            method,
            path,
            headers: display,
            bodyText: typeof opts.body === 'string' ? opts.body : undefined,
          },
    });

    return {
      status: res.status,
      headers: responseHeaders,
      body: parsed,
      rawText,
      durationMs,
    };
  }

  async function sliceStream(
    id: string,
    params: { t0: string; t1: string; streams: string },
    onEvent: (event: NdjsonEvent) => void,
    opts: { signal?: AbortSignal; tenantOverride?: string } = {},
  ): Promise<ApiResponse<unknown> & { records: number; streamInterrupted: boolean }> {
    const query = new URLSearchParams({
      t0: params.t0,
      t1: params.t1,
      streams: params.streams,
    }).toString();
    const path = `/v1/sessions/${encodeURIComponent(id)}/slice?${query}`;
    const { display, wire } = makeRequestHeaders({ tenantOverride: opts.tenantOverride });
    const fullUrl = joinTargetUrl(config.serverUrl || 'http://localhost:3000', path);

    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(`/api${path}`, {
        method: 'GET',
        headers: wire,
        signal: opts.signal,
      });
    } catch (error) {
      const durationMs = Math.round(performance.now() - started);
      config.onLog({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        method: 'GET',
        path,
        targetUrl: fullUrl,
        status: 0,
        durationMs,
        requestHeaders: display,
        responseHeaders: {},
        requestBodyPreview: '',
        responseBodyPreview: error instanceof Error ? error.message : 'Network error',
        curl: buildCurl('GET', fullUrl, display),
      });
      throw error;
    }

    const responseHeaders = normalizeHeaders(res.headers);
    if (!res.ok || !res.body) {
      const rawText = await res.text();
      const durationMs = Math.round(performance.now() - started);
      const parsed = parseBody(rawText, responseHeaders['content-type']);
      config.onLog({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        method: 'GET',
        path,
        targetUrl: fullUrl,
        status: res.status,
        durationMs,
        requestHeaders: display,
        responseHeaders,
        requestBodyPreview: '',
        responseBodyPreview: rawText.length === 0 ? '<empty>' : previewText(rawText),
        curl: buildCurl('GET', fullUrl, display),
        replayable: { method: 'GET', path, headers: display },
      });
      return {
        status: res.status,
        headers: responseHeaders,
        body: parsed,
        rawText,
        durationMs,
        records: 0,
        streamInterrupted: false,
      };
    }

    const previewLines: string[] = [];
    const result = await readNdjson(res.body, (event) => {
      if (event.type === 'record' && previewLines.length < 4) {
        previewLines.push(JSON.stringify({ ts: event.record.ts, stream: event.record.stream, payload_b64: event.record.payload_b64 }));
      }
      onEvent(event);
    });
    const durationMs = Math.round(performance.now() - started);
    const preview =
      result.records === 0 && !result.errored
        ? '<empty>'
        : `${previewLines.join('\n')}${result.records > 4 ? `\n… (${result.records} records total)` : ''}${result.errored ? '\n[stream interrupted]' : ''}`;

    config.onLog({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      method: 'GET',
      path,
      targetUrl: fullUrl,
      status: res.status,
      durationMs,
      requestHeaders: display,
      responseHeaders,
      requestBodyPreview: '',
      responseBodyPreview: preview,
      curl: buildCurl('GET', fullUrl, display),
      replayable: { method: 'GET', path, headers: display },
    });

    return {
      status: res.status,
      headers: responseHeaders,
      body: { records: result.records, errored: result.errored },
      rawText: preview,
      durationMs,
      records: result.records,
      streamInterrupted: result.errored,
    };
  }

  return {
    raw: request,

    healthz(isPoll = false) {
      return request<{ status: string }>('/healthz', { skipTenant: true, isPoll });
    },

    createSession(body: { streams: Partial<Record<StreamName, number>>; session_id?: string }, tenantOverride?: string) {
      return request<{ session_id: string }>('/v1/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        tenantOverride,
      });
    },

    getSession(id: string, opts: { tenantOverride?: string; isPoll?: boolean } = {}) {
      return request<SessionStatusResponse>(`/v1/sessions/${encodeURIComponent(id)}`, {
        tenantOverride: opts.tenantOverride,
        isPoll: opts.isPoll,
      });
    },

    headChunkProgress(id: string, stream: string, opts: { tenantOverride?: string } = {}) {
      return request<null>(`/v1/sessions/${encodeURIComponent(id)}/chunks?stream=${encodeURIComponent(stream)}`, {
        method: 'HEAD',
        tenantOverride: opts.tenantOverride,
      });
    },

    putChunk(
      id: string,
      stream: string,
      idx: number | string,
      bytes: Uint8Array,
      sha256: string,
      opts: { signal?: AbortSignal; tenantOverride?: string; skipShaHeader?: boolean } = {},
    ) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
      };
      if (!opts.skipShaHeader) {
        headers['X-Chunk-SHA256'] = sha256;
      }
      return request<null>(
        `/v1/sessions/${encodeURIComponent(id)}/chunks/${encodeURIComponent(stream)}/${encodeURIComponent(String(idx))}`,
        {
          method: 'PUT',
          headers,
          body: bytes,
          signal: opts.signal,
          tenantOverride: opts.tenantOverride,
        },
      );
    },

    finalizeSession(id: string, manifestSha256: string, opts: { tenantOverride?: string } = {}) {
      return request<null>(`/v1/sessions/${encodeURIComponent(id)}/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manifest_sha256: manifestSha256 }),
        tenantOverride: opts.tenantOverride,
      });
    },

    sliceStream,

    createDataset(
      body: { session_ids: string[]; t0: string; t1: string; streams: StreamName[] },
      opts: { tenantOverride?: string } = {},
    ) {
      return request<{ dataset_id: string }>('/v1/datasets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        tenantOverride: opts.tenantOverride,
      });
    },

    getDataset(id: string, opts: { tenantOverride?: string } = {}) {
      return request<DatasetManifestResponse>(`/v1/datasets/${encodeURIComponent(id)}`, {
        tenantOverride: opts.tenantOverride,
      });
    },

    verifyDataset(id: string, opts: { tenantOverride?: string } = {}) {
      return request<VerifyDatasetResponse>(`/v1/datasets/${encodeURIComponent(id)}/verify`, {
        tenantOverride: opts.tenantOverride,
      });
    },

    getMetricsText(isPoll = false) {
      return request<string>('/metrics', { skipTenant: true, isPoll });
    },

    getMetricsJson(isPoll = false) {
      return request<MetricsJsonResponse>('/metrics.json', { skipTenant: true, isPoll });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
