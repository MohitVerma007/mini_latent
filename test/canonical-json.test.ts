import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/util/canonicalJson.js';

describe('canonicalJson', () => {
  it('sorts object keys recursively without whitespace', () => {
    expect(
      canonicalJson({ z: 1, a: { y: true, b: [3, { z: 0, a: 2 }] } }),
    ).toBe('{"a":{"b":[3,{"a":2,"z":0}],"y":true},"z":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it.each([
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])('rejects non-JSON value %s', (value) => {
    expect(() => canonicalJson({ nested: value })).toThrow();
  });

  it('rejects sparse array entries as undefined values', () => {
    const sparse = new Array(1);
    expect(() => canonicalJson(sparse)).toThrow(/undefined/);
  });

  it('preserves special object keys while sorting', () => {
    expect(canonicalJson(JSON.parse('{"__proto__":1,"constructor":2}'))).toBe(
      '{"__proto__":1,"constructor":2}',
    );
  });
});
