import { useEffect, useState } from 'react';
import { fmtNum, lastDays, type Api, type GeoReport } from '../api';
import { countryName, flag } from '../geo';

type Level = 'country' | 'region' | 'city';

/**
 * Users by country → region → city. Locations are resolved on the server from the
 * request IP, which is discarded immediately; groups smaller than the privacy threshold
 * are folded into "Other".
 */
export function LocationsView({ api, project, days, onFilterCountry }: { api: Api; project: string; days: number; onFilterCountry: (c: string) => void }) {
  const [country, setCountry] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>('country');
  const [data, setData] = useState<GeoReport | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    setError(undefined);
    api.geo(project, days, country ? level : 'country', country ?? undefined).then(
      (d) => alive && setData(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [api, project, days, country, level]);

  const drill = (c: string) => {
    if (c === 'other') return;
    setCountry(c);
    setLevel('region');
  };
  const rows = data?.rows ?? [];
  const max = Math.max(1, ...rows.map((r) => r.users));
  const label = (r: GeoReport['rows'][number]) => {
    if (!country) return `${flag(r.country)} ${countryName(r.country)}`;
    if (level === 'city') return r.city === 'other' ? 'Other (small groups)' : `${r.city || 'Unknown city'}${r.region ? `, ${r.region}` : ''}`;
    return r.region === 'other' ? 'Other (small groups)' : r.region || 'Unknown region';
  };

  return (
    <>
      <div className="toolbar">
        {country ? (
          <>
            <button onClick={() => setCountry(null)}>← All countries</button>
            <h2 style={{ margin: 0 }}>{flag(country)} {countryName(country)}</h2>
            <select value={level} onChange={(e) => setLevel(e.target.value as Level)} aria-label="detail level">
              <option value="region">By region</option>
              <option value="city">By city</option>
            </select>
            <button onClick={() => onFilterCountry(country)}>Filter dashboard to {country}</button>
          </>
        ) : (
          data && (
            <span className="muted">
              {fmtNum(rows.reduce((n, r) => n + r.users, 0))} of {fmtNum(data.total_users)} users have a known location
              {' '}(older events and diagnostics-only data have none)
            </span>
          )
        )}
      </div>
      {error && <div className="error">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="card">
          <h2>{country ? (level === 'city' ? 'Cities' : 'Regions') : 'Countries'} · {lastDays(days)}</h2>
          {rows.length === 0 ? (
            <p className="muted">
              No location data yet. Locations are added on the server for new events (Team &amp; privacy → Location detail).
            </p>
          ) : (
            <table>
              <thead>
                <tr><th>{country ? (level === 'city' ? 'City' : 'Region') : 'Country'}</th><th className="num">Users</th><th style={{ width: '35%' }} /><th className="num">Sessions</th></tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const isOther = (country ? (level === 'city' ? r.city : r.region) : r.country) === 'other';
                  return (
                    <tr key={i} className={!country && !isOther ? 'clickable' : ''} onClick={() => !country && drill(r.country)}>
                      <td className={isOther ? 'muted' : ''}>{!country && !isOther ? <button className="linkish">{label(r)}</button> : label(r)}</td>
                      <td className="num">{fmtNum(r.users)}</td>
                      <td><div style={{ height: 8, width: `${(r.users / max) * 100}%`, background: isOther ? 'var(--text-3)' : 'var(--mark)', borderRadius: '0 4px 4px 0' }} /></td>
                      <td className="num">{fmtNum(r.sessions)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="note">
            Approximate location from the IP address, looked up on the server and then discarded — IPs are never stored.
            Groups with fewer than {data.min_users} users are shown as “Other”. IP Geolocation by{' '}
            <a href="https://db-ip.com" target="_blank" rel="noreferrer">DB-IP</a>.
          </p>
        </div>
      )}
    </>
  );
}
