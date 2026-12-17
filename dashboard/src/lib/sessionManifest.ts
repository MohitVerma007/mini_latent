import { canonicalJson } from './canonicalJson';
import { sha256Hex } from './chunk';

export interface ManifestChunk {
  stream: string;
  idx: number;
  sha256: string;
  bytes: number;
}

/** Same ordering as finalize in src/ingest/sessions.ts: stream, then idx. */
export function manifestEntries(chunks: readonly ManifestChunk[]): ManifestChunk[] {
  return [...chunks]
    .map(({ stream, idx, sha256, bytes }) => ({ stream, idx, sha256, bytes }))
    .sort(
      (left, right) =>
        (left.stream < right.stream ? -1 : left.stream > right.stream ? 1 : 0) || left.idx - right.idx,
    );
}

export function manifestJson(chunks: readonly ManifestChunk[]): string {
  return canonicalJson(manifestEntries(chunks));
}

export async function sessionManifestSha256(chunks: readonly ManifestChunk[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(manifestJson(chunks)));
}
