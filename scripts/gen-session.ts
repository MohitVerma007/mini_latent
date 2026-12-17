import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson } from '../src/util/canonicalJson.js';

export interface GeneratedChunk {
  stream: 'cam' | 'imu' | 'log';
  idx: number;
  file: string;
  sha256: string;
  bytes: number;
}

export interface GeneratedSessionMetadata {
  seed: number;
  duration_seconds: number;
  chunk_seconds: number;
  incident_ns: string;
  expected: Record<'cam' | 'imu' | 'log', number>;
  manifest_sha256: string;
  chunks: GeneratedChunk[];
}

export async function generateSession(outputDir: string, seed = 2026): Promise<{directory:string;metadata:GeneratedSessionMetadata}> {
  await mkdir(outputDir, { recursive: true });
  const streams = [
    { name: 'cam' as const, hz: 30 },
    { name: 'imu' as const, hz: 200 },
    { name: 'log' as const, hz: 1 },
  ];
  const duration = 600;
  const chunkSeconds = 30;
  const chunks: GeneratedChunk[] = [];

  for (const stream of streams) {
    let state = (seed ^ (stream.hz * 0x9e3779b1)) >>> 0;
    for (let chunkIdx = 0; chunkIdx < duration / chunkSeconds; chunkIdx++) {
      const start = chunkIdx * chunkSeconds * stream.hz;
      const end = start + chunkSeconds * stream.hz;
      const output = Buffer.allocUnsafe((end - start) * 64);
      let offset = 0;
      for (let sample = start; sample < end; sample++) {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        const ts = (BigInt(sample) * 1_000_000_000n) / BigInt(stream.hz);
        const payload = Buffer.from(`${stream.name}|${sample}|${state >>> 0}${ts === 300_000_000_000n ? '|INCIDENT' : ''}`);
        output.writeBigUInt64BE(ts, offset);
        output.writeUInt32BE(payload.length, offset + 8);
        payload.copy(output, offset + 12);
        offset += 12 + payload.length;
      }
      const file = `${stream.name}-${String(chunkIdx).padStart(2, '0')}.chunk`;
      const bytes = output.subarray(0, offset);
      await writeFile(join(outputDir, file), bytes);
      chunks.push({ stream: stream.name, idx: chunkIdx, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
    }
  }
  chunks.sort((a, b) => a.stream.localeCompare(b.stream) || a.idx - b.idx);
  const manifest = chunks.map(({ stream, idx, sha256, bytes }) => ({ stream, idx, sha256, bytes }));
  const metadata: GeneratedSessionMetadata = {
    seed, duration_seconds: duration, chunk_seconds: chunkSeconds,
    incident_ns: '300000000000', expected: { cam: 20, imu: 20, log: 20 },
    manifest_sha256: createHash('sha256').update(canonicalJson(manifest)).digest('hex'), chunks,
  };
  await writeFile(join(outputDir, 'session.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  return { directory: outputDir, metadata };
}

if (process.argv[1]?.endsWith('gen-session.ts')) {
  const output = process.argv[2] ?? './.demo-session';
  const seed = Number(process.argv[3] ?? '2026');
  if (!Number.isSafeInteger(seed)) throw new Error('seed must be a safe integer');
  const generated = await generateSession(output, seed);
  console.log(JSON.stringify({ directory: generated.directory, ...generated.metadata }, null, 2));
}
