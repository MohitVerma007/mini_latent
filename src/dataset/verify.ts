import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SqliteDatabase } from '../db/index.js';
import { canonicalJson } from '../util/canonicalJson.js';

export interface VerificationCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerificationReport {
  ok: boolean;
  checks: VerificationCheck[];
}

interface ChunkReference {
  stream: string;
  idx: number;
  sha256: string;
  bytes: number;
}
interface SourceReference {
  session_id: string;
  session_manifest_sha256: string;
  chunks: ChunkReference[];
}
interface DatasetManifest {
  sources: SourceReference[];
  output: { content_sha256: string };
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes as Buffer);
  return hash.digest('hex');
}

function parseManifest(value: unknown): DatasetManifest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const manifest = value as Partial<DatasetManifest>;
  if (!Array.isArray(manifest.sources) || typeof manifest.output !== 'object' || manifest.output === null || typeof manifest.output.content_sha256 !== 'string') return undefined;
  return manifest as DatasetManifest;
}

function hashChunkRows(rows: Array<{stream:string;idx:number;sha256:string;bytes:number}>): string {
  const manifest = rows.map(({ stream, idx, sha256, bytes }) => ({ stream, idx, sha256, bytes }));
  return createHash('sha256').update(canonicalJson(manifest)).digest('hex');
}

export async function verifyDataset(
  db: SqliteDatabase,
  tenant: string,
  datasetId: string,
  datasetPath: string,
): Promise<VerificationReport> {
  const checks: VerificationCheck[] = [];
  const manifestPath = join(datasetPath, 'manifest.json');
  let manifestText: string | undefined;
  let manifest: DatasetManifest | undefined;
  try {
    manifestText = await readFile(manifestPath, 'utf8');
    manifest = parseManifest(JSON.parse(manifestText) as unknown);
    if (!manifest) throw new Error('invalid manifest structure');
    const actual = createHash('sha256').update(canonicalJson(JSON.parse(manifestText) as unknown)).digest('hex');
    checks.push({ name: 'dataset_manifest', ok: actual === datasetId, detail: actual === datasetId ? 'dataset id matches canonical manifest' : 'dataset id does not match canonical manifest' });
  } catch (error) {
    checks.push({ name: 'dataset_manifest', ok: false, detail: `manifest unreadable or invalid: ${error instanceof Error ? error.message : 'unknown error'}` });
  }

  const sourceFailures: string[] = [];
  if (!manifest) sourceFailures.push('manifest unavailable');
  else {
    for (const source of manifest.sources) {
      if (typeof source !== 'object' || source === null || typeof source.session_id !== 'string' || !Array.isArray(source.chunks)) {
        sourceFailures.push('invalid source entry');
        continue;
      }
      for (const chunk of source.chunks) {
        let reference = 'invalid chunk reference';
        try {
          if (typeof chunk !== 'object' || chunk === null) throw new Error('invalid chunk reference');
          if (typeof chunk.stream !== 'string' || !Number.isSafeInteger(chunk.idx)) throw new Error('invalid chunk reference');
          reference = `${source.session_id}/${chunk.stream}/${chunk.idx}`;
          const row = db.prepare(`SELECT path FROM chunks WHERE tenant_id = ? AND session_id = ? AND stream = ? AND idx = ?`).get(tenant, source.session_id, chunk.stream, chunk.idx) as {path:string} | undefined;
          if (!row) throw new Error('chunk row not found');
          if (await hashFile(row.path) !== chunk.sha256) throw new Error('blob hash mismatch');
        } catch (error) {
          sourceFailures.push(`${reference}: ${error instanceof Error ? error.message : 'unreadable'}`);
        }
      }
    }
  }
  checks.push({ name: 'source_chunks', ok: sourceFailures.length === 0, detail: sourceFailures.length === 0 ? 'all source chunk hashes match' : sourceFailures.join('; ') });

  const sessionFailures: string[] = [];
  if (!manifest) sessionFailures.push('manifest unavailable');
  else {
    for (const source of manifest.sources) {
      try {
        if (typeof source.session_id !== 'string' || typeof source.session_manifest_sha256 !== 'string') throw new Error('invalid session reference');
        const session = db.prepare('SELECT manifest_sha256 FROM sessions WHERE tenant_id = ? AND id = ?').get(tenant, source.session_id) as {manifest_sha256:string|null} | undefined;
        if (!session) throw new Error('session not found');
        const rows = db.prepare(`SELECT stream, idx, sha256, bytes FROM chunks WHERE tenant_id = ? AND session_id = ? ORDER BY stream, idx`).all(tenant, source.session_id) as Array<{stream:string;idx:number;sha256:string;bytes:number}>;
        const calculated = hashChunkRows(rows);
        if (calculated !== source.session_manifest_sha256 || session.manifest_sha256 !== calculated) throw new Error('session manifest hash mismatch');
      } catch (error) {
        sessionFailures.push(`${typeof source?.session_id === 'string' ? source.session_id : 'invalid source'}: ${error instanceof Error ? error.message : 'invalid reference'}`);
      }
    }
  }
  checks.push({ name: 'session_manifests', ok: sessionFailures.length === 0, detail: sessionFailures.length === 0 ? 'all session manifests match chunk rows' : sessionFailures.join('; ') });

  try {
    if (!manifest) throw new Error('manifest unavailable');
    const actual = await hashFile(join(datasetPath, 'data.ndjson'));
    const ok = actual === manifest.output.content_sha256;
    checks.push({ name: 'dataset_data', ok, detail: ok ? 'dataset content hash matches' : 'dataset content hash mismatch' });
  } catch (error) {
    checks.push({ name: 'dataset_data', ok: false, detail: `data unreadable: ${error instanceof Error ? error.message : 'unknown error'}` });
  }
  return { ok: checks.every(({ ok }) => ok), checks };
}
