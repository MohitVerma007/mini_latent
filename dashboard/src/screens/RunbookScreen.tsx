import { Card, CopyButton, EndpointFooter } from '../components/ui';

function ShellBlock({ title, cmd }: { title: string; cmd: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="mb-1.5 flex items-center justify-between text-xs font-semibold">
        <span>{title}</span>
        <CopyButton text={cmd} label="Copy shell" />
      </div>
      <pre className="overflow-x-auto rounded bg-zinc-950 p-2.5 font-mono text-xs text-zinc-100">
        {cmd}
      </pre>
    </div>
  );
}

export function RunbookScreen() {
  const killCmd = `# 1. Start the server (in repo root)
npm run dev

# 2. In Ingest -> Resumable Batch Uploader:
#    Set N=8 chunks and click "Upload 8 Chunks" (or kill mid-upload).
#    In another terminal, find the PID and send SIGKILL:
pkill -9 -f "src/server.ts"

# 3. Restart the server:
npm run dev

# 4. Back in MiniLatent Console -> Ingest:
#    Click "Resume (HEAD -> Continue)" to query X-Committed-Offset
#    and resume uploading from the exact last committed chunk.`;

  const tamperCmd = `# 1. Export a dataset in the Datasets screen and note its <dataset_id>.
#    Verify it first to confirm PASS (ok=true).

# 2. Locate the exported dataset directory under DATA_DIR (e.g. ./data/mini-latent-dev/datasets/<dataset_id>)
#    and flip 1 byte in data.ndjson (macOS/Linux):
chmod u+w ./data/mini-latent-dev/datasets/<dataset_id>/data.ndjson
printf 'X' | dd of=./data/mini-latent-dev/datasets/<dataset_id>/data.ndjson bs=1 seek=0 count=1 conv=notrunc
chmod 444 ./data/mini-latent-dev/datasets/<dataset_id>/data.ndjson

# Or via Node.js (cross-platform, incl. Windows):
node -e "const fs=require('fs');const p='./data/mini-latent-dev/datasets/<dataset_id>/data.ndjson';fs.chmodSync(p,0o644);const b=fs.readFileSync(p);b[0]=b[0]^0xff;fs.writeFileSync(p,b);fs.chmodSync(p,0o444);"

# 3. Back in MiniLatent Console -> Datasets:
#    Click "Verify Dataset (GET /verify)".
#    Expected: HTTP 200 with ok=false and dataset_data check failing ("TAMPER DETECTED").`;

  const auditCmd = `# The server records every /v1/* mutation in SQLite table audit_log,
# and intentionally exposes no HTTP read API for it.
# Inspect locally with Node.js (or sqlite3):
node -e "const Database=require('better-sqlite3');const db=new Database('./data/mini-latent-dev/mini-latent.sqlite',{readonly:true});console.table(db.prepare('SELECT id,ts,tenant_id,method,path,status,outcome FROM audit_log ORDER BY id DESC LIMIT 20').all());"`;

  return (
    <div className="space-y-4">
      <Card
        title="Operator Runbook"
        subtitle="Shell procedures for host-level resilience and tamper demos the browser cannot execute directly"
      >
        <div className="space-y-4">
          <ShellBlock
            title="1. Crash Recovery: kill -9 Server Mid-Upload, Then Resume From UI"
            cmd={killCmd}
          />
          <ShellBlock
            title="2. Tamper Detection: Flip 1 Byte in Dataset data.ndjson, Then Verify in UI"
            cmd={tamperCmd}
          />
          <ShellBlock
            title="3. Audit Log Inspection (Note: No HTTP Read Endpoint Exists)"
            cmd={auditCmd}
          />
        </div>
      </Card>

      <EndpointFooter endpoints={['Static runbook (pairs with HEAD /v1/sessions/:id/chunks & GET /v1/datasets/:id/verify)']} />
    </div>
  );
}
