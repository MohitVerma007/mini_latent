import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonicalJson';

describe('canonicalJson', () => {
  it('recursively sorts object keys with no whitespace', () => {
    const input = {
      z: 1,
      a: { d: true, b: [3, { y: 'y', x: 'x' }, 1] },
      m: null,
    };
    expect(canonicalJson(input)).toBe(
      '{"a":{"b":[3,{"x":"x","y":"y"},1],"d":true},"m":null,"z":1}',
    );
  });

  it('rejects undefined, non-finite numbers, bigint, and cycles', () => {
    expect(() => canonicalJson(undefined)).toThrow();
    expect(() => canonicalJson(Number.NaN)).toThrow();
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => canonicalJson(1n)).toThrow();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow();
  });
});
