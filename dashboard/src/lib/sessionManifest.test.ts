import { describe, expect, it } from 'vitest';
import { sha256Hex } from './chunk';
import { manifestEntries, manifestJson, sessionManifestSha256 } from './sessionManifest';

describe('sessionManifest', () => {
  it('sorts entries by stream then idx and uses canonical JSON', async () => {
    const unsorted = [
      { stream: 'log', idx: 1, sha256: 'b'.repeat(64), bytes: 10 },
      { stream: 'cam', idx: 2, sha256: 'c'.repeat(64), bytes: 20 },
      { stream: 'cam', idx: 0, sha256: 'a'.repeat(64), bytes: 30 },
    ];
    const sorted = manifestEntries(unsorted);
    expect(sorted.map((item) => `${item.stream}:${item.idx}`)).toEqual(['cam:0', 'cam:2', 'log:1']);

    const json = manifestJson(unsorted);
    expect(json).toBe(
      `[{"bytes":30,"idx":0,"sha256":"${'a'.repeat(64)}","stream":"cam"},{"bytes":20,"idx":2,"sha256":"${'c'.repeat(64)}","stream":"cam"},{"bytes":10,"idx":1,"sha256":"${'b'.repeat(64)}","stream":"log"}]`,
    );

    const hash = await sessionManifestSha256(unsorted);
    const expected = await sha256Hex(new TextEncoder().encode(json));
    expect(hash).toBe(expected);
  });
});
