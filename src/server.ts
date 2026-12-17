import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseConfig, type AppConfig } from './config.js';
import {
  openDatabase,
  reconcileStorage,
  runMigrations,
  type SqliteDatabase,
} from './db/index.js';
import { ConflictError, HttpError, NonMonotonicError } from './errors.js';
import { registerChunkRoutes, registerSessionRoutes } from './ingest/index.js';
import { registerTenantAudit } from './tenant/index.js';
import { registerSliceRoutes } from './slice/index.js';
import { registerDatasetRoutes } from './dataset/routes.js';
import { MetricsRegistry } from './metrics/registry.js';
import { registerMetricsRoutes } from './metrics/routes.js';

function isHttpStatus(error: unknown, statusCode: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    (error as { statusCode?: unknown }).statusCode === statusCode
  );
}

export function buildApp(
  config: AppConfig,
  db: SqliteDatabase = openDatabase(':memory:'),
): FastifyInstance {
  runMigrations(db);
  const app = Fastify({ logger: { level: 'info' } });
  app.decorate('config', config);
  app.decorate('metrics', new MetricsRegistry());
  app.register(cors, {
    origin: config.CORS_ORIGINS,
    exposedHeaders: [
      'X-Committed-Offset',
      'X-Committed-Bytes',
      'Retry-After',
      'X-Chunks-Touched',
      'X-Session-State',
    ],
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof NonMonotonicError) {
      void reply.status(error.statusCode).send({ error: error.code });
      return;
    }
    if (error instanceof HttpError) {
      const body =
        error instanceof ConflictError && error.details !== undefined
          ? { error: error.code, ...error.details }
          : { error: error.code, message: error.message };
      void reply.status(error.statusCode).send(body);
      return;
    }
    if (isHttpStatus(error, 413)) {
      void reply.status(413).send({ error: 'payload_too_large' });
      return;
    }
    app.log.error({ err: error }, 'Unhandled request error');
    void reply.status(500).send({ error: 'internal_error' });
  });

  registerTenantAudit(app, db);
  registerSessionRoutes(app, db);
  registerChunkRoutes(app, db, config);
  registerSliceRoutes(app, db, config);
  registerDatasetRoutes(app, db, config);
  registerMetricsRoutes(app, db);
  app.addHook('onClose', async () => db.close());
  app.get('/healthz', async () => ({ status: 'ok' }));
  return app;
}

export async function main(): Promise<void> {
  const config = parseConfig();
  await mkdir(config.DATA_DIR, { recursive: true });
  const db = openDatabase(join(config.DATA_DIR, 'mini-latent.sqlite'));
  runMigrations(db);
  await reconcileStorage(db, config.DATA_DIR);
  const app = buildApp(config, db);
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  console.log(`Server running on http://localhost:${config.PORT}`);
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(resolve(entryArg)).href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
