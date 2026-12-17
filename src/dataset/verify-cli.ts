import { join } from 'node:path';
import { parseConfig } from '../config.js';
import { openDatabase } from '../db/index.js';
import { verifyDataset } from './verify.js';

async function main(): Promise<void> {
  const [tenant, datasetId, ...extra] = process.argv.slice(2);
  if (!tenant || !datasetId || extra.length > 0) {
    console.error('Usage: npm run verify -- <tenant> <id>');
    process.exitCode = 2;
    return;
  }
  const config = parseConfig();
  const db = openDatabase(join(config.DATA_DIR, 'mini-latent.sqlite'));
  try {
    const row = db.prepare('SELECT path FROM datasets WHERE tenant_id = ? AND id = ?').get(tenant, datasetId) as {path:string} | undefined;
    if (!row) throw new Error('Dataset not found for tenant');
    const report = await verifyDataset(db, tenant, datasetId, row.path);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Verification failed');
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

void main();
