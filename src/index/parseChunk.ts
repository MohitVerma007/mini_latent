import { MalformedPayloadError } from '../errors.js';

export interface ParsedChunkRecord {
  ts: bigint;
  offset: number;
  len: number;
}

export async function* parseChunk(
  source: AsyncIterable<Uint8Array>,
  maxPayloadBytes: number,
): AsyncGenerator<ParsedChunkRecord> {
  const header = Buffer.alloc(12);
  let headerBytes = 0;
  let absoluteOffset = 0;
  let recordOffset = 0;
  let payloadRemaining = 0;
  let previousTimestamp: bigint | null = null;

  for await (const input of source) {
    const bytes = Buffer.isBuffer(input)
      ? input
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    let cursor = 0;
    while (cursor < bytes.length) {
      if (payloadRemaining > 0) {
        const skipped = Math.min(payloadRemaining, bytes.length - cursor);
        cursor += skipped;
        absoluteOffset += skipped;
        payloadRemaining -= skipped;
        continue;
      }

      if (headerBytes === 0) recordOffset = absoluteOffset;
      const copied = Math.min(12 - headerBytes, bytes.length - cursor);
      bytes.copy(header, headerBytes, cursor, cursor + copied);
      headerBytes += copied;
      cursor += copied;
      absoluteOffset += copied;
      if (headerBytes < 12) continue;

      const ts = header.readBigUInt64BE(0);
      const len = header.readUInt32BE(8);
      if (len > maxPayloadBytes)
        throw new MalformedPayloadError('record_payload_too_large');
      if (previousTimestamp !== null && ts < previousTimestamp)
        throw new MalformedPayloadError('non_monotonic');
      previousTimestamp = ts;
      headerBytes = 0;
      payloadRemaining = len;
      yield { ts, offset: recordOffset, len };
    }
  }

  if (headerBytes > 0)
    throw new MalformedPayloadError('truncated_chunk_header');
  if (payloadRemaining > 0)
    throw new MalformedPayloadError('truncated_chunk_payload');
}
