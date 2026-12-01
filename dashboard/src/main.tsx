import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi, type Connection, type Project } from './api';
import { HeatmapView, IssuesView } from './components/Insights';
import { PerformanceView } from './components/Performance';
import { FunnelView, OverviewView, ScreensView, SessionsView } from './components/Views';
import './styles.css';

const CONN_KEY = 'pixelfree.dashboard.connection';
const PROJECT_KEY = 'pixelfree.dashboard.project';

function loadConn(): Connection | null {
  try {
    const raw = localStorage.getItem(CONN_KEY);
    return raw ? (JSON.parse(raw) as Connection) : null;
  } catch {
    return null;
  }
}

function Login({ onConnect }: { onConnect: (c: Connection) => void }) {
  const [baseUrl, setBaseUrl] = useState('http://localhost:8080');
  const [token, setToken] = useState('');
  return (
    <form
      className="card login"
      onSubmit={(e) => {
        e.preventDefault();
        onConnect({ baseUrl, token });
      }}
    >
      <div className="brand">pixelfree<small>Privacy-first mobile analytics</small></div>
      <label htmlFor="url">Server URL</label>
      <input id="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      <label htmlFor="token">Admin token</label>
      <input id="token" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="dev-admin-token" />
      <div className="controls">
        <button className="primary" type="submit" disabled={!token}>Connect</button>
      </div>
    </form>
  );
}

type Tab = 'overview' | 'sessions' | 'screens' | 'heatmaps' | 'issues' | 'performance' | 'funnel';
const TABS: [Tab, string][] = [
  ['overview', 'Overview'],
  ['sessions', 'Sessions & replay'],
  ['screens', 'Screens'],
  ['heatmaps', 'Heatmaps'],
  ['issues', 'Issues'],
  ['performance', 'Performance'],
  ['funnel', 'Funnels'],
];

function App() {
  const [conn, setConn] = useState<Connection | null>(loadConn);
  const api = useMemo(() => (conn ? createApi(conn) : null), [conn]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<string>(() => {
    try {
      return localStorage.getItem(PROJECT_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [tab, setTab] = useState<Tab>('overview');
  const [days, setDays] = useState(7);
  const [openSession, setOpenSession] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!api) return;
    api.projects().then(
      (ps) => {
        setProjects(ps);
        setError(undefined);
        if (!ps.some((p) => p.id === project) && ps[0]) setProject(ps[0].id);
      },
      (e: Error) => setError(`Could not load projects: ${e.message}`),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    try {
      if (project) localStorage.setItem(PROJECT_KEY, project);
    } catch {
      /* storage unavailable */
    }
  }, [project]);

  const connect = (c: Connection) => {
    try {
      localStorage.setItem(CONN_KEY, JSON.stringify(c));
    } catch {
      /* storage unavailable */
    }
    setConn(c);
  };
  const disconnect = () => {
    try {
      localStorage.removeItem(CONN_KEY);
    } catch {
      /* storage unavailable */
    }
    setConn(null);
    setProjects([]);
  };

  if (!api) return <Login onConnect={connect} />;
  const current = projects.find((p) => p.id === project);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">pixelfree<small>{current ? current.name : 'No project'}</small></div>
        <nav className="nav">
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>
        <div style={{ marginTop: 'auto' }}>
          {current && <p className="note">Project key<br /><code>{current.public_key}</code></p>}
          <button onClick={disconnect}>Disconnect</button>
        </div>
      </aside>
      <main className="main">
        <div className="toolbar">
          <h1>{TABS.find(([id]) => id === tab)![1]}</h1>
          <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="project">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {tab !== 'sessions' && (
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="date range">
              {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Last {d} day{d > 1 ? 's' : ''}</option>)}
            </select>
          )}
        </div>
        {error && <div className="error">{error}</div>}
        {project && tab === 'overview' && <OverviewView api={api} project={project} days={days} />}
        {project && tab === 'sessions' && <SessionsView api={api} project={project} openId={openSession} onOpen={setOpenSession} />}
        {project && tab === 'performance' && <PerformanceView api={api} project={project} days={days} />}
        {project && tab === 'heatmaps' && <HeatmapView api={api} project={project} days={days} />}
        {project && tab === 'issues' && (
          <IssuesView
            api={api}
            project={project}
            days={days}
            onOpenSession={(id) => {
              setOpenSession(id);
              setTab('sessions');
            }}
          />
        )}
        {project && tab === 'screens' && <ScreensView api={api} project={project} days={days} />}
        {project && tab === 'funnel' && <FunnelView api={api} project={project} days={days} />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
