import Database from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type SqliteDatabase = InstanceType<typeof Database>;

export function openDatabase(path: string): SqliteDatabase {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function runMigrations(
  db: SqliteDatabase,
  migrationDir = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations'),
): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  const files = readdirSync(migrationDir)
    .filter((file) => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
    .sort();
  const applied = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(applied.map(({ version }) => version));
  const recordMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name) VALUES (?, ?)',
  );

  for (const file of files) {
    const version = Number(file.split('_', 1)[0]);
    if (appliedVersions.has(version)) continue;
    const sql = readFileSync(resolve(migrationDir, file), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      recordMigration.run(version, file);
    })();
  }
}
