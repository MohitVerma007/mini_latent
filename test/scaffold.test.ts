import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import {
  ConflictError,
  MalformedPayloadError,
  NotFoundError,
  OverloadError,
  ValidationError,
} from '../src/errors.js';
import { buildApp } from '../src/server.js';

const config = parseConfig({});
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

function appWithErrors() {
  const app = buildApp(config);
  apps.push(app);
  app.get('/test-error/:kind', async (request) => {
    const { kind } = request.params as { kind: string };
    const errors = {
      validation: new ValidationError(),
      conflict: new ConflictError(),
      overload: new OverloadError(),
      not_found: new NotFoundError(),
      malformed: new MalformedPayloadError(),
    };
    if (kind === 'unknown') throw new Error('secret stack detail');
    throw errors[kind as keyof typeof errors] ?? new Error('unknown');
  });
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('Task 01 scaffold', () => {
  it('serves health without binding a port', async () => {
    const app = buildApp(config);
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('allows the Live Server origin and handles API preflight requests', async () => {
    const app = buildApp(config);
    apps.push(app);
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/v1/sessions',
      headers: {
        origin: 'http://127.0.0.1:5500',
        'access-control-request-method': 'POST',
        'access-control-request-headers':
          'content-type,x-tenant,x-chunk-sha256',
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(
      'http://127.0.0.1:5500',
    );
    expect(response.headers['access-control-allow-headers']).toContain(
      'x-tenant',
    );
    expect(response.headers['access-control-allow-headers']).toContain(
      'x-chunk-sha256',
    );
    expect(response.headers['access-control-expose-headers']).toContain(
      'X-Committed-Offset',
    );
  });

  it('does not allow unconfigured origins', async () => {
    const app = buildApp(config);
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'http://evil.example' },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each([
    ['validation', 400, 'bad_request'],
    ['conflict', 409, 'conflict'],
    ['overload', 429, 'overloaded'],
    ['not_found', 404, 'not_found'],
    ['malformed', 422, 'malformed_payload'],
  ])('maps %s to its HTTP status and body', async (kind, status, code) => {
    const response = await appWithErrors().inject({
      method: 'GET',
      url: `/test-error/${kind}`,
      headers: { 'x-tenant': 'scaffold-test' },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: code });
  });

  it('hides unknown error details from the response', async () => {
    const response = await appWithErrors().inject({
      method: 'GET',
      url: '/test-error/unknown',
      headers: { 'x-tenant': 'scaffold-test' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('secret stack detail');
    expect(response.body).not.toContain('stack');
  });

  it('fails fast on invalid configuration', () => {
    expect(() => parseConfig({ PORT: 'abc' })).toThrow(/Invalid configuration/);
  });
});
