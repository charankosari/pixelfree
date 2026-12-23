import { Fragment, StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, createApi, login, type Connection, type Project } from './api';
import { HeatmapView, IssuesView } from './components/Insights';
import { PerformanceView } from './components/Performance';
import { PrivacyView } from './components/Privacy';
import { LocationsView } from './components/Locations';
import { countryName, flag } from './geo';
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

/** The connection the server refused, so the sign-in form can say why and keep the server URL. */
type Rejected = Pick<Connection, 'baseUrl' | 'email'>;

function Login({ onConnect, rejected }: { onConnect: (c: Connection) => void; rejected?: Rejected }) {
  const [baseUrl, setBaseUrl] = useState(rejected?.baseUrl ?? 'http://localhost:8080');
  const [mode, setMode] = useState<'account' | 'token'>(rejected && !rejected.email ? 'token' : 'account');
  const [email, setEmail] = useState(rejected?.email ?? '');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | undefined>(
    rejected && (rejected.email ? 'Your session has expired. Sign in again.' : 'The server rejected this admin token.'),
  );
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setError(undefined);
    if (mode === 'token') {
      onConnect({ baseUrl, token });
      return;
    }
    setBusy(true);
    try {
      onConnect(await login(baseUrl, email.trim(), password));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Cannot reach ${baseUrl}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card login"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="brand">pixelfree<small>Privacy-first mobile analytics</small></div>
      <label htmlFor="url">Server URL</label>
      <input id="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      {mode === 'account' ? (
        <>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </>
      ) : (
        <>
          <label htmlFor="token">Admin token</label>
          <input id="token" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ADMIN_TOKEN from the server config" />
        </>
      )}
      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      <div className="controls">
        <button className="primary" type="submit" disabled={busy || (mode === 'account' ? !email || !password : !token)}>
          {busy ? 'Signing in…' : mode === 'account' ? 'Sign in' : 'Connect'}
        </button>
        <button type="button" className="linkish" onClick={() => {
          setError(undefined);
          setMode(mode === 'account' ? 'token' : 'account');
        }}>
          {mode === 'account' ? 'Use admin token instead' : 'Sign in with an account'}
        </button>
      </div>
    </form>
  );
}

type Tab = 'overview' | 'sessions' | 'screens' | 'heatmaps' | 'issues' | 'performance' | 'funnel' | 'locations' | 'privacy';
const TABS: [Tab, string][] = [
  ['overview', 'Overview'],
  ['sessions', 'Sessions & replay'],
  ['screens', 'Screens'],
  ['heatmaps', 'Heatmaps'],
  ['issues', 'Issues'],
  ['performance', 'Performance'],
  ['funnel', 'Funnels'],
  ['locations', 'Locations'],
  ['privacy', 'Team & privacy'],
];

function App() {
  const [conn, setConn] = useState<Connection | null>(loadConn);
  const [rejected, setRejected] = useState<Rejected>();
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
  /** Country filter (ISO code) applied to overview, sessions and funnels. */
  const [country, setCountry] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  useEffect(() => {
    setCountry('');
    if (!api || !project) return;
    api.geo(project, 90, 'country').then(
      (g) => setCountries(g.rows.map((r) => r.country).filter((c) => c !== 'other')),
      () => setCountries([]),
    );
  }, [api, project]);
  const filtered = tab === 'overview' || tab === 'sessions' || tab === 'funnel';
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!api) return;
    api.projects().then(
      (ps) => {
        setProjects(ps);
        setError(undefined);
        if (!ps.some((p) => p.id === project) && ps[0]) setProject(ps[0].id);
      },
      (e: Error) => {
        // An expired or revoked session: back to the sign-in screen.
        if (e instanceof ApiError && e.status === 401) {
          setRejected(conn ?? undefined);
          disconnect();
        }
        else setError(`Could not load projects: ${e.message}`);
      },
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
    setRejected(undefined);
    setConn(c);
  };
  const disconnect = () => {
    if (api && conn?.email) void api.logout();
    try {
      localStorage.removeItem(CONN_KEY);
    } catch {
      /* storage unavailable */
    }
    setConn(null);
    setProjects([]);
    setOpenSession(null);
  };

  if (!api) return <Login onConnect={connect} rejected={rejected} />;
  const current = projects.find((p) => p.id === project);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">pixelfree<small>{current ? current.name : 'No project'}</small></div>
        <nav className="nav">
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => {
              // Clicking Sessions while a replay is open goes back to the list.
              if (id === 'sessions' && tab === 'sessions') setOpenSession(null);
              setTab(id);
            }}>{label}</button>
          ))}
        </nav>
        <div style={{ marginTop: 'auto' }}>
          {current && <p className="note">Project key<br /><code>{current.public_key}</code></p>}
          <p className="note">{conn?.email ?? 'admin token'}{current?.role ? ` · ${current.role}` : ''}</p>
          <button onClick={disconnect}>{conn?.email ? 'Sign out' : 'Disconnect'}</button>
        </div>
      </aside>
      <main className="main">
        <div className="toolbar">
          <h1>{TABS.find(([id]) => id === tab)![1]}</h1>
          <select value={project} onChange={(e) => {
            setProject(e.target.value);
            setCountry('');
            setOpenSession(null);
          }} aria-label="project">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {filtered && (countries.length > 0 || country) && (
            <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="country filter">
              <option value="">All countries</option>
              {[...new Set([...countries, ...(country ? [country] : [])])].map((c) => (
                <option key={c} value={c}>{flag(c)} {countryName(c)}</option>
              ))}
            </select>
          )}
          {tab !== 'sessions' && tab !== 'privacy' && (
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="date range">
              {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Last {d} day{d > 1 ? 's' : ''}</option>)}
            </select>
          )}
        </div>
        {error && <div className="error">{error}</div>}
        {/* Keyed by project so no view keeps showing the previous project's data. */}
        <Fragment key={project}>
        {project && tab === 'overview' && <OverviewView api={api} project={project} days={days} country={country || undefined} />}
        {project && tab === 'sessions' && (
          <SessionsView api={api} project={project} openId={openSession} onOpen={setOpenSession} country={country || undefined} />
        )}
        {project && tab === 'locations' && (
          <LocationsView
            api={api}
            project={project}
            days={days}
            onFilterCountry={(c) => {
              setCountry(c);
              setTab('overview');
            }}
          />
        )}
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
        {project && tab === 'funnel' && <FunnelView api={api} project={project} days={days} country={country || undefined} />}
        {project && tab === 'privacy' && <PrivacyView api={api} project={project} role={current?.role ?? 'owner'} />}
        </Fragment>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
