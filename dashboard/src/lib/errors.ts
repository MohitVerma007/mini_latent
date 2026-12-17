export interface ApiErrorBody {
  error: string;
  message?: string;
  expected_offset?: number;
  missing?: Record<string, number[]>;
  [key: string]: unknown;
}

const ERROR_MESSAGES: Record<string, string> = {
  invalid_tenant: 'Invalid X-Tenant header. Must match ^[a-z0-9_-]{1,64}$.',
  invalid_session_body: 'Invalid session creation payload (requires >=1 stream with integer >=1 and no extra keys).',
  session_exists: 'A session with this session_id already exists for this tenant.',
  not_found: 'Resource not found for the current tenant.',
  invalid_stream: 'Stream must be one of cam, imu, log and declared on this session.',
  invalid_chunk_index: 'Chunk index must be a plain non-negative integer with no leading zeros.',
  invalid_chunk_sha256: 'X-Chunk-SHA256 header must be a 64-character lowercase/uppercase hex SHA-256 digest.',
  hash_mismatch: 'Uploaded chunk bytes did not match the declared X-Chunk-SHA256 header.',
  raw_chunk_body_required: 'Request must send raw bytes with Content-Type: application/octet-stream.',
  finalized: 'Session is already FINALIZED; new chunks cannot be uploaded.',
  hash_conflict: 'Chunk index already committed with a different SHA-256 hash.',
  gap: 'Chunk index skips ahead of the current committed offset.',
  unexpected_chunk: 'Chunk index is >= the session expected chunk count for this stream.',
  payload_too_large: 'Chunk payload exceeds the server MAX_CHUNK_BYTES limit.',
  record_payload_too_large: 'A record header inside the chunk declares a payload exceeding MAX_CHUNK_BYTES.',
  non_monotonic: 'Timestamps must be non-decreasing within a chunk and across consecutive chunks.',
  truncated_chunk_header: 'Chunk ended inside a 12-byte record header.',
  truncated_chunk_payload: 'Chunk ended before the declared record payload length.',
  invalid_sparse_offset: 'Server sparse chunk index offset is invalid.',
  invalid_chunk_record_length: 'Chunk record length exceeds chunk bounds.',
  overloaded: 'Server backpressure active (max inflight chunk uploads reached). Retry after Retry-After.',
  invalid_finalize_body: 'Finalize body must be { manifest_sha256: <64-hex> }.',
  incomplete: 'Cannot finalize: some expected chunks are still missing.',
  manifest_mismatch: 'Supplied manifest_sha256 does not match the server-computed canonical chunk manifest.',
  already_finalized: 'Session is already FINALIZED with a different manifest_sha256.',
  invalid_slice_range: 'Slice range requires unsigned integers with t0 < t1.',
  invalid_streams: 'Streams parameter must be unique comma-separated names declared on the session(s).',
  invalid_dataset_body: 'Dataset request requires session_ids, t0, t1, and streams with no extra keys.',
  invalid_dataset_range: 'Dataset range requires unsigned 64-bit decimal strings with t0 < t1.',
  session_not_finalized: 'All source sessions must be FINALIZED before exporting a dataset.',
  internal_error: 'Server returned an internal error (500).',
};

export function describeApiError(status: number, body: unknown): string {
  if (status === 0) return 'Network failure or request aborted before receiving a response.';
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const err = body as ApiErrorBody;
    if (err.message && ERROR_MESSAGES[err.message]) return ERROR_MESSAGES[err.message]!;
    if (err.error && ERROR_MESSAGES[err.error]) return ERROR_MESSAGES[err.error]!;
    if (err.message) return `${err.error}: ${err.message}`;
    return err.error;
  }
  if (status >= 500) return `Server error (${status}).`;
  return `HTTP ${status}`;
}

export type StatusTone = 'green' | 'amber' | 'orange' | 'purple' | 'red' | 'grey';

export function statusTone(status: number | null): StatusTone {
  if (status === null || status === 0) return 'grey';
  if (status >= 200 && status < 300) return 'green';
  if (status === 413) return 'orange';
  if (status === 429) return 'purple';
  if (status === 400 || status === 409 || status === 422) return 'amber';
  if (status >= 500) return 'red';
  return 'amber';
}

export function toneClasses(tone: StatusTone): string {
  switch (tone) {
    case 'green':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'amber':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    case 'orange':
      return 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30';
    case 'purple':
      return 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30';
    case 'red':
      return 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30';
    case 'grey':
      return 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300 border-zinc-500/30';
  }
}
