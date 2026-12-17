import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { MalformedPayloadError } from '../src/errors.js';
import { parseChunk } from '../src/index/parseChunk.js';

function record(ts: bigint, payload: Uint8Array = Buffer.from('x')): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ts, 0);
  header.writeUInt32BE(payload.byteLength, 8);
  return Buffer.concat([header, payload]);
}

async function collect(body: Buffer, maxPayloadBytes = 1024) {
  const records = [];
  for await (const parsed of parseChunk(
    Readable.from(
      Array.from({ length: body.length }, (_, index) =>
        body.subarray(index, index + 1),
      ),
    ),
    maxPayloadBytes,
  ))
    records.push(parsed);
  return records;
}

describe('parseChunk', () => {
  it('accepts empty chunks and yields record offsets and lengths', async () => {
    expect(await collect(Buffer.alloc(0))).toEqual([]);
    expect(await collect(record(7n))).toEqual([{ ts: 7n, offset: 0, len: 1 }]);
    const first = record(42n, Buffer.from('abc'));
    const second = record(43n, Buffer.alloc(0));
    expect(await collect(Buffer.concat([first, second]))).toEqual([
      { ts: 42n, offset: 0, len: 3 },
      { ts: 43n, offset: first.length, len: 0 },
    ]);
  });

  it('allows equal timestamps and rejects decreasing timestamps', async () => {
    expect(await collect(Buffer.concat([record(4n), record(4n)]))).toHaveLength(
      2,
    );
    await expect(
      collect(Buffer.concat([record(5n), record(4n)])),
    ).rejects.toBeInstanceOf(MalformedPayloadError);
  });

  it.each([
    Buffer.from([0, 1, 2]),
    Buffer.concat([Buffer.alloc(12), Buffer.from([1])]),
  ])('rejects truncated record bytes', async (body) => {
    await expect(collect(body)).rejects.toBeInstanceOf(MalformedPayloadError);
  });

  it('rejects payload lengths over the configured cap before reading payload', async () => {
    const header = Buffer.alloc(12);
    header.writeBigUInt64BE(1n, 0);
    header.writeUInt32BE(9, 8);
    await expect(collect(header, 8)).rejects.toBeInstanceOf(
      MalformedPayloadError,
    );
  });
});
