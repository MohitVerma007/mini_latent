const U64_RANGE = 1n << 64n;
const U64_BIAS = 1n << 63n;

export function encodeTimestamp(ts: bigint): bigint {
  if (ts < 0n || ts >= U64_RANGE)
    throw new RangeError('Timestamp must fit unsigned 64-bit range');
  return ts - U64_BIAS;
}

export function decodeTimestamp(stored: bigint): bigint {
  return stored + U64_BIAS;
}

export function timestampBound(value: number | bigint): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError(
        'Timestamp bound must be a non-negative safe integer',
      );
    return BigInt(value);
  }
  if (value < 0n || value >= U64_RANGE)
    throw new RangeError('Timestamp bound must fit unsigned 64-bit range');
  return value;
}
