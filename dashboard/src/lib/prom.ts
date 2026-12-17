export interface PromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface PromHistogram {
  buckets: Array<{ le: string; value: number }>;
  sum: number | null;
  count: number | null;
}

export interface PromText {
  samples: PromSample[];
  histograms: Record<string, PromHistogram>;
}

function parseLabels(source: string): Record<string, string> {
  const labels: Record<string, string> = {};
  let index = 0;
  while (index < source.length) {
    const eq = source.indexOf('=', index);
    if (eq < 0) break;
    const key = source.slice(index, eq).trim();
    if (source[eq + 1] !== '"') break;
    let cursor = eq + 2;
    let value = '';
    while (cursor < source.length) {
      const ch = source[cursor];
      if (ch === '\\') {
        const next = source[cursor + 1] ?? '';
        value += next === 'n' ? '\n' : next;
        cursor += 2;
        continue;
      }
      if (ch === '"') {
        cursor += 1;
        break;
      }
      value += ch;
      cursor += 1;
    }
    labels[key] = value;
    while (source[cursor] === ',' || source[cursor] === ' ') cursor += 1;
    index = cursor;
  }
  return labels;
}

function parseLine(line: string): PromSample | null {
  const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(\S+)$/.exec(line);
  if (!match) return null;
  const name = match[1];
  const labels = match[3] ? parseLabels(match[3]) : {};
  const value = Number(match[4]);
  if (!name || !Number.isFinite(value)) return null;
  return { name, labels, value };
}

export function parsePrometheus(text: string): PromText {
  const samples: PromSample[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const sample = parseLine(line);
    if (sample) samples.push(sample);
  }

  const histograms: Record<string, PromHistogram> = {};
  const ensure = (name: string): PromHistogram => {
    const existing = histograms[name];
    if (existing) return existing;
    const created: PromHistogram = { buckets: [], sum: null, count: null };
    histograms[name] = created;
    return created;
  };
  for (const sample of samples) {
    if (sample.name.endsWith('_bucket')) {
      const base = sample.name.slice(0, -'_bucket'.length);
      ensure(base).buckets.push({ le: sample.labels.le ?? '', value: sample.value });
    } else if (sample.name.endsWith('_sum')) {
      ensure(sample.name.slice(0, -'_sum'.length)).sum = sample.value;
    } else if (sample.name.endsWith('_count')) {
      ensure(sample.name.slice(0, -'_count'.length)).count = sample.value;
    }
  }
  return { samples, histograms };
}

export function sampleValue(samples: readonly PromSample[], name: string, labels: Record<string, string> = {}): number | null {
  const found = samples.find((sample) => {
    if (sample.name !== name) return false;
    const keys = Object.keys(labels);
    return keys.every((key) => sample.labels[key] === labels[key]);
  });
  return found ? found.value : null;
}
