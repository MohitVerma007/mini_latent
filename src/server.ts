import Fastify, { type FastifyInstance } from 'fastify';
import { parseConfig, type AppConfig } from './config.js';
import { HttpError } from './errors.js';

export function buildApp(config: AppConfig): FastifyInstance {
  const app = Fastify({ logger: { level: 'info' } });
  app.decorate('config', config);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      void reply.status(error.statusCode).send({ error: error.code, message: error.message });
      return;
    }
    app.log.error({ err: error }, 'Unhandled request error');
    void reply.status(500).send({ error: 'internal_error' });
  });

  app.get('/healthz', async () => ({ status: 'ok' }));
  return app;
}

export async function main(): Promise<void> {
  const config = parseConfig();
  const app = buildApp(config);
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/')}`) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
