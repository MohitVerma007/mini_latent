export interface ChunkRecord {
  ts: bigint;
  payload: Uint8Array;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const view: Uint8Array<ArrayBuffer> =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? (bytes as Uint8Array<ArrayBuffer>)
      : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-256', view);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function encodeRecord(ts: bigint, payload: Uint8Array): Uint8Array {
  if (ts < 0n || ts > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('Timestamp must fit an unsigned 64-bit integer');
  }
  if (payload.byteLength > 0xffff_ffff) throw new RangeError('Payload length exceeds uint32');
  const out = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, ts, false);
  view.setUint32(8, payload.byteLength, false);
  out.set(payload, 12);
  return out;
}

export function encodeChunk(records: readonly ChunkRecord[]): Uint8Array {
  const parts = records.map((record) => encodeRecord(record.ts, record.payload));
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function decodeRecordHeader(bytes: Uint8Array): { ts: bigint; len: number } {
  if (bytes.byteLength < 12) throw new RangeError('Truncated record header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { ts: view.getBigUint64(0, false), len: view.getUint32(8, false) };
}

export function hexPreview(bytes: Uint8Array, max = 24): string {
  return [...bytes.subarray(0, max)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

export function validChunk(options: {
  count: number;
  start: bigint;
  step: bigint;
  payload: Uint8Array;
}): Uint8Array {
  if (options.count < 1) throw new RangeError('A valid chunk needs at least one record');
  if (options.step < 0n) throw new RangeError('Step must be non-negative for a valid chunk');
  const records: ChunkRecord[] = [];
  for (let index = 0; index < options.count; index += 1) {
    records.push({ ts: options.start + options.step * BigInt(index), payload: options.payload });
  }
  return encodeChunk(records);
}

export function truncatedHeaderChunk(): Uint8Array {
  return Uint8Array.from([0, 0, 0, 0, 0, 1]);
}

export function truncatedPayloadChunk(ts: bigint): Uint8Array {
  const header = encodeRecord(ts, new Uint8Array(4));
  return header.subarray(0, 12 + 1);
}

export function nonMonotonicChunk(payload: Uint8Array = new Uint8Array([1])): Uint8Array {
  return encodeChunk([
    { ts: 2n, payload },
    { ts: 1n, payload },
  ]);
}

export function oversizeChunk(maxChunkBytes: number): Uint8Array {
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1) {
    throw new RangeError('maxChunkBytes must be a positive safe integer');
  }
  return new Uint8Array(maxChunkBytes + 1);
}

export function decodeChunk(bytes: Uint8Array): ChunkRecord[] {
  const records: ChunkRecord[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    const header = decodeRecordHeader(bytes.subarray(offset));
    const end = offset + 12 + header.len;
    if (end > bytes.byteLength) throw new RangeError('Truncated record payload');
    records.push({ ts: header.ts, payload: bytes.subarray(offset + 12, end) });
    offset = end;
  }
  return records;
}

export function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function chunkBounds(records: readonly ChunkRecord[]): { tMin: bigint; tMax: bigint } {
  const first = records[0];
  const last = records[records.length - 1];
  if (!first || !last) throw new RangeError('Chunk has no records');
  return { tMin: first.ts, tMax: last.ts };
}
