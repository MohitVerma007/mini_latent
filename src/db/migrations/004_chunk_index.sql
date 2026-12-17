CREATE TABLE chunk_index (
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  idx INTEGER NOT NULL,
  record_idx INTEGER NOT NULL CHECK (record_idx >= 0),
  ts INTEGER NOT NULL,
  offset_in_chunk INTEGER NOT NULL CHECK (offset_in_chunk >= 0),
  PRIMARY KEY (tenant_id, session_id, stream, idx, record_idx),
  FOREIGN KEY (tenant_id, session_id, stream, idx)
    REFERENCES chunks (tenant_id, session_id, stream, idx)
);

CREATE INDEX idx_chunk_index_seek
ON chunk_index (tenant_id, session_id, stream, idx, ts, record_idx);

CREATE INDEX idx_chunks_time
ON chunks (tenant_id, session_id, stream, t_min);
