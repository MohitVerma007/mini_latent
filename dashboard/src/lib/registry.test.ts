import { describe, expect, it } from 'vitest';
import { buildDemoPlan, chunksTouched } from './demo';
import {
  addDataset,
  emptyRegistry,
  importRegistry,
  markSession,
  putChunkMeta,
  tenantData,
  upsertSession,
} from './registry';

describe('demo and registry helpers', () => {
  it('builds a monotonic 4/4/2 demo plan with incident timestamp', async () => {
    const plan = await buildDemoPlan();
    expect(plan.expected).toEqual({ cam: 4, imu: 4, log: 2 });
    expect(plan.chunks).toHaveLength(10);

    const byStream = new Map<string, bigint>();
    for (const chunk of plan.chunks) {
      const prevMax = byStream.get(chunk.stream);
      const tMin = BigInt(chunk.meta.tMin);
      const tMax = BigInt(chunk.meta.tMax);
      expect(tMin <= tMax).toBe(true);
      if (prevMax !== undefined) expect(tMin >= prevMax).toBe(true);
      byStream.set(chunk.stream, tMax);
    }

    const incident = BigInt(plan.incidentTs);
    const touched = chunksTouched(plan.chunks, incident, incident + 1n);
    expect(touched).toBeLessThan(plan.chunks.length);
    expect(touched).toBeGreaterThan(0);
  });

  it('tracks sessions, chunks, datasets per tenant and round-trips JSON', () => {
    let reg = emptyRegistry();
    reg = upsertSession(reg, 'demo', {
      id: 's1',
      expected: { cam: 2 },
      chunks: [],
      incidentTs: null,
      serverState: 'OPEN',
      corrupt: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    reg = putChunkMeta(reg, 'demo', 's1', {
      stream: 'cam',
      idx: 0,
      sha256: 'a'.repeat(64),
      bytes: 100,
      tMin: '10',
      tMax: '20',
    });
    reg = markSession(reg, 'demo', 's1', { serverState: 'FINALIZED' });
    reg = addDataset(reg, 'demo', {
      id: 'd1',
      sessionIds: ['s1'],
      t0: '10',
      t1: '21',
      streams: ['cam'],
      createdAt: '2026-01-01T00:01:00.000Z',
    });

    const data = tenantData(reg, 'demo');
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]?.serverState).toBe('FINALIZED');
    expect(data.sessions[0]?.chunks).toHaveLength(1);
    expect(data.datasets).toHaveLength(1);

    const roundTrip = importRegistry(JSON.parse(JSON.stringify(reg)) as unknown);
    expect(tenantData(roundTrip, 'demo')).toEqual(data);
  });
});
