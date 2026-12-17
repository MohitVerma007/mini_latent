import { chunkBounds, encodeChunk, sha256Hex, type ChunkRecord } from './chunk';
import type { ChunkMeta, StreamName } from './registry';

const NS = 1_000_000_000n;
export const DEMO_BASE = 1_700_000_000n * NS;
const CAM_STEP = 33_333_333n;
const IMU_STEP = 5_000_000n;
const LOG_STEP = NS;

export interface DemoChunk {
  stream: StreamName;
  idx: number;
  records: ChunkRecord[];
  bytes: Uint8Array;
  sha256: string;
  meta: ChunkMeta;
}

export interface DemoPlan {
  expected: Record<StreamName, number>;
  incidentTs: string;
  chunks: DemoChunk[];
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function series(stream: StreamName, chunks: number, perChunk: number, step: bigint, start: bigint): ChunkRecord[][] {
  const groups: ChunkRecord[][] = [];
  for (let idx = 0; idx < chunks; idx += 1) {
    const records: ChunkRecord[] = [];
    for (let record = 0; record < perChunk; record += 1) {
      const ts = start + step * BigInt(idx * perChunk + record);
      records.push({ ts, payload: text(`${stream} c${idx} r${record}`) });
    }
    groups.push(records);
  }
  return groups;
}

export async function buildDemoPlan(): Promise<DemoPlan> {
  const expected = { cam: 4, imu: 4, log: 2 };
  const groups: Array<{ stream: StreamName; records: ChunkRecord[] }> = [
    ...series('cam', 4, 8, CAM_STEP, DEMO_BASE).map((records) => ({ stream: 'cam' as const, records })),
    ...series('imu', 4, 50, IMU_STEP, DEMO_BASE).map((records) => ({ stream: 'imu' as const, records })),
    ...series('log', 2, 1, LOG_STEP, DEMO_BASE).map((records) => ({ stream: 'log' as const, records })),
  ];
  const counts: Record<StreamName, number> = { cam: 0, imu: 0, log: 0 };
  const chunks: DemoChunk[] = [];
  for (const group of groups) {
    const idx = counts[group.stream];
    counts[group.stream] = idx + 1;
    const bytes = encodeChunk(group.records);
    const sha256 = await sha256Hex(bytes);
    const bounds = chunkBounds(group.records);
    chunks.push({
      stream: group.stream,
      idx,
      records: group.records,
      bytes,
      sha256,
      meta: {
        stream: group.stream,
        idx,
        sha256,
        bytes: bytes.byteLength,
        tMin: bounds.tMin.toString(),
        tMax: bounds.tMax.toString(),
      },
    });
  }
  const incident = DEMO_BASE + CAM_STEP * BigInt(2 * 8);
  return { expected, incidentTs: incident.toString(), chunks };
}

/** Half-open overlap used by the slice route: t_min < t1 && t_max >= t0. */
export function chunksTouched(chunks: readonly DemoChunk[], t0: bigint, t1: bigint): number {
  return chunks.filter((chunk) => {
    const tMin = BigInt(chunk.meta.tMin);
    const tMax = BigInt(chunk.meta.tMax);
    return tMin < t1 && tMax >= t0;
  }).length;
}
