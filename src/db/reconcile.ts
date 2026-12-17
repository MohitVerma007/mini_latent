import { readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SqliteDatabase } from './database.js';

interface ChunkFileRow {
  tenant_id: string;
  session_id: string;
  bytes: number;
  path: string;
}

async function walkFiles(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

export async function reconcileStorage(
  db: SqliteDatabase,
  dataDir: string,
): Promise<void> {
  const root = resolve(dataDir);
  const tmpRoot = join(root, 'tmp');
  for (const entry of await readdir(tmpRoot).catch((error: unknown) => {
    if (hasCode(error, 'ENOENT')) return [];
    throw error;
  })) {
    await rm(join(tmpRoot, entry), { recursive: true, force: true });
  }

  const rows = db
    .prepare('SELECT tenant_id, session_id, bytes, path FROM chunks')
    .all() as ChunkFileRow[];
  const referenced = new Set<string>();
  const corrupt = new Set<string>();
  for (const row of rows) {
    const path = resolve(row.path);
    referenced.add(path);
    try {
      const file = await stat(path);
      if (!file.isFile() || file.size !== row.bytes)
        corrupt.add(`${row.tenant_id}\0${row.session_id}`);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      corrupt.add(`${row.tenant_id}\0${row.session_id}`);
    }
  }

  const blobsRoot = join(root, 'blobs');
  for (const path of await walkFiles(blobsRoot)) {
    const absolute = resolve(path);
    if (!isWithin(blobsRoot, absolute)) continue;
    if (!referenced.has(absolute)) {
      console.info(`Removing unreferenced blob ${absolute}`);
      await rm(absolute, { force: true });
    }
  }

  const markCorrupt = db.prepare(
    'UPDATE sessions SET corrupt = 1 WHERE tenant_id = ? AND id = ?',
  );
  for (const key of corrupt) {
    const separator = key.indexOf('\0');
    const tenant = key.slice(0, separator);
    const sessionId = key.slice(separator + 1);
    console.error(
      `Committed blob is missing or has wrong size for session ${sessionId}`,
    );
    markCorrupt.run(tenant, sessionId);
  }
}
