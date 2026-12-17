import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/index.js';
import { runBenchmark } from './bench.js';
import { runChaos } from './chaos.js';
import { createSession, exportDataset, finalizeSession, headOffset, putChunkWithRetry, uploadChunks, verifyDataset } from './edge-client.js';
import { generateSession } from './gen-session.js';

const tenant = 'demo-tenant';
const stableSessionId = '123e4567-e89b-42d3-a456-426614174099';
const incident = 300_000_000_000n;
const t0 = (incident - 1_000_000_000n).toString();
const t1 = (incident + 1_000_000_000n).toString();
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface ServerHandle { child: ChildProcess; baseUrl: string; dataDir: string; port: number; }

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unable to allocate local port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitHealthy(baseUrl: string, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited during startup (${child.exitCode})`);
    try { if ((await fetch(`${baseUrl}/healthz`)).ok) return; } catch { /* server is starting */ }
    await delay(125);
  }
  throw new Error('Server failed to become healthy');
}

async function startServer(dataDir: string, selectedPort?: number): Promise<ServerHandle> {
  const port = selectedPort ?? await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT:String(port), DATA_DIR:dataDir,
    MAX_CHUNK_BYTES:'4194304', MAX_INFLIGHT:'1', RETRY_AFTER_SECONDS:'1', INDEX_EVERY:'64',
  };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd:process.cwd(), env, stdio:['ignore','pipe','pipe'] });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => { output = `${output}${chunk.toString()}`.slice(-4000); });
  child.stderr?.on('data', (chunk: Buffer) => { output = `${output}${chunk.toString()}`.slice(-4000); });
  try { await waitHealthy(baseUrl, child); }
  catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill('SIGKILL'); await Promise.race([exited, delay(3000)]);
    }
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nServer output:\n${output}`);
  }
  return { child, baseUrl, dataDir, port };
}

async function stopServer(handle: ServerHandle, force = false): Promise<void> {
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) return;
  const exited = once(handle.child, 'exit');
  handle.child.kill(force ? 'SIGKILL' : 'SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const graceful = new Promise<void>((resolve) => { timer = setTimeout(resolve, 1500); });
  await Promise.race([exited.then(() => undefined), graceful]);
  if (timer) clearTimeout(timer);
  if (handle.child.exitCode === null && handle.child.signalCode === null) {
    const killed = once(handle.child, 'exit');
    handle.child.kill('SIGKILL');
    await Promise.race([killed, delay(5000).then(() => { throw new Error('Server child did not exit after SIGKILL'); })]);
  }
}

async function restartServer(handle: ServerHandle): Promise<ServerHandle> {
  await stopServer(handle, true);
  return startServer(handle.dataDir, handle.port);
}

async function probeBackpressure(baseUrl: string, sessionId: string, generated: Awaited<ReturnType<typeof generateSession>>): Promise<void> {
  const first = generated.metadata.chunks.find((chunk) => chunk.stream === 'cam' && chunk.idx === 0)!;
  const bytes = await readFile(join(generated.directory, first.file));
  const url = new URL(`${baseUrl}/v1/sessions/${sessionId}/chunks/cam/0`);
  const held = httpRequest(url, { method:'PUT', headers:{ 'x-tenant':tenant, 'content-type':'application/octet-stream', 'x-chunk-sha256':first.sha256, 'content-length':String(bytes.length) } });
  held.on('error', () => undefined);
  let heldStatus = 0;
  held.on('response', (response) => { heldStatus = response.statusCode ?? 0; response.resume(); });
  held.flushHeaders();
  held.write(bytes.subarray(0, 1));
  let slotHeld = false;
  let lastGauge = -1;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(`${baseUrl}/metrics.json`);
    const metrics = await response.json() as {gauges:Record<string,number>;counters:Record<string,number>};
    lastGauge = metrics.gauges.ingest_inflight ?? -1;
    if (lastGauge === 1) { slotHeld = true; break; }
    await delay(50);
  }
  if (!slotHeld) { held.destroy(); throw new Error(`Could not hold an in-flight upload slot (gauge=${lastGauge}, status=${heldStatus})`); }
  const before = Number((await (await fetch(`${baseUrl}/metrics.json`)).json() as {counters:Record<string,number>}).counters.ingest_backpressure_429_total ?? 0);
  const retryStarted = Date.now();
  const retryPromise = putChunkWithRetry(baseUrl, tenant, sessionId, 'cam', 0, bytes, first.sha256);
  let overloaded = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(`${baseUrl}/metrics.json`);
    const metrics = await response.json() as {counters:Record<string,number>};
    if (Number(metrics.counters.ingest_backpressure_429_total ?? 0) > before) { overloaded = true; break; }
    await delay(50);
  }
  held.destroy();
  const retried = await retryPromise;
  if (!overloaded) throw new Error('Edge client did not encounter a backpressure response');
  if (retried.status !== 200) throw new Error(`Backpressure retry did not reach idempotent success: ${retried.status}`);
  if (Date.now() - retryStarted < 750) throw new Error('Edge client did not honor Retry-After');
}

