CREATE TABLE sessions (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('OPEN', 'FINALIZED')),
  expected_json TEXT NOT NULL,
  manifest_sha256 TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE chunks (
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  idx INTEGER NOT NULL CHECK (idx >= 0),
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
  t_min INTEGER,
  t_max INTEGER,
  records INTEGER,
  path TEXT NOT NULL,
  PRIMARY KEY (tenant_id, session_id, stream, idx),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  detail_json TEXT NOT NULL
);

CREATE TABLE datasets (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
