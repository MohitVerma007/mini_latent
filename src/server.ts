import Fastify, { type FastifyInstance } from 'fastify';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConfig, type AppConfig } from './config.js';
import {
  openDatabase,
  runMigrations,
  type SqliteDatabase,
} from './db/index.js';
import { HttpError } from './errors.js';
import { registerSessionRoutes } from './ingest/index.js';
import { registerTenantAudit } from './tenant/index.js';

export function buildApp(
  config: AppConfig,
  db: SqliteDatabase = openDatabase(':memory:'),
): FastifyInstance {
  runMigrations(db);
  const app = Fastify({ logger: { level: 'info' } });
  app.decorate('config', config);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      void reply
        .status(error.statusCode)
        .send({ error: error.code, message: error.message });
      return;
    }
    app.log.error({ err: error }, 'Unhandled request error');
    void reply.status(500).send({ error: 'internal_error' });
  });

  registerTenantAudit(app, db);
  registerSessionRoutes(app, db);
  app.addHook('onClose', async () => db.close());
  app.get('/healthz', async () => ({ status: 'ok' }));
  return app;
}

export async function main(): Promise<void> {
  const config = parseConfig();
  await mkdir(config.DATA_DIR, { recursive: true });
  const db = openDatabase(join(config.DATA_DIR, 'mini-latent.sqlite'));
  const app = buildApp(config, db);
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/')}`) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
