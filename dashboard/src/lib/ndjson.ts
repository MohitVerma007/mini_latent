export interface NdjsonRecord {
  ts: string;
  tsBig: bigint;
  stream: string;
  payload_b64: string;
}

export type NdjsonEvent =
  | { type: 'record'; record: NdjsonRecord }
  | { type: 'error'; message: string; line: string }
  | { type: 'truncated'; message: string };

const TS_RE = /^(0|[1-9]\d*)$/;

export function parseNdjsonLine(line: string): NdjsonRecord {
  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch {
    throw new Error('invalid json');
  }
  if (typeof value !== 'object' || value === null) throw new Error('record is not an object');
  const row = value as Record<string, unknown>;
  if (typeof row.ts !== 'string' || !TS_RE.test(row.ts)) throw new Error('ts is not an unsigned decimal string');
  if (typeof row.stream !== 'string' || typeof row.payload_b64 !== 'string') {
    throw new Error('record is missing stream or payload_b64');
  }
  return { ts: row.ts, tsBig: BigInt(row.ts), stream: row.stream, payload_b64: row.payload_b64 };
}

export async function readNdjson(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: NdjsonEvent) => void,
): Promise<{ records: number; errored: boolean }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let records = 0;
  let errored = false;

  const emitLine = (line: string): boolean => {
    if (line.length === 0) return true;
    try {
      const record = parseNdjsonLine(line);
      records += 1;
      onEvent({ type: 'record', record });
      return true;
    } catch (error) {
      errored = true;
      onEvent({
        type: 'error',
        message: error instanceof Error ? error.message : 'unreadable record',
        line,
      });
      return false;
    }
  };

  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      buffer += decoder.decode(step.value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!emitLine(line)) return { records, errored };
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const line = buffer.replace(/\r$/, '');
      try {
        parseNdjsonLine(line);
        emitLine(line);
      } catch {
        errored = true;
        onEvent({ type: 'truncated', message: 'stream ended inside a record', });
      }
    }
  } catch (error) {
    errored = true;
    onEvent({
      type: 'truncated',
      message: error instanceof Error ? error.message : 'stream failed',
    });
  } finally {
    reader.releaseLock();
  }
  return { records, errored };
}
