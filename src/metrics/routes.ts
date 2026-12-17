import type { FastifyInstance } from 'fastify';
import type { SqliteDatabase } from '../db/index.js';

export function registerMetricsRoutes(app: FastifyInstance, db: SqliteDatabase): void {
  app.get('/metrics', async (_request, reply) => {
    app.metrics.setGauge('ingest_inflight', app.inflightLimiter.current);
    const open = db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE state = 'OPEN'").get() as {count:number};
    app.metrics.setGauge('sessions_open', open.count);
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(app.metrics.prometheus());
  });
  app.get('/metrics.json', async (_request, reply) => {
    app.metrics.setGauge('ingest_inflight', app.inflightLimiter.current);
    const open = db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE state = 'OPEN'").get() as {count:number};
    app.metrics.setGauge('sessions_open', open.count);
    return reply.send(app.metrics.snapshot());
  });
}
