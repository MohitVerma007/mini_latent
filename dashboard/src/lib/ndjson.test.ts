import { describe, expect, it } from 'vitest';
import { parseNdjsonLine, readNdjson, type NdjsonEvent } from './ndjson';

function streamFromChunks(chunks: Array<string | Error>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      const next = chunks[i++];
      if (next instanceof Error) {
        controller.error(next);
        return;
      }
      controller.enqueue(encoder.encode(next));
    },
  });
}

describe('ndjson reader', () => {
  it('parses valid lines with 64-bit decimal timestamps as BigInt', () => {
    const rec = parseNdjsonLine(
      '{"ts":"18446744073709551600","stream":"cam","payload_b64":"aGVsbG8="}',
    );
    expect(rec.ts).toBe('18446744073709551600');
    expect(rec.tsBig).toBe(18446744073709551600n);
    expect(rec.stream).toBe('cam');
  });

  it('handles lines split across chunks and trailing newline-free valid line', async () => {
    const events: NdjsonEvent[] = [];
    const result = await readNdjson(
      streamFromChunks([
        '{"ts":"10","stream":"cam","pay',
        'load_b64":"YQ=="}\n{"ts":"20","stream":"imu","payload_b64":"Yg=="}',
      ]),
      (e) => events.push(e),
    );
    expect(result).toEqual({ records: 2, errored: false });
    expect(events).toHaveLength(2);
  });

  it('reports truncated trailing partial line', async () => {
    const events: NdjsonEvent[] = [];
    const result = await readNdjson(
      streamFromChunks(['{"ts":"10","stream":"cam","payload_b64":"YQ=="}\n{"ts":"20"']),
      (e) => events.push(e),
    );
    expect(result).toEqual({ records: 1, errored: true });
    expect(events[1]?.type).toBe('truncated');
  });

  it('reports mid-stream reader errors cleanly', async () => {
    const events: NdjsonEvent[] = [];
    const result = await readNdjson(
      streamFromChunks([
        '{"ts":"10","stream":"cam","payload_b64":"YQ=="}\n',
        new Error('connection reset'),
      ]),
      (e) => events.push(e),
    );
    expect(result).toEqual({ records: 1, errored: true });
    expect(events[1]).toEqual({ type: 'truncated', message: 'connection reset' });
  });
});
