// Port of src/util/canonicalJson.ts. Key order, rejection rules, and
// JSON.stringify output must stay identical to the server.

function normalize(value: unknown, ancestors: Set<object>): unknown {
  if (value === undefined) throw new TypeError('Canonical JSON does not support undefined');
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new TypeError('Canonical JSON requires finite numbers');
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  )
    return value;
  if (typeof value !== 'object')
    throw new TypeError(`Canonical JSON does not support ${typeof value}`);
  if (ancestors.has(value)) throw new TypeError('Canonical JSON cannot encode cycles');

  ancestors.add(value);
  try {
    if (Array.isArray(value))
      return Array.from({ length: value.length }, (_, index) => normalize(value[index], ancestors));

    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      sorted[key] = normalize((value as Record<string, unknown>)[key], ancestors);
    }
    return sorted;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(normalize(value, new Set<object>()));
  if (json === undefined) throw new TypeError('Canonical JSON value is not serializable');
  return json;
}
