import { useCallback, useEffect, useState } from 'react';
import { ApiError, fmtTime, type Api, type AuditEntry, type GeoLevel, type Member, type Role } from '../api';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Members, subject deletion, retention and the audit log. Write controls are owner-only. */
export function PrivacyView({ api, project, role }: { api: Api; project: string; role: Role }) {
  const owner = role === 'owner';
  const [refresh, setRefresh] = useState(0);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  return (
    <>
      {owner ? (
        <Members api={api} project={project} owner={owner} refresh={refresh} onChange={bump} />
      ) : (
        <div className="card">
          <h2>Team</h2>
          <p className="muted">You have read-only (viewer) access. Ask a project owner to manage members.</p>
        </div>
      )}
      <Deletion api={api} project={project} owner={owner} onDone={bump} />
      <Retention api={api} project={project} owner={owner} onDone={bump} />
      <LocationLevel api={api} project={project} owner={owner} onDone={bump} />
      <Audit api={api} project={project} refresh={refresh} />
    </>
  );
}

function Members({ api, project, owner, refresh, onChange }: { api: Api; project: string; owner: boolean; refresh: number; onChange: () => void }) {
  const [list, setList] = useState<Member[] | null>(null);
  const [error, setError] = useState<string>();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  useEffect(() => {
    api.members(project).then(setList, (e) => setError(msg(e)));
  }, [api, project, refresh]);
  const add = async () => {
    setError(undefined);
    try {
      await api.addMember(project, email.trim(), role);
      setEmail('');
      onChange();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'No account with that email. Ask an admin to create it first.' : msg(e));
    }
  };
  const remove = async (m: Member) => {
    if (!window.confirm(`Remove ${m.email} from this project?`)) return;
    setError(undefined);
    try {
      await api.removeMember(project, m.user_id);
      onChange();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? 'A project needs at least one owner.' : msg(e));
    }
  };
  return (
    <div className="card">
      <h2>Team</h2>
      {error && <div className="error">{error}</div>}
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <table>
          <thead><tr><th>Email</th><th>Role</th><th /></tr></thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.user_id}>
                <td>{m.email}</td>
                <td><span className="badge">{m.role}</span></td>
                <td className="num">{owner && <button onClick={() => void remove(m)}>Remove</button>}</td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={3} className="muted">No members yet (admin-token access only).</td></tr>}
          </tbody>
        </table>
      )}
      {owner && (
        <div className="controls">
          <input placeholder="teammate@company.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="member email" />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="role">
            <option value="viewer">viewer (read-only)</option>
            <option value="owner">owner</option>
          </select>
          <button className="primary" onClick={() => void add()} disabled={!email.includes('@')}>Add member</button>
        </div>
      )}
    </div>
  );
}

