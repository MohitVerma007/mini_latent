import { performance } from 'node:perf_hooks';

export interface BenchResult {
  ingest_mb_per_second: number;
  slice_p50_ms: number;
  slice_p99_ms: number;
  chunks_touched: number;
  total_chunks: number;
  iterations: number;
}

function percentile(values: number[], quantile: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)] ?? 0;
}

export async function runBenchmark(baseUrl: string, tenant: string, sessionId: string, ingestBytes: number, ingestSeconds: number, iterations = 100): Promise<BenchResult> {
  const headers = { 'x-tenant':tenant };
  const session = await fetch(`${baseUrl}/v1/sessions/${sessionId}`, { headers });
  if (!session.ok) throw new Error(`Unable to read session for benchmark: ${session.status}`);
  const committed = (await session.json() as {committed:Record<string,number>}).committed;
  const totalChunks = Object.values(committed).reduce((sum, count) => sum + count, 0);
  const center = 300_000_000_000n;
  const url = `${baseUrl}/v1/sessions/${sessionId}/slice?t0=${center - 1_000_000_000n}&t1=${center + 1_000_000_000n}&streams=cam,imu,log`;
  const durations: number[] = [];
  let touched = 0;
  for (let i = 0; i < iterations; i++) {
    const started = performance.now();
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`Benchmark slice failed: ${response.status}`);
    await response.arrayBuffer();
    durations.push(performance.now() - started);
    touched = Number(response.headers.get('x-chunks-touched') ?? 0);
  }
  return {
    ingest_mb_per_second: ingestSeconds > 0 ? ingestBytes / 1_048_576 / ingestSeconds : 0,
    slice_p50_ms: percentile(durations, 0.5),
    slice_p99_ms: percentile(durations, 0.99),
    chunks_touched: touched,
    total_chunks: totalChunks,
    iterations,
  };
}

if (process.argv[1]?.endsWith('bench.ts')) {
  const [baseUrl, tenant, sessionId, bytesText, secondsText, iterationsText] = process.argv.slice(2);
  const bytes = Number(bytesText); const seconds = Number(secondsText);
  if (!baseUrl || !tenant || !sessionId || !Number.isFinite(bytes) || !Number.isFinite(seconds))
    throw new Error('Usage: npm run bench -- <base-url> <tenant> <session-id> <ingest-bytes> <ingest-seconds> [iterations]');
  console.log(JSON.stringify(await runBenchmark(baseUrl, tenant, sessionId, bytes, seconds, Number(iterationsText ?? 100)), null, 2));
}
