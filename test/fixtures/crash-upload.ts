import { createHash } from 'node:crypto';
import { buildApp } from '../../src/server.js';
import type { AppConfig } from '../../src/config.js';
import { openDatabase } from '../../src/db/index.js';

const [dataDir, faultPoint, tenant, sessionId] = process.argv.slice(2);
if (!dataDir || !faultPoint || !tenant || !sessionId)
  throw new Error('missing crash upload arguments');

process.env.FAULT_POINT = faultPoint;
const config: AppConfig = {
  PORT: 4317,
  DATA_DIR: dataDir,
  CORS_ORIGINS: [],
  MAX_CHUNK_BYTES: 1024 * 1024,
  MAX_INFLIGHT: 4,
  RETRY_AFTER_SECONDS: 1,
  INDEX_EVERY: 64,
};
const app = buildApp(config, openDatabase(`${dataDir}/mini-latent.sqlite`));
const payload = Buffer.from('durable chunk');
const header = Buffer.alloc(12);
header.writeBigUInt64BE(1n, 0);
header.writeUInt32BE(payload.length, 8);
const body = Buffer.concat([header, payload]);
await app.inject({
  method: 'PUT',
  url: `/v1/sessions/${sessionId}/chunks/cam/0`,
  headers: {
    'x-tenant': tenant,
    'x-chunk-sha256': createHash('sha256').update(body).digest('hex'),
    'content-type': 'application/octet-stream',
  },
  payload: body,
});
await app.close();
