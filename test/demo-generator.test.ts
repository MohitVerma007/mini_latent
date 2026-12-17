import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateSession } from '../scripts/gen-session.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('seeded demo session generator', () => {
  it('produces identical ten-minute chunks and a known incident on repeated runs', async () => {
    const firstDir = await mkdtemp(join(tmpdir(), 'mini-latent-gen-a-'));
    const secondDir = await mkdtemp(join(tmpdir(), 'mini-latent-gen-b-'));
    roots.push(firstDir, secondDir);
    const first = await generateSession(firstDir, 2026);
    const second = await generateSession(secondDir, 2026);
    expect(first.metadata).toEqual(second.metadata);
    expect(first.metadata.expected).toEqual({ cam: 20, imu: 20, log: 20 });
    expect(first.metadata.incident_ns).toBe('300000000000');
    expect(first.metadata.chunks).toHaveLength(60);
    expect((await readFile(join(firstDir, 'cam-10.chunk'))).includes(Buffer.from('INCIDENT'))).toBe(true);
    for (let i = 0; i < first.metadata.chunks.length; i++) {
      const name = first.metadata.chunks[i]!.file;
      expect(await readFile(join(firstDir, name))).toEqual(await readFile(join(secondDir, name)));
    }
  }, 15000);
});
