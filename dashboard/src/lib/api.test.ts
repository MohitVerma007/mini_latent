import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type RequestLogEntry } from './api';

describe('createApiClient', () => {
  it('returns response without throwing on HTTP errors and logs requests', async () => {
    const logs: RequestLogEntry[] = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url === '/api/healthz') {
        expect(headers['X-Tenant']).toBeUndefined();
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(headers['X-Tenant']).toBe('demo');
      expect(headers['x-minilatent-target']).toBe('http://localhost:4317');
      return new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const api = createApiClient({
      serverUrl: 'http://localhost:4317',
      tenant: 'demo',
      onLog: (entry) => logs.push(entry),
    });

    const health = await api.healthz();
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const missing = await api.getSession('does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'not_found' });

    expect(logs).toHaveLength(2);
    expect(logs[0]?.curl).toContain('http://localhost:4317/healthz');
    expect(logs[1]?.curl).toContain('X-Tenant: demo');

    vi.unstubAllGlobals();
  });
});
