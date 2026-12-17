import { describe, expect, it } from 'vitest';
import { mergeSorted } from '../src/slice/merge.js';

interface Item {
  ts: bigint;
  stream: string;
  seq: number;
  id: string;
}

async function* items(values: Item[]): AsyncGenerator<Item> {
  yield* values;
}

describe('mergeSorted', () => {
  it('merges ties by timestamp, stream name, and per-stream sequence', async () => {
    const merged = [];
    for await (const item of mergeSorted([
      items([
        { ts: 10n, stream: 'cam', seq: 0, id: 'cam-0' },
        { ts: 10n, stream: 'cam', seq: 1, id: 'cam-1' },
        { ts: 15n, stream: 'cam', seq: 2, id: 'cam-2' },
      ]),
      items([
        { ts: 10n, stream: 'imu', seq: 0, id: 'imu-0' },
        { ts: 12n, stream: 'imu', seq: 1, id: 'imu-1' },
      ]),
      items([]),
    ]))
      merged.push(item.id);
    expect(merged).toEqual(['cam-0', 'cam-1', 'imu-0', 'imu-1', 'cam-2']);
  });

  it('pulls each stream incrementally instead of buffering all records', async () => {
    let pulls = 0;
    async function* source(stream: string): AsyncGenerator<Item> {
      for (let seq = 0; seq < 1000; seq++) {
        pulls++;
        yield { ts: BigInt(seq), stream, seq, id: `${stream}-${seq}` };
      }
    }

    const merged = mergeSorted([source('cam'), source('imu')]);
    expect((await merged.next()).value?.id).toBe('cam-0');
    expect(pulls).toBe(2);
    expect((await merged.next()).value?.id).toBe('imu-0');
    expect(pulls).toBe(3);
    await merged.return(undefined);
  });
});
