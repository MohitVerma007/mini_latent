import { Header } from './components/Header';
import { RequestLogDrawer } from './components/RequestLogDrawer';
import { AppProvider, useApp, type ScreenId } from './context/AppContext';
import { DatasetsScreen } from './screens/DatasetsScreen';
import { FailureLabScreen } from './screens/FailureLabScreen';
import { FinalizeScreen } from './screens/FinalizeScreen';
import { IngestScreen } from './screens/IngestScreen';
import { MetricsScreen } from './screens/MetricsScreen';
import { OverviewScreen } from './screens/OverviewScreen';
import { RunbookScreen } from './screens/RunbookScreen';
import { SessionsScreen } from './screens/SessionsScreen';
import { SliceScreen } from './screens/SliceScreen';

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'ingest', label: 'Ingest' },
  { id: 'finalize', label: 'Finalize' },
  { id: 'slice', label: 'Slice Explorer' },
  { id: 'datasets', label: 'Datasets' },
  { id: 'failure-lab', label: 'Failure Lab' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'runbook', label: 'Runbook' },
];

function ConsoleBody() {
  const { activeScreen, navigateTo } = useApp();

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <Header />

      <div className="mx-auto max-w-[1440px] px-4 py-4">
        <nav
          aria-label="Console screens"
          className="mb-4 flex flex-wrap gap-1.5 border-b border-zinc-200 pb-3 dark:border-zinc-800"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeScreen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-white text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <main>
          {activeScreen === 'overview' && <OverviewScreen />}
          {activeScreen === 'sessions' && <SessionsScreen />}
          {activeScreen === 'ingest' && <IngestScreen />}
          {activeScreen === 'finalize' && <FinalizeScreen />}
          {activeScreen === 'slice' && <SliceScreen />}
          {activeScreen === 'datasets' && <DatasetsScreen />}
          {activeScreen === 'failure-lab' && <FailureLabScreen />}
          {activeScreen === 'metrics' && <MetricsScreen />}
          {activeScreen === 'runbook' && <RunbookScreen />}
        </main>
      </div>

      <RequestLogDrawer />
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <ConsoleBody />
    </AppProvider>
  );
}

export default App;