function Deletion({ api, project, owner, onDone }: { api: Api; project: string; owner: boolean; onDone: () => void }) {
  const [anon, setAnon] = useState('');
  const [result, setResult] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const valid = UUID_RE.test(anon.trim());
  const submit = async () => {
    if (!window.confirm('Permanently delete all analytics events for this user id? This cannot be undone.')) return;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const r = await api.requestDeletion(project, anon.trim());
      setResult(`Deletion accepted: ${r.events_matched} event${r.events_matched === 1 ? '' : 's'} will be removed. Logged in the audit trail.`);
      setAnon('');
      onDone();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2>Delete a user's data</h2>
      <p className="note" style={{ marginTop: 0 }}>
        For “delete my data” requests (GDPR, India's DPDP Act): the app can show its anonymous analytics id via{' '}
        <code>getAnonId()</code>. Deletion removes every event recorded under that id.
      </p>
      {owner ? (
        <div className="controls">
          <input style={{ minWidth: 340 }} placeholder="anonymous id (UUID)" value={anon} onChange={(e) => setAnon(e.target.value)} aria-label="anonymous id" />
          <button className="primary" disabled={!valid || busy} onClick={() => void submit()}>{busy ? 'Deleting…' : 'Delete data'}</button>
        </div>
      ) : (
        <p className="muted">Only project owners can delete data.</p>
      )}
      {result && <p className="note" style={{ color: 'var(--good)' }}>{result}</p>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Retention({ api, project, owner, onDone }: { api: Api; project: string; owner: boolean; onDone: () => void }) {
  const [value, setValue] = useState<string>('');
  const [max, setMax] = useState(90);
  const [state, setState] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.settings(project).then(
      (s) => {
        setValue(s.retention_days === null ? '' : String(s.retention_days));
        setMax(s.max_retention_days);
      },
      (e) => setError(msg(e)),
    );
  }, [api, project]);
  const save = async () => {
    setError(undefined);
    setState(undefined);
    try {
      const n = value.trim() === '' ? null : Number(value);
      await api.saveSettings(project, n);
      setState('Saved.');
      onDone();
    } catch (e) {
      setError(msg(e));
    }
  };
  const n = Number(value);
  const ok = value.trim() === '' || (Number.isInteger(n) && n >= 1 && n <= max);
  return (
    <div className="card">
      <h2>Retention</h2>
      <div className="controls">
        <label className="muted">
          Keep events for&nbsp;
          <input type="number" min={1} max={max} placeholder={String(max)} value={value} disabled={!owner} onChange={(e) => setValue(e.target.value)} style={{ width: 90 }} aria-label="retention days" />
          &nbsp;days (1–{max}; empty = {max})
        </label>
        {owner && <button className="primary" disabled={!ok} onClick={() => void save()}>Save</button>}
      </div>
      <p className="note">Older events are deleted automatically by the server every hour.</p>
      {state && <p className="note" style={{ color: 'var(--good)' }}>{state}</p>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const GEO_LEVELS: { value: GeoLevel; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'No location is recorded.' },
  { value: 'country', label: 'Country', hint: 'e.g. India.' },
  { value: 'region', label: 'Country + region (recommended)', hint: 'e.g. India › Telangana.' },
  { value: 'city', label: 'Country + region + city', hint: 'e.g. Hyderabad. Small towns are folded into “Other” in reports.' },
];

function LocationLevel({ api, project, owner, onDone }: { api: Api; project: string; owner: boolean; onDone: () => void }) {
  const [level, setLevel] = useState<GeoLevel | null>(null);
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.settings(project).then(
      (s) => setLevel(s.geo_level ?? 'region'),
      (e) => setError(msg(e)),
    );
  }, [api, project]);
  const save = async (next: GeoLevel) => {
    setError(undefined);
    setSaved(undefined);
    try {
      await api.saveGeoLevel(project, next);
      setLevel(next);
      setSaved('Saved — applies to newly received events.');
      onDone();
    } catch (e) {
      setError(msg(e));
    }
  };
  const current = GEO_LEVELS.find((g) => g.value === level);
  return (
    <div className="card">
      <h2>Location detail</h2>
      <div className="controls">
        <select value={level ?? 'region'} disabled={!owner || level === null} onChange={(e) => void save(e.target.value as GeoLevel)} aria-label="location detail">
          {GEO_LEVELS.map((g) => (
            <option key={g.value} value={g.value}>{g.label}</option>
          ))}
        </select>
        {current && <span className="muted">{current.hint}</span>}
      </div>
      <p className="note">
        Looked up on the server from the request IP, which is discarded immediately and never stored. No device location
        permission is used. Disclose as “Coarse Location” in your app-store privacy labels.
      </p>
      {saved && <p className="note" style={{ color: 'var(--good)' }}>{saved}</p>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Audit({ api, project, refresh }: { api: Api; project: string; refresh: number }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    api.audit(project).then(setRows, (e) => setError(msg(e)));
  }, [api, project, refresh]);
  return (
    <div className="card">
      <h2>Audit log</h2>
      {error && <div className="error">{error}</div>}
      {rows === null && !error && <p className="muted">Loading…</p>}
      {rows && rows.length === 0 && <p className="muted">No privacy or team actions recorded yet.</p>}
      {rows && rows.length > 0 && (
        <table>
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{fmtTime(Date.parse(r.at))}</td>
                <td>{r.actor}</td>
                <td><span className="badge">{r.action}</span></td>
                <td className="muted" style={{ fontSize: 12 }}>{r.details ? JSON.stringify(r.details) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
