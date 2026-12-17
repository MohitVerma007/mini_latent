import { buildApp } from '../../src/server.js';
import { parseConfig } from '../../src/config.js';
import { openDatabase } from '../../src/db/index.js';

const [dataDir, sessionId, manifestHash] = process.argv.slice(2);
if (!dataDir || !sessionId || !manifestHash)
  throw new Error('missing finalize crash arguments');

process.env.FAULT_POINT = 'beforeFinalizeCommit';
const config = parseConfig({ DATA_DIR: dataDir });
const app = buildApp(config, openDatabase(`${dataDir}/mini-latent.sqlite`));
await app.inject({
  method: 'POST',
  url: `/v1/sessions/${sessionId}/finalize`,
  headers: { 'x-tenant': 'tenant-a' },
  payload: { manifest_sha256: manifestHash },
});
