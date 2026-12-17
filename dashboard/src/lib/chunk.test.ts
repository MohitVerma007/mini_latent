import { describe, expect, it } from 'vitest';
import {
  chunkBounds,
  decodeRecordHeader,
  encodeChunk,
  encodeRecord,
  nonMonotonicChunk,
  oversizeChunk,
  sha256Hex,
  truncatedHeaderChunk,
  truncatedPayloadChunk,
  validChunk,
} from './chunk';

describe('chunk codec', () => {
  it('encodes 64-bit unsigned timestamps and 32-bit payload lengths big-endian', () => {
    const ts = 1_700_000_000_000_000_123n;
    const payload = new TextEncoder().encode('hello');
    const bytes = encodeRecord(ts, payload);
    expect(bytes.byteLength).toBe(12 + 5);

    const header = decodeRecordHeader(bytes);
    expect(header.ts).toBe(ts);
    expect(header.len).toBe(5);
    expect(new TextDecoder().decode(bytes.subarray(12))).toBe('hello');
  });

  it('handles uint64 boundary values above Number.MAX_SAFE_INTEGER', () => {
    const hugeTs = 0xffff_ffff_ffff_fff0n;
    const bytes = encodeRecord(hugeTs, new Uint8Array([42]));
    const header = decodeRecordHeader(bytes);
    expect(header.ts).toBe(hugeTs);
    expect(header.ts.toString()).toBe('18446744073709551600');
  });

  it('rejects out-of-range timestamps', () => {
    expect(() => encodeRecord(-1n, new Uint8Array())).toThrow();
    expect(() => encodeRecord(1n << 64n, new Uint8Array())).toThrow();
  });

  it('builds valid monotonic chunks and computes bounds', () => {
    const bytes = validChunk({
      count: 3,
      start: 100n,
      step: 50n,
      payload: new Uint8Array([1, 2]),
    });
    expect(bytes.byteLength).toBe(3 * 14);
    expect(decodeRecordHeader(bytes.subarray(0, 14)).ts).toBe(100n);
    expect(decodeRecordHeader(bytes.subarray(14, 28)).ts).toBe(150n);
    expect(decodeRecordHeader(bytes.subarray(28, 42)).ts).toBe(200n);

    const bounds = chunkBounds([
      { ts: 100n, payload: new Uint8Array() },
      { ts: 200n, payload: new Uint8Array() },
    ]);
    expect(bounds).toEqual({ tMin: 100n, tMax: 200n });
  });

  it('generates truncated, non-monotonic, and oversize chunks', () => {
    expect(truncatedHeaderChunk().byteLength).toBeLessThan(12);
    expect(() => decodeRecordHeader(truncatedHeaderChunk())).toThrow();

    const truncPayload = truncatedPayloadChunk(50n);
    const hdr = decodeRecordHeader(truncPayload);
    expect(hdr.ts).toBe(50n);
    expect(hdr.len).toBe(4);
    expect(truncPayload.byteLength).toBe(13);

    const badOrder = nonMonotonicChunk();
    const first = decodeRecordHeader(badOrder.subarray(0, 13));
    const second = decodeRecordHeader(badOrder.subarray(13, 26));
    expect(second.ts < first.ts).toBe(true);

    expect(oversizeChunk(1024).byteLength).toBe(1025);
  });

  it('computes SHA-256 hex digest using Web Crypto', async () => {
    const digest = await sha256Hex(new TextEncoder().encode('abc'));
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    const full = new Uint8Array([0, 97, 98, 99, 0]);
    const sliceDigest = await sha256Hex(full.subarray(1, 4));
    expect(sliceDigest).toBe(digest);
  });

  it('concatenates multiple records cleanly', () => {
    const buf = encodeChunk([
      { ts: 1n, payload: new Uint8Array([1]) },
      { ts: 2n, payload: new Uint8Array([2, 3]) },
    ]);
    expect(buf.byteLength).toBe(13 + 14);
  });
});