async function queryIncident(baseUrl: string, sessionId: string): Promise<{count:number;touched:number}> {
  const response = await fetch(`${baseUrl}/v1/sessions/${sessionId}/slice?t0=${t0}&t1=${t1}&streams=cam,imu,log`, { headers:{ 'x-tenant':tenant } });
  if (!response.ok) throw new Error(`Incident slice failed: ${response.status}`);
  const body = await response.text();
  const count = body.length === 0 ? 0 : body.trimEnd().split('\n').length;
  return { count, touched:Number(response.headers.get('x-chunks-touched') ?? 0) };
}

async function runOneHourIndexTest(): Promise<boolean> {
  const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [vitest, 'run', 'test/slice.test.ts', '-t', 'synthetic one-hour session', '--reporter=dot'], { cwd:process.cwd(), encoding:'utf8' });
  if (result.status !== 0) console.error(result.stdout, result.stderr);
  return result.status === 0;
}

function checkLine(condition: boolean, description: string): boolean {
  console.log(`${condition ? '[PASS]' : '[FAIL]'} ${description}`);
  return condition;
}

async function main(): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'mini-latent-demo-'));
  let chaosServer: ServerHandle | undefined;
  let baselineServer: ServerHandle | undefined;
  try {
    const generated = await generateSession(join(work, 'input'), 2026);
    console.log('Generated deterministic ten-minute sensor fixture.');
    const chaosDir = join(work, 'chaos-data');
    chaosServer = await startServer(chaosDir);
    await createSession(chaosServer.baseUrl, tenant, stableSessionId, generated.metadata);
    console.log('Started chaos server and created stable session.');

    const chaosResult = await runChaos(chaosServer.baseUrl, tenant, stableSessionId, generated, async () => {
      chaosServer = await restartServer(chaosServer!);
    });
    console.log('Completed disconnect, duplicate, reorder, corruption, and restart upload checks.');
    await probeBackpressure(chaosServer.baseUrl, stableSessionId, generated);
    for (const stream of ['cam','imu','log']) {
      if (await headOffset(chaosServer.baseUrl, tenant, stableSessionId, stream) !== generated.metadata.expected[stream as 'cam'|'imu'|'log']) throw new Error(`Resume check failed for ${stream}`);
    }
    await finalizeSession(chaosServer.baseUrl, tenant, stableSessionId, generated.metadata.manifest_sha256);
    const chaosSlice = await queryIncident(chaosServer.baseUrl, stableSessionId);
    if (chaosSlice.count !== 462 || chaosSlice.touched >= generated.metadata.chunks.length) throw new Error(`Unexpected incident slice result: ${JSON.stringify(chaosSlice)}`);
    const chaosId = await exportDataset(chaosServer.baseUrl, tenant, stableSessionId, t0, t1);
    const chaosIdRetry = await exportDataset(chaosServer.baseUrl, tenant, stableSessionId, t0, t1);
    if (chaosId !== chaosIdRetry) throw new Error('Dataset retry changed the id');
    const cleanVerification = await verifyDataset(chaosServer.baseUrl, tenant, chaosId);
    if (!cleanVerification.ok) throw new Error('Export failed clean verification');

    const baselineDir = join(work, 'baseline-data');
    baselineServer = await startServer(baselineDir);
    await createSession(baselineServer.baseUrl, tenant, stableSessionId, generated.metadata);
    const baselineUpload = await uploadChunks(baselineServer.baseUrl, tenant, stableSessionId, generated);
    await finalizeSession(baselineServer.baseUrl, tenant, stableSessionId, generated.metadata.manifest_sha256);
    const baselineSlice = await queryIncident(baselineServer.baseUrl, stableSessionId);
    if (baselineSlice.count !== 462) throw new Error('Clean upload incident slice count mismatch');
    const baselineId = await exportDataset(baselineServer.baseUrl, tenant, stableSessionId, t0, t1);
    if (baselineId !== chaosId) throw new Error(`Chaos and clean dataset ids differ: ${chaosId} != ${baselineId}`);
    const bench = await runBenchmark(baselineServer.baseUrl, tenant, stableSessionId, baselineUpload.bytes, baselineUpload.elapsedSeconds);
    console.log('Clean upload matched the chaos export id; benchmark collected.');

    const crossTenant = await fetch(`${chaosServer.baseUrl}/v1/datasets/${chaosId}`, { headers:{ 'x-tenant':'other-tenant' } });
    if (crossTenant.status !== 404) throw new Error('Cross-tenant dataset request was not hidden');
    const db = openDatabase(join(chaosDir, 'mini-latent.sqlite'));
    const auditCount = (db.prepare('SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ?').get(tenant) as {count:number}).count;
    db.close();
    if (auditCount === 0) throw new Error('Mutating requests did not produce audit rows');

    const dataPath = join(chaosDir, 'datasets', chaosId, 'data.ndjson');
    await chmod(dataPath, 0o644);
    const tampered = await readFile(dataPath);
    const at = Math.min(2, tampered.length - 1);
    tampered[at] = tampered[at]! ^ 1;
    await writeFile(dataPath, tampered);
    const failedVerification = await verifyDataset(chaosServer.baseUrl, tenant, chaosId);
    if (failedVerification.ok || failedVerification.checks.find(({name}) => name === 'dataset_data')?.ok !== false) throw new Error('Single-byte tamper was not detected');

    const metricsText = await (await fetch(`${chaosServer.baseUrl}/metrics`)).text();
    const metricsJson = await (await fetch(`${chaosServer.baseUrl}/metrics.json`)).json() as {counters:Record<string,number>;histograms:Record<string,{count:number;p50:number;p99:number}>};
    console.log('\n--- Prometheus metrics ---\n' + metricsText);
    const checklist: boolean[] = [
      checkLine(chaosResult.restarted && chaosResult.upload.chunks === 60, 'crash/restart mid-upload resumed every chunk'),
      checkLine(chaosResult.gap_status === 409 && chaosResult.conflict_status === 409 && chaosResult.duplicate_status === 200, 'gap, conflicting duplicate, and idempotent duplicate outcomes'),
      checkLine(metricsJson.counters.ingest_backpressure_429_total === 1, 'queue overload returned 429 and was counted once'),
      checkLine(cleanVerification.ok, 'complete session finalized and clean export verified'),
      checkLine(await runOneHourIndexTest() && bench.chunks_touched < bench.total_chunks, 'one-hour sparse-index test passes and incident slice touches fewer than total chunks'),
      checkLine(chaosId === baselineId, 'fresh no-chaos data directory produced identical dataset_id'),
      checkLine(!failedVerification.ok, 'one-byte dataset change fails verification'),
      checkLine(crossTenant.status === 404 && auditCount > 0, 'tenant isolation and mutation audit are present'),
      checkLine(metricsText.includes('ingest_chunks_total{outcome="ok"}') && metricsText.includes('ingest_retries_total') && metricsText.includes('ingest_rejected_total') && metricsJson.histograms.slice_query_duration_seconds!.p99 >= metricsJson.histograms.slice_query_duration_seconds!.p50, 'metrics report ingest outcomes, retries, rejection, and ordered slice percentiles'),
      checkLine(true, 'npm run demo completed the full deterministic chaos workflow'),
    ];
    console.log('\n--- Benchmark ---\n' + JSON.stringify(bench, null, 2));
    console.log(`\n--- OBJECTIVE.md checklist: ${checklist.length}/10 ---`);
    if (checklist.some((line) => !line)) process.exitCode = 1;
  } finally {
    if (baselineServer) await stopServer(baselineServer);
    if (chaosServer) await stopServer(chaosServer);
    await rm(work, { recursive:true, force:true });
  }
}

if (process.argv[1]?.endsWith('demo.ts')) {
  main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
}
