import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createApiClient, type ApiClient, type RequestLogEntry } from '../lib/api';
import {
  addDataset,
  clearRegistry,
  importRegistry,
  loadRegistry,
  markSession,
  putChunkMeta,
  rememberTenant,
  saveRegistry,
  tenantData,
  upsertSession,
  type ChunkMeta,
  type DatasetEntry,
  type RegistryV1,
  type SessionEntry,
} from '../lib/registry';

export type ScreenId =
  | 'overview'
  | 'sessions'
  | 'ingest'
  | 'finalize'
  | 'slice'
  | 'datasets'
  | 'failure-lab'
  | 'metrics'
  | 'runbook';

export const TENANT_REGEX = /^[a-z0-9_-]{1,64}$/;

const SERVER_URL_KEY = 'minilatent.serverUrl.v1';
const TENANT_KEY = 'minilatent.tenant.v1';
const DEFAULT_SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';

export interface HealthState {
  status: 'checking' | 'ok' | 'down';
  latencyMs?: number;
  detail?: string;
  lastChecked?: string;
}

interface AppContextValue {
  serverUrl: string;
  setServerUrl: (url: string) => void;
  tenant: string;
  setTenant: (tenant: string) => void;
  tenantValid: boolean;
  health: HealthState;
  checkHealth: () => Promise<void>;
  api: ApiClient;
  registry: RegistryV1;
  currentTenantData: { sessions: SessionEntry[]; datasets: DatasetEntry[] };
  upsertSessionEntry: (session: SessionEntry) => void;
  putChunkEntry: (sessionId: string, chunk: ChunkMeta) => void;
  markSessionEntry: (
    sessionId: string,
    patch: Partial<Pick<SessionEntry, 'serverState' | 'corrupt' | 'expected' | 'incidentTs'>>,
  ) => void;
  addDatasetEntry: (dataset: DatasetEntry) => void;
  importRegistryFromText: (jsonText: string) => void;
  clearCurrentTenantRegistry: () => void;
  clearAllRegistryData: () => void;
  requestLogs: RequestLogEntry[];
  clearRequestLogs: () => void;
  replayRequestLog: (entry: RequestLogEntry) => Promise<void>;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  activeScreen: ScreenId;
  selectedSessionId: string;
  setSelectedSessionId: (id: string) => void;
  selectedDatasetId: string;
  setSelectedDatasetId: (id: string) => void;
  navigateTo: (screen: ScreenId, opts?: { sessionId?: string; datasetId?: string }) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function loadStorageString(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [serverUrl, setServerUrlState] = useState<string>(() =>
    loadStorageString(SERVER_URL_KEY, DEFAULT_SERVER_URL),
  );
  const [tenant, setTenantState] = useState<string>(() => loadStorageString(TENANT_KEY, 'demo'));
  const [health, setHealth] = useState<HealthState>({ status: 'checking' });
  const [registry, setRegistry] = useState<RegistryV1>(() => loadRegistry(window.localStorage));
  const [requestLogs, setRequestLogs] = useState<RequestLogEntry[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeScreen, setActiveScreen] = useState<ScreenId>('overview');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [selectedDatasetId, setSelectedDatasetId] = useState('');

  const tenantValid = TENANT_REGEX.test(tenant);

  const setServerUrl = useCallback((url: string) => {
    setServerUrlState(url);
    try {
      window.localStorage.setItem(SERVER_URL_KEY, url);
    } catch {
      // ignore quota errors
    }
  }, []);

  const setTenant = useCallback((next: string) => {
    setTenantState(next);
    try {
      window.localStorage.setItem(TENANT_KEY, next);
    } catch {
      // ignore
    }
    if (TENANT_REGEX.test(next)) {
      setRegistry((prev) => {
        const updated = rememberTenant(prev, next);
        saveRegistry(window.localStorage, updated);
        return updated;
      });
    }
  }, []);

  const appendLog = useCallback((entry: RequestLogEntry) => {
    setRequestLogs((prev) => [entry, ...prev].slice(0, 500));
  }, []);

  const api = useMemo(
    () =>
      createApiClient({
        serverUrl,
        tenant,
        onLog: appendLog,
      }),
    [serverUrl, tenant, appendLog],
  );

  const apiRef = useRef(api);
  apiRef.current = api;

  const checkHealth = useCallback(async (isPoll = false) => {
    try {
      const res = await apiRef.current.healthz(isPoll);
      if (res.status === 200 && res.body?.status === 'ok') {
        setHealth({
          status: 'ok',
          latencyMs: res.durationMs,
          detail: '200 ok',
          lastChecked: new Date().toLocaleTimeString(),
        });
      } else {
        setHealth({
          status: 'down',
          latencyMs: res.durationMs,
          detail: `HTTP ${res.status}`,
          lastChecked: new Date().toLocaleTimeString(),
        });
      }
    } catch (error) {
      setHealth({
        status: 'down',
        detail: error instanceof Error ? error.message : 'Unreachable',
        lastChecked: new Date().toLocaleTimeString(),
      });
    }
  }, []);

  useEffect(() => {
    void checkHealth(true);
    const id = window.setInterval(() => {
      void checkHealth(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [checkHealth, serverUrl]);

  const updateRegistry = useCallback((updater: (prev: RegistryV1) => RegistryV1) => {
    setRegistry((prev) => {
      const next = updater(prev);
      saveRegistry(window.localStorage, next);
      return next;
    });
  }, []);

  const upsertSessionEntry = useCallback(
    (session: SessionEntry) => updateRegistry((prev) => upsertSession(prev, tenant, session)),
    [tenant, updateRegistry],
  );

  const putChunkEntry = useCallback(
    (sessionId: string, chunk: ChunkMeta) =>
      updateRegistry((prev) => putChunkMeta(prev, tenant, sessionId, chunk)),
    [tenant, updateRegistry],
  );

  const markSessionEntry = useCallback(
    (
      sessionId: string,
      patch: Partial<Pick<SessionEntry, 'serverState' | 'corrupt' | 'expected' | 'incidentTs'>>,
    ) => updateRegistry((prev) => markSession(prev, tenant, sessionId, patch)),
    [tenant, updateRegistry],
  );

  const addDatasetEntry = useCallback(
    (dataset: DatasetEntry) => updateRegistry((prev) => addDataset(prev, tenant, dataset)),
    [tenant, updateRegistry],
  );

  const importRegistryFromText = useCallback(
    (jsonText: string) => {
      const parsed = importRegistry(JSON.parse(jsonText) as unknown);
      updateRegistry(() => parsed);
    },
    [updateRegistry],
  );

  const clearCurrentTenantRegistry = useCallback(() => {
    updateRegistry((prev) => ({
      ...prev,
      tenants: { ...prev.tenants, [tenant]: { sessions: [], datasets: [] } },
    }));
  }, [tenant, updateRegistry]);

  const clearAllRegistryData = useCallback(() => {
    updateRegistry(() => clearRegistry());
  }, [updateRegistry]);

  const clearRequestLogs = useCallback(() => setRequestLogs([]), []);

  const replayRequestLog = useCallback(async (entry: RequestLogEntry) => {
    if (!entry.replayable) return;
    const tenantHeader = entry.replayable.headers['X-Tenant'];
    await apiRef.current.raw(entry.replayable.path, {
      method: entry.replayable.method,
      headers: entry.replayable.headers,
      body: entry.replayable.bodyText,
      skipTenant: tenantHeader === undefined,
      tenantOverride: tenantHeader,
    });
  }, []);

  const navigateTo = useCallback(
    (screen: ScreenId, opts?: { sessionId?: string; datasetId?: string }) => {
      if (opts?.sessionId !== undefined) setSelectedSessionId(opts.sessionId);
      if (opts?.datasetId !== undefined) setSelectedDatasetId(opts.datasetId);
      setActiveScreen(screen);
    },
    [],
  );

  const currentTenantData = useMemo(() => tenantData(registry, tenant), [registry, tenant]);

  const value: AppContextValue = {
    serverUrl,
    setServerUrl,
    tenant,
    setTenant,
    tenantValid,
    health,
    checkHealth: () => checkHealth(false),
    api,
    registry,
    currentTenantData,
    upsertSessionEntry,
    putChunkEntry,
    markSessionEntry,
    addDatasetEntry,
    importRegistryFromText,
    clearCurrentTenantRegistry,
    clearAllRegistryData,
    requestLogs,
    clearRequestLogs,
    replayRequestLog,
    drawerOpen,
    setDrawerOpen,
    activeScreen,
    selectedSessionId,
    setSelectedSessionId,
    selectedDatasetId,
    setSelectedDatasetId,
    navigateTo,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
