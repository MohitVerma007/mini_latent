import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createThrowFaultPoints } from '../src/db/faultPoints.js';
import { openDatabase, runMigrations } from '../src/db/index.js';
import { BlobStore } from '../src/blob/blobStore.js';

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-storage-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('SQLite storage', () => {
  it('sets durable SQLite pragmas', async () => {
    const db = openDatabase(join(await makeRoot(), 'mini.sqlite'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    db.close();
  });

  it('runs migrations twice without changing the schema', async () => {
    const db = openDatabase(join(await makeRoot(), 'mini.sqlite'));
    runMigrations(db);
    const first = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all();
    const firstApplied = db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all();
    runMigrations(db);
    expect(
      db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all(),
    ).toEqual(first);
    expect(
      db
        .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
        .all(),
    ).toEqual(firstApplied);
    expect(firstApplied).toEqual([
      { version: 1, name: '001_initial.sql' },
      { version: 2, name: '002_audit_append_only.sql' },
      { version: 3, name: '003_session_corrupt.sql' },
      { version: 4, name: '004_chunk_index.sql' },
    ]);
    db.close();
  });
});

describe('BlobStore', () => {
  it('streams, hashes, syncs, and publishes the exact bytes', async () => {
    const root = await makeRoot();
    const body = Buffer.from('first chunk\nsecond chunk\n');
    const finalPath = join(root, 'blobs', 'chunk.bin');
    const store = new BlobStore(root, 1024);
    const result = await store.put(
      Readable.from([body.subarray(0, 4), body.subarray(4)]),
      finalPath,
    );
    expect(result).toEqual({
      path: finalPath,
      sha256:
        'a7fc69c1ff35db3da3fe3be16fa90c4178184fff9d804bdd833f6d6c8369bf2f',
      bytes: body.length,
    });
    expect(await readFile(finalPath)).toEqual(body);
    expect(await readdir(join(root, 'tmp'))).toEqual([]);
  });

  it('leaves no final blob after an injected failure after temp write', async () => {
    const root = await makeRoot();
    const finalPath = join(root, 'blobs', 'chunk.bin');
    const store = new BlobStore(
      root,
      1024,
      createThrowFaultPoints('afterTmpWrite'),
    );
    await expect(
      store.put(Readable.from([Buffer.from('temporary')]), finalPath),
    ).rejects.toThrow('Injected fault at afterTmpWrite');
    await expect(stat(finalPath)).rejects.toThrow();
    expect(await readdir(join(root, 'tmp'))).toEqual([]);
  });

  it('rejects oversized streams and removes temporary files', async () => {
    const root = await makeRoot();
    const store = new BlobStore(root, 4);
    await expect(
      store.put(
        Readable.from([Buffer.from('123'), Buffer.from('45')]),
        join(root, 'blobs', 'large.bin'),
      ),
    ).rejects.toThrow(/exceeds maximum/);
    expect(await readdir(join(root, 'tmp'))).toEqual([]);
  });

  it('reads a requested byte range', async () => {
    const root = await makeRoot();
    const target = join(root, 'bytes.bin');
    await writeFile(target, '0123456789');
    const store = new BlobStore(root, 1024);
    expect(await store.readRange(target, 3, 4)).toEqual(Buffer.from('3456'));
  });
});
