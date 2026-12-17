export type StreamName = 'cam' | 'imu' | 'log';

export interface ChunkMeta {
  stream: StreamName;
  idx: number;
  sha256: string;
  bytes: number;
  tMin: string;
  tMax: string;
}

export interface SessionEntry {
  id: string;
  expected: Partial<Record<StreamName, number>>;
  chunks: ChunkMeta[];
  incidentTs: string | null;
  serverState: 'OPEN' | 'FINALIZED' | 'unknown';
  corrupt: boolean;
  createdAt: string;
}

export interface DatasetEntry {
  id: string;
  sessionIds: string[];
  t0: string;
  t1: string;
  streams: StreamName[];
  createdAt: string;
}

export interface RegistryV1 {
  version: 1;
  savedTenants: string[];
  tenants: Record<string, { sessions: SessionEntry[]; datasets: DatasetEntry[] }>;
}

const KEY = 'minilatent.registry.v1';

export function emptyRegistry(): RegistryV1 {
  return { version: 1, savedTenants: [], tenants: {} };
}

function bucket(registry: RegistryV1, tenant: string): { sessions: SessionEntry[]; datasets: DatasetEntry[] } {
  return registry.tenants[tenant] ?? { sessions: [], datasets: [] };
}

export function rememberTenant(registry: RegistryV1, tenant: string): RegistryV1 {
  const savedTenants = registry.savedTenants.includes(tenant)
    ? registry.savedTenants
    : [...registry.savedTenants, tenant];
  return {
    ...registry,
    savedTenants,
    tenants: { ...registry.tenants, [tenant]: bucket(registry, tenant) },
  };
}

export function upsertSession(registry: RegistryV1, tenant: string, session: SessionEntry): RegistryV1 {
  const current = bucket(registry, tenant);
  const sessions = current.sessions.some((item) => item.id === session.id)
    ? current.sessions.map((item) => (item.id === session.id ? { ...item, ...session, chunks: session.chunks.length > 0 ? session.chunks : item.chunks } : item))
    : [session, ...current.sessions];
  return {
    ...rememberTenant(registry, tenant),
    tenants: { ...registry.tenants, [tenant]: { ...current, sessions } },
  };
}

export function putChunkMeta(registry: RegistryV1, tenant: string, sessionId: string, chunk: ChunkMeta): RegistryV1 {
  const current = bucket(registry, tenant);
  const sessions = current.sessions.map((session) => {
    if (session.id !== sessionId) return session;
    const chunks = session.chunks.filter((item) => item.stream !== chunk.stream || item.idx !== chunk.idx);
    chunks.push(chunk);
    chunks.sort((left, right) => (left.stream < right.stream ? -1 : left.stream > right.stream ? 1 : 0) || left.idx - right.idx);
    return { ...session, chunks };
  });
  return { ...registry, tenants: { ...registry.tenants, [tenant]: { ...current, sessions } } };
}

export function markSession(
  registry: RegistryV1,
  tenant: string,
  sessionId: string,
  patch: Partial<Pick<SessionEntry, 'serverState' | 'corrupt' | 'expected' | 'incidentTs'>>,
): RegistryV1 {
  const current = bucket(registry, tenant);
  const sessions = current.sessions.map((session) => (session.id === sessionId ? { ...session, ...patch } : session));
  return { ...registry, tenants: { ...registry.tenants, [tenant]: { ...current, sessions } } };
}

export function addDataset(registry: RegistryV1, tenant: string, dataset: DatasetEntry): RegistryV1 {
  const current = bucket(registry, tenant);
  const datasets = current.datasets.some((item) => item.id === dataset.id)
    ? current.datasets.map((item) => (item.id === dataset.id ? dataset : item))
    : [dataset, ...current.datasets];
  return {
    ...rememberTenant(registry, tenant),
    tenants: { ...registry.tenants, [tenant]: { sessions: current.sessions, datasets } },
  };
}

export function clearRegistry(): RegistryV1 {
  return emptyRegistry();
}

function isStream(value: unknown): value is StreamName {
  return value === 'cam' || value === 'imu' || value === 'log';
}

function isChunk(value: unknown): value is ChunkMeta {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Partial<ChunkMeta>;
  return (
    isStream(row.stream) &&
    typeof row.idx === 'number' &&
    typeof row.sha256 === 'string' &&
    typeof row.bytes === 'number' &&
    typeof row.tMin === 'string' &&
    typeof row.tMax === 'string'
  );
}

function isSession(value: unknown): value is SessionEntry {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Partial<SessionEntry>;
  return typeof row.id === 'string' && Array.isArray(row.chunks) && row.chunks.every(isChunk);
}

export function importRegistry(value: unknown): RegistryV1 {
  if (typeof value !== 'object' || value === null) throw new Error('Registry JSON must be an object');
  const raw = value as Partial<RegistryV1>;
  if (raw.version !== 1 || typeof raw.tenants !== 'object' || raw.tenants === null) {
    throw new Error('Unsupported registry file');
  }
  const tenants: RegistryV1['tenants'] = {};
  for (const [tenant, data] of Object.entries(raw.tenants)) {
    if (typeof data !== 'object' || data === null) continue;
    const sessions = Array.isArray(data.sessions) ? data.sessions.filter(isSession) : [];
    const datasets = Array.isArray(data.datasets)
      ? data.datasets.filter((item): item is DatasetEntry => {
          if (typeof item !== 'object' || item === null) return false;
          const row = item as Partial<DatasetEntry>;
          return typeof row.id === 'string' && Array.isArray(row.sessionIds) && typeof row.t0 === 'string';
        })
      : [];
    tenants[tenant] = { sessions, datasets };
  }
  const savedTenants = Array.isArray(raw.savedTenants)
    ? raw.savedTenants.filter((item): item is string => typeof item === 'string')
    : Object.keys(tenants);
  return { version: 1, savedTenants, tenants };
}

export function loadRegistry(storage: Pick<Storage, 'getItem'>): RegistryV1 {
  const text = storage.getItem(KEY);
  if (!text) return emptyRegistry();
  try {
    return importRegistry(JSON.parse(text) as unknown);
  } catch {
    return emptyRegistry();
  }
}

export function saveRegistry(storage: Pick<Storage, 'setItem'>, registry: RegistryV1): void {
  storage.setItem(KEY, JSON.stringify(registry));
}

export function tenantData(registry: RegistryV1, tenant: string): { sessions: SessionEntry[]; datasets: DatasetEntry[] } {
  return bucket(registry, tenant);
}
