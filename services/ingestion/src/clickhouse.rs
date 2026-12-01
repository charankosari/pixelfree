//! ClickHouse over its HTTP interface.
//!
//! * Inserts: `INSERT INTO events FORMAT JSONEachRow`, one request per batch.
//! * Queries: SQL in the POST body, user-supplied values passed exclusively as
//!   typed query parameters (`{name:Type}` placeholders + `param_name=` URL
//!   parameters), so no user input is ever concatenated into SQL.
//! * All reads use `FINAL` so results are exact even before
//!   ReplacingMergeTree has merged away retried duplicates.

use std::time::Duration;

use async_trait::async_trait;
use chrono::NaiveDate;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use uuid::Uuid;

use crate::geo::{GeoCount, GeoLevel};
use crate::model::EventRow;
use crate::store::{
    AnalyticsStore, DayStats, DeadTap, ErrorStats, EventEraser, EventSink, FrameStats, FunnelStep,
    GeoData, HeatmapCell, HeatmapData, PerformanceReport, RageTap, RequestStats, ScreenStats,
    SessionEvent, SessionSummary, StartupStats, StoreError, StoreResult, TargetTaps, Totals,
    UxIssues,
};

// Heatmap / UX-issue queries live in `src/sql/` so that
// `tests/issues_sql_check.sh` can run the exact same SQL against a live ClickHouse.
const HEATMAP_SUMMARY_SQL: &str = include_str!("sql/heatmap_summary.sql");
const HEATMAP_CELLS_SQL: &str = include_str!("sql/heatmap_cells.sql");
const HEATMAP_TARGETS_SQL: &str = include_str!("sql/heatmap_targets.sql");
const HEATMAP_KEYFRAME_SQL: &str = include_str!("sql/heatmap_keyframe.sql");
const RAGE_TAPS_SQL: &str = include_str!("sql/rage_taps.sql");
const DEAD_TAPS_SQL: &str = include_str!("sql/dead_taps.sql");
const PERF_REQUESTS_SQL: &str = include_str!("sql/perf_requests.sql");
const PERF_STARTUP_SQL: &str = include_str!("sql/perf_startup.sql");
const PERF_FRAMES_SQL: &str = include_str!("sql/perf_frames.sql");
const PERF_ERRORS_SQL: &str = include_str!("sql/perf_errors.sql");

#[derive(Clone)]
pub struct ClickHouse {
    http: reqwest::Client,
    url: String,
    user: String,
    password: String,
    database: String,
}

type Params = Vec<(String, String)>;

impl ClickHouse {
    pub fn new(url: &str, user: &str, password: &str, database: &str) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self {
            http,
            url: url.trim_end_matches('/').to_string(),
            user: user.to_string(),
            password: password.to_string(),
            database: database.to_string(),
        })
    }

    fn request(&self, mut params: Params, body: String) -> reqwest::RequestBuilder {
        params.push(("database".into(), self.database.clone()));
        self.http
            .post(format!("{}/", self.url))
            .header("X-ClickHouse-User", &self.user)
            .header("X-ClickHouse-Key", &self.password)
            .query(&params)
            .body(body)
    }

    async fn send(&self, params: Params, body: String) -> StoreResult<String> {
        let resp = self
            .request(params, body)
            .send()
            .await
            .map_err(StoreError::new)?;
        let status = resp.status();
        let text = resp.text().await.map_err(StoreError::new)?;
        if !status.is_success() {
            // ClickHouse error text may echo SQL but never row data we sent
            // for SELECTs; for INSERTs we truncate to avoid logging payloads.
            let snippet: String = text.chars().take(300).collect();
            return Err(StoreError(format!("clickhouse HTTP {status}: {snippet}")));
        }
        Ok(text)
    }

    /// Run a `SELECT … FORMAT JSON` with typed parameters.
    async fn select<T: DeserializeOwned>(&self, sql: &str, params: Params) -> StoreResult<Vec<T>> {
        #[derive(Deserialize)]
        struct JsonOut<T> {
            data: Vec<T>,
        }
        let mut p: Params = params
            .into_iter()
            .map(|(k, v)| (format!("param_{k}"), v))
            .collect();
        p.push(("output_format_json_quote_64bit_integers".into(), "0".into()));
        p.push(("output_format_json_quote_denormals".into(), "0".into()));
        p.push(("readonly".into(), "2".into()));
        let text = self.send(p, format!("{sql}\nFORMAT JSON")).await?;
        let out: JsonOut<T> = serde_json::from_str(&text)
            .map_err(|e| StoreError(format!("bad clickhouse response: {e}")))?;
        Ok(out.data)
    }

    pub async fn ping(&self) -> StoreResult<()> {
        self.send(vec![], "SELECT 1".into()).await.map(|_| ())
    }
}

#[async_trait]
impl EventSink for ClickHouse {
    async fn insert_events(&self, rows: &[EventRow]) -> StoreResult<()> {
        let mut body = String::with_capacity(rows.len() * 512);
        for r in rows {
            body.push_str(&serde_json::to_string(r).map_err(StoreError::new)?);
            body.push('\n');
        }
        let params = vec![
            (
                "query".into(),
                "INSERT INTO events FORMAT JSONEachRow".into(),
            ),
            ("input_format_skip_unknown_fields".into(), "0".into()),
        ];
        self.send(params, body).await.map(|_| ()).map_err(|e| {
            // ClickHouse parse errors can quote row data: keep only the HTTP
            // status and the numeric error code, never payload content.
            let head = e.0.split(": ").next().unwrap_or_default().to_string();
            let code =
                e.0.split("Code: ")
                    .nth(1)
                    .and_then(|s| s.split('.').next())
                    .unwrap_or("?");
            StoreError(format!("insert failed ({head}, code {code})"))
        })
    }
}

fn pid(project: Uuid) -> (String, String) {
    ("project_id".into(), project.to_string())
}

fn date(from: NaiveDate) -> (String, String) {
    ("from_date".into(), from.format("%Y-%m-%d").to_string())
}

/// Optional `geo_country` filter, always bound (`''` = no filter); see
/// [`COUNTRY_FILTER`].
fn ctry(country: Option<&str>) -> (String, String) {
    ("country".into(), country.unwrap_or_default().to_string())
}

const COUNTRY_FILTER: &str = "({country:String} = '' OR geo_country = {country:String})";

#[derive(Deserialize)]
struct RawSessionEvent {
    id: String,
    seq: u64,
    #[serde(rename = "type")]
    event_type: String,
    purpose: String,
    cts: i64,
    sts: i64,
    screen_id: String,
    prev_screen_id: String,
    layout_id: String,
    sensitive: Option<bool>,
    target_id: String,
    x: Option<f64>,
    y: Option<f64>,
    max_offset_y: Option<f64>,
    duration_ms: Option<u64>,
    foreground_ms: Option<u64>,
    name: String,
    props: String,
    error_type: String,
    handled: Option<bool>,
    layout: String,
    method: String,
    host: String,
    route: String,
    status_class: Option<u8>,
    start_kind: String,
    frames: Option<u32>,
    slow_frames: Option<u32>,
    frozen_frames: Option<u32>,
}

fn layout_part(layout: &str, key: &str) -> Option<serde_json::Value> {
    if layout.is_empty() {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(layout)
        .ok()?
        .get(key)
        .cloned()
}

fn opt(s: String) -> Option<String> {
    if s.is_empty() { None } else { Some(s) }
}

#[async_trait]
impl AnalyticsStore for ClickHouse {
    async fn overview(
        &self,
        project: Uuid,
        from: NaiveDate,
        country: Option<&str>,
    ) -> StoreResult<(Vec<DayStats>, Totals)> {
        let days = self
            .select::<DayStats>(
                "SELECT toString(toDate(server_ts)) AS day,
                        uniqExact(session_id) AS sessions,
                        uniqExact(anon_id) AS users,
                        count() AS n_events
                 FROM events FINAL
                 WHERE project_id = {project_id:UUID} AND toDate(server_ts) >= {from_date:Date}
                   AND ({country:String} = '' OR geo_country = {country:String})
                 GROUP BY day ORDER BY day",
                vec![pid(project), date(from), ctry(country)],
            )
            .await?;
        let totals = self
            .select::<Totals>(
                "SELECT uniqExact(session_id) AS sessions,
                        uniqExact(anon_id) AS users,
                        count() AS n_events
                 FROM events FINAL
                 WHERE project_id = {project_id:UUID} AND toDate(server_ts) >= {from_date:Date}
                   AND ({country:String} = '' OR geo_country = {country:String})",
                vec![pid(project), date(from), ctry(country)],
            )
            .await?
            .into_iter()
            .next()
            .unwrap_or_default();
        Ok((days, totals))
    }

    async fn sessions(
        &self,
        project: Uuid,
        limit: u32,
        before_ms: i64,
        country: Option<&str>,
    ) -> StoreResult<Vec<SessionSummary>> {
        #[derive(Deserialize)]
        struct Raw {
            sid: String,
            anon: String,
            start_ts: i64,
            duration_ms: i64,
            event_count: u64,
            screen_count: u64,
            plat: String,
            toolkit: String,
            appv: String,
            ctry: String,
            reg: String,
        }
        let rows = self
            .select::<Raw>(
                "SELECT toString(session_id) AS sid,
                        toString(argMin(anon_id, seq)) AS anon,
                        toUnixTimestamp64Milli(min(server_ts)) AS start_ts,
                        toUnixTimestamp64Milli(max(client_ts)) - toUnixTimestamp64Milli(min(client_ts)) AS duration_ms,
                        count() AS event_count,
                        countIf(type = 'screen_view') AS screen_count,
                        argMin(platform, seq) AS plat,
                        argMin(ui_toolkit, seq) AS toolkit,
                        argMin(app_version, seq) AS appv,
                        toString(argMinIf(geo_country, seq, geo_country != '')) AS ctry,
                        toString(argMinIf(geo_region, seq, geo_region != '')) AS reg
                 FROM events FINAL
                 WHERE project_id = {project_id:UUID}
                 GROUP BY session_id
                 HAVING start_ts < {before:Int64}
                    AND ({country:String} = '' OR ctry = {country:String})
                 ORDER BY start_ts DESC, sid DESC
                 LIMIT {limit:UInt32}",
                vec![
                    pid(project),
                    ("before".into(), before_ms.to_string()),
                    ("limit".into(), limit.to_string()),
                    ctry(country),
                ],
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| SessionSummary {
                session_id: r.sid,
                anon_id: r.anon,
                start_ts: r.start_ts,
                end_ts: r.start_ts + r.duration_ms,
                duration_ms: r.duration_ms,
                event_count: r.event_count,
                screen_count: r.screen_count,
                platform: r.plat,
                ui_toolkit: r.toolkit,
                app_version: r.appv,
                country: opt(r.ctry),
                region: opt(r.reg),
            })
            .collect())
    }

    async fn session_events(&self, project: Uuid, session: Uuid) -> StoreResult<Vec<SessionEvent>> {
        let rows = self
            .select::<RawSessionEvent>(
                "SELECT toString(event_id) AS id, seq, type, purpose,
                        toUnixTimestamp64Milli(client_ts) AS cts,
                        toUnixTimestamp64Milli(server_ts) AS sts,
                        screen_id, prev_screen_id, layout_id, sensitive, target_id, x, y,
                        max_offset_y, duration_ms, foreground_ms, name, props, error_type, handled, layout,
                        method, host, route, status_class, start_kind, frames, slow_frames, frozen_frames
                 FROM events FINAL
                 WHERE project_id = {project_id:UUID} AND session_id = {session_id:UUID}
                 ORDER BY seq, cts, id
                 LIMIT 10000",
                vec![pid(project), ("session_id".into(), session.to_string())],
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| SessionEvent {
                id: r.id,
                seq: r.seq,
                event_type: r.event_type,
                purpose: r.purpose,
                client_ts: r.cts,
                server_ts: r.sts,
                screen_id: opt(r.screen_id),
                prev_screen_id: opt(r.prev_screen_id),
                layout_id: opt(r.layout_id),
                sensitive: r.sensitive,
                target_id: opt(r.target_id),
                x: r.x,
                y: r.y,
                max_offset_y: r.max_offset_y,
                duration_ms: r.duration_ms,
                foreground_ms: r.foreground_ms,
                name: opt(r.name),
                props: if r.props.is_empty() {
                    None
                } else {
                    serde_json::from_str(&r.props).ok()
                },
                error_type: opt(r.error_type),
                handled: r.handled,
                viewport: layout_part(&r.layout, "viewport"),
                nodes: layout_part(&r.layout, "nodes"),
                method: opt(r.method),
                host: opt(r.host),
                route: opt(r.route),
                status_class: r.status_class,
                start_kind: opt(r.start_kind),
                frames: r.frames,
                slow_frames: r.slow_frames,
                frozen_frames: r.frozen_frames,
            })
            .collect())
    }

    async fn screens(&self, project: Uuid, from: NaiveDate) -> StoreResult<Vec<ScreenStats>> {
        #[derive(Deserialize)]
        struct Raw {
            scr: String,
            views: u64,
            uniq_sessions: u64,
            avg_ms: Option<f64>,
        }
        let rows = self
            .select::<Raw>(
                "SELECT screen_id AS scr,
                        count() AS views,
                        uniqExact(session_id) AS uniq_sessions,
                        avgIf(next_ts - cts, isNotNull(next_ts) AND next_ts >= cts) AS avg_ms
                 FROM
                 (
                     SELECT screen_id, session_id, type,
                            toInt64(toUnixTimestamp64Milli(client_ts)) AS cts,
                            leadInFrame(toNullable(toInt64(toUnixTimestamp64Milli(client_ts))), 1)
                                OVER (PARTITION BY session_id ORDER BY seq ASC
                                      ROWS BETWEEN CURRENT ROW AND 1 FOLLOWING) AS next_ts
                     FROM events FINAL
                     WHERE project_id = {project_id:UUID}
                       AND toDate(server_ts) >= {from_date:Date}
                       AND type IN ('screen_view', 'app_background')
                 )
                 WHERE type = 'screen_view'
                 GROUP BY scr
                 ORDER BY views DESC, scr
                 LIMIT 1000",
                vec![pid(project), date(from)],
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| ScreenStats {
                screen_id: r.scr,
                views: r.views,
                unique_sessions: r.uniq_sessions,
                avg_time_on_screen_ms: r.avg_ms.filter(|v| v.is_finite()),
            })
            .collect())
    }

    async fn funnel(
        &self,
        project: Uuid,
        steps: &[FunnelStep],
        window_ms: u64,
        from: NaiveDate,
        country: Option<&str>,
    ) -> StoreResult<Vec<(u32, u64)>> {
        #[derive(Deserialize)]
        struct Raw {
            level: u32,
            n: u64,
        }
        let (conds, mut params) = funnel_conditions(steps);
        params.push(pid(project));
        params.push(date(from));
        params.push(ctry(country));
        // The funnel timestamp is `ts_ms * 1000 + seq % 1000` so that events
        // sharing a millisecond keep their in-session order; the window is
        // scaled accordingly. `window_ms` is a validated u64 (not user text)
        // and must be a literal because aggregate parameters cannot be bound.
        let sql = format!(
            "SELECT level, count() AS n
             FROM
             (
                 SELECT session_id,
                        windowFunnel({window})(
                            toUInt64(toUnixTimestamp64Milli(client_ts)) * 1000 + (seq % 1000),
                            {conds}) AS level
                 FROM events FINAL
                 WHERE project_id = {{project_id:UUID}} AND toDate(server_ts) >= {{from_date:Date}}
                   AND ({{country:String}} = '' OR geo_country = {{country:String}})
                 GROUP BY session_id
             )
             GROUP BY level ORDER BY level",
            window = window_ms.saturating_mul(1000),
        );
        let rows = self.select::<Raw>(&sql, params).await?;
        Ok(rows.into_iter().map(|r| (r.level, r.n)).collect())
    }

    async fn heatmap(
        &self,
        project: Uuid,
        screen_id: &str,
        from: NaiveDate,
        min_sessions: u64,
    ) -> StoreResult<HeatmapData> {
        #[derive(Deserialize, Default)]
        struct Summary {
            total_taps: u64,
            sessions: u64,
        }
        #[derive(Deserialize)]
        struct Target {
            tgt: String,
            taps: u64,
            sessions: u64,
        }
        #[derive(Deserialize)]
        struct Keyframe {
            layout: String,
        }
        let params = || {
            vec![
                pid(project),
                date(from),
                ("screen_id".into(), screen_id.to_string()),
            ]
        };
        let summary = self
            .select::<Summary>(HEATMAP_SUMMARY_SQL, params())
            .await?
            .into_iter()
            .next()
            .unwrap_or_default();
        let keyframe = self
            .select::<Keyframe>(HEATMAP_KEYFRAME_SQL, params())
            .await?
            .into_iter()
            .next()
            .and_then(|k| serde_json::from_str::<serde_json::Value>(&k.layout).ok());
        let mut out = HeatmapData {
            total_taps: summary.total_taps,
            sessions: summary.sessions,
            keyframe,
            ..Default::default()
        };
        // Below the privacy threshold the per-cell / per-target data is never read.
        if summary.sessions >= min_sessions {
            out.cells = self
                .select::<HeatmapCell>(HEATMAP_CELLS_SQL, params())
                .await?;
            out.targets = self
                .select::<Target>(HEATMAP_TARGETS_SQL, params())
                .await?
                .into_iter()
                .map(|t| TargetTaps {
                    target_id: t.tgt,
                    taps: t.taps,
                    sessions: t.sessions,
                })
                .collect();
        }
        Ok(out)
    }

    async fn performance(&self, project: Uuid, from: NaiveDate) -> StoreResult<PerformanceReport> {
        #[derive(Deserialize)]
        struct Req {
            method: String,
            host: String,
            route: String,
            n: u64,
            error_rate: f64,
            p50: f64,
            p95: f64,
        }
        #[derive(Deserialize)]
        struct Startup {
            n: u64,
            p50: Option<f64>,
            p95: Option<f64>,
        }
        #[derive(Deserialize)]
        struct Frames {
            scr: String,
            visits: u64,
            total_frames: u64,
            slow_ratio: f64,
            frozen: u64,
        }
        #[derive(Deserialize)]
        struct Errs {
            et: String,
            n: u64,
            sessions: u64,
            handled_ratio: f64,
        }
        let params = || vec![pid(project), date(from)];
        let requests = self.select::<Req>(PERF_REQUESTS_SQL, params()).await?;
        let startup = self.select::<Startup>(PERF_STARTUP_SQL, params()).await?;
        let frames = self.select::<Frames>(PERF_FRAMES_SQL, params()).await?;
        let errors = self.select::<Errs>(PERF_ERRORS_SQL, params()).await?;
        let r3 = |v: f64| (v * 1000.0).round() / 1000.0;
        Ok(PerformanceReport {
            requests: requests
                .into_iter()
                .map(|r| RequestStats {
                    method: r.method,
                    host: r.host,
                    route: r.route,
                    count: r.n,
                    error_rate: r3(r.error_rate),
                    p50_ms: r.p50,
                    p95_ms: r.p95,
                })
                .collect(),
            startup: startup
                .into_iter()
                .next()
                .map(|s| StartupStats {
                    count: s.n,
                    p50_ms: s.p50,
                    p95_ms: s.p95,
                })
                .unwrap_or_default(),
            frames: frames
                .into_iter()
                .map(|f| FrameStats {
                    screen_id: f.scr,
                    visits: f.visits,
                    frames: f.total_frames,
                    slow_ratio: r3(f.slow_ratio),
                    frozen_frames: f.frozen,
                })
                .collect(),
            errors: errors
                .into_iter()
                .map(|e| ErrorStats {
                    error_type: e.et,
                    count: e.n,
                    sessions: e.sessions,
                    handled_ratio: r3(e.handled_ratio),
                })
                .collect(),
        })
    }

    async fn geo(
        &self,
        project: Uuid,
        from: NaiveDate,
        level: GeoLevel,
        country: Option<&str>,
    ) -> StoreResult<GeoData> {
        #[derive(Deserialize, Default)]
        struct Tot {
            users: u64,
            sessions: u64,
        }
        let totals = self
            .select::<Tot>(
                &format!(
                    "SELECT uniqExact(anon_id) AS users, uniqExact(session_id) AS sessions
                     FROM events FINAL
                     WHERE project_id = {{project_id:UUID}} AND toDate(server_ts) >= {{from_date:Date}}
                       AND {COUNTRY_FILTER}"
                ),
                vec![pid(project), date(from), ctry(country)],
            )
            .await?
            .into_iter()
            .next()
            .unwrap_or_default();
        let rows = self.geo_counts(project, from, level, country).await?;
        let countries = if level >= GeoLevel::Region {
            self.geo_counts(project, from, GeoLevel::Country, country)
                .await?
                .into_iter()
                .map(|c| (c.country, c.users))
                .collect()
        } else {
            vec![]
        };
        let regions = if level == GeoLevel::City {
            self.geo_counts(project, from, GeoLevel::Region, country)
                .await?
                .into_iter()
                .map(|c| (c.country, c.region, c.users))
                .collect()
        } else {
            vec![]
        };
        Ok(GeoData {
            rows,
            countries,
            regions,
            total_users: totals.users,
            total_sessions: totals.sessions,
        })
    }

    async fn issues(&self, project: Uuid, from: NaiveDate) -> StoreResult<UxIssues> {
        #[derive(Deserialize)]
        struct Rage {
            scr: String,
            tgt: String,
            sessions: u64,
            examples: Vec<String>,
        }
        #[derive(Deserialize)]
        struct Dead {
            scr: String,
            tgt: String,
            taps: u64,
            dead: u64,
            sessions: u64,
            examples: Vec<String>,
        }
        let rage = self
            .select::<Rage>(RAGE_TAPS_SQL, vec![pid(project), date(from)])
            .await?;
        let dead = self
            .select::<Dead>(DEAD_TAPS_SQL, vec![pid(project), date(from)])
            .await?;
        Ok(UxIssues {
            rage_taps: rage
                .into_iter()
                .map(|r| RageTap {
                    screen_id: opt(r.scr),
                    target_id: r.tgt,
                    occurrences: r.sessions,
                    sessions: r.sessions,
                    example_sessions: r.examples,
                })
                .collect(),
            dead_taps: dead
                .into_iter()
                .map(|d| DeadTap {
                    screen_id: opt(d.scr),
                    target_id: d.tgt,
                    taps: d.taps,
                    dead: d.dead,
                    dead_ratio: ratio(d.dead, d.taps),
                    sessions: d.sessions,
                    example_sessions: d.examples,
                })
                .collect(),
        })
    }
}

/// `num / den` rounded to 3 decimals (0 when `den == 0`).
pub fn ratio(num: u64, den: u64) -> f64 {
    if den == 0 {
        return 0.0;
    }
    (num as f64 / den as f64 * 1000.0).round() / 1000.0
}

/// Build the `windowFunnel` condition list. Only the *shape* depends on the
/// request (number of steps / which optional filters are present); every value
/// is a bound `String` parameter.
pub fn funnel_conditions(steps: &[FunnelStep]) -> (String, Params) {
    let mut conds = Vec::with_capacity(steps.len());
    let mut params = Params::new();
    for (i, s) in steps.iter().enumerate() {
        let mut parts = vec![format!("type = {{s{i}_type:String}}")];
        params.push((format!("s{i}_type"), s.event_type.clone()));
        for (col, v) in [
            ("screen_id", &s.screen_id),
            ("name", &s.name),
            ("target_id", &s.target_id),
        ] {
            if let Some(v) = v {
                parts.push(format!("{col} = {{s{i}_{col}:String}}"));
                params.push((format!("s{i}_{col}"), v.clone()));
            }
        }
        conds.push(format!("({})", parts.join(" AND ")));
    }
    (conds.join(",\n                            "), params)
}

/// `/geo` grouping query at `level`; at most 10 000 groups (largest first).
pub fn geo_counts_sql(level: GeoLevel) -> String {
    let (region, city) = match level {
        GeoLevel::City => ("geo_region", "geo_city"),
        GeoLevel::Region => ("geo_region", "''"),
        _ => ("''", "''"),
    };
    format!(
        "SELECT toString(geo_country) AS c, toString({region}) AS r, toString({city}) AS ci,
                uniqExact(anon_id) AS users, uniqExact(session_id) AS sessions
         FROM events FINAL
         WHERE project_id = {{project_id:UUID}} AND toDate(server_ts) >= {{from_date:Date}}
           AND geo_country != '' AND {COUNTRY_FILTER}
         GROUP BY c, r, ci
         ORDER BY users DESC, c, r, ci
         LIMIT 10000"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geo_sql_is_parameterised_and_final() {
        for level in [GeoLevel::Country, GeoLevel::Region, GeoLevel::City] {
            let sql = geo_counts_sql(level);
            assert!(sql.contains("FROM events FINAL"));
            assert!(sql.contains("project_id = {project_id:UUID}"));
            assert!(sql.contains("geo_country = {country:String}"));
        }
        assert!(geo_counts_sql(GeoLevel::City).contains("toString(geo_city)"));
        assert!(!geo_counts_sql(GeoLevel::Region).contains("geo_city"));
    }

    #[test]
    fn funnel_conditions_are_parameterised() {
        let steps = vec![
            FunnelStep {
                event_type: "screen_view".into(),
                screen_id: Some("home'--".into()),
                name: None,
                target_id: None,
            },
            FunnelStep {
                event_type: "custom".into(),
                screen_id: None,
                name: Some("add_to_cart".into()),
                target_id: None,
            },
        ];
        let (sql, params) = funnel_conditions(&steps);
        assert!(
            !sql.contains("home"),
            "values must not appear in SQL: {sql}"
        );
        assert!(sql.contains("{s0_screen_id:String}"));
        assert!(sql.contains("{s1_name:String}"));
        assert!(params.contains(&("s0_screen_id".into(), "home'--".into())));
        assert_eq!(params.len(), 4);
    }

    #[test]
    fn ratio_rounds_to_three_decimals() {
        assert_eq!(ratio(1, 3), 0.333);
        assert_eq!(ratio(2, 3), 0.667);
        assert_eq!(ratio(5, 5), 1.0);
        assert_eq!(ratio(0, 0), 0.0);
    }

    #[test]
    fn embedded_sql_is_parameterised_and_final() {
        for sql in [
            HEATMAP_SUMMARY_SQL,
            HEATMAP_CELLS_SQL,
            HEATMAP_TARGETS_SQL,
            HEATMAP_KEYFRAME_SQL,
            RAGE_TAPS_SQL,
            DEAD_TAPS_SQL,
        ] {
            assert!(sql.contains("FROM events FINAL"));
            assert!(sql.contains("project_id = {project_id:UUID}"));
            assert!(sql.contains("{from_date:Date}"));
        }
        assert!(HEATMAP_CELLS_SQL.contains("screen_id = {screen_id:String}"));
    }
}

// ---------------------------------------------------------------- deletion

#[derive(Deserialize)]
struct CountRow {
    n: u64,
}

impl ClickHouse {
    /// Exact users / sessions per group at `level` over events with a known
    /// country. Only the *grouping shape* depends on `level` (a fixed enum);
    /// every value is a bound parameter.
    async fn geo_counts(
        &self,
        project: Uuid,
        from: NaiveDate,
        level: GeoLevel,
        country: Option<&str>,
    ) -> StoreResult<Vec<GeoCount>> {
        #[derive(Deserialize)]
        struct Raw {
            c: String,
            r: String,
            ci: String,
            users: u64,
            sessions: u64,
        }
        let sql = geo_counts_sql(level);
        let rows = self
            .select::<Raw>(&sql, vec![pid(project), date(from), ctry(country)])
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| GeoCount {
                country: r.c,
                region: r.r,
                city: r.ci,
                users: r.users,
                sessions: r.sessions,
            })
            .collect())
    }

    /// Run a non-SELECT statement (e.g. an `ALTER TABLE … DELETE` mutation)
    /// with typed parameters. Mutations are asynchronous: the call returns
    /// once ClickHouse has accepted it (`mutations_sync = 0`).
    async fn exec(&self, sql: &str, params: Params) -> StoreResult<()> {
        let mut p: Params = params
            .into_iter()
            .map(|(k, v)| (format!("param_{k}"), v))
            .collect();
        p.push(("mutations_sync".into(), "0".into()));
        self.send(p, sql.to_string()).await.map(|_| ())
    }

    async fn count(&self, sql: &str, params: Params) -> StoreResult<u64> {
        Ok(self
            .select::<CountRow>(sql, params)
            .await?
            .first()
            .map_or(0, |r| r.n))
    }
}

fn anon(a: Uuid) -> (String, String) {
    ("anon_id".into(), a.to_string())
}

fn days_param(days: u32) -> (String, String) {
    ("days".into(), days.to_string())
}

#[async_trait]
impl EventEraser for ClickHouse {
    async fn count_anon_events(&self, project: Uuid, anon_id: Uuid) -> StoreResult<u64> {
        self.count(
            "SELECT count() AS n FROM events FINAL
             WHERE project_id = {project_id:UUID} AND anon_id = {anon_id:UUID}",
            vec![pid(project), anon(anon_id)],
        )
        .await
    }

    async fn delete_anon_events(&self, project: Uuid, anon_id: Uuid) -> StoreResult<()> {
        self.exec(
            "ALTER TABLE events DELETE
             WHERE project_id = {project_id:UUID} AND anon_id = {anon_id:UUID}",
            vec![pid(project), anon(anon_id)],
        )
        .await
    }

    async fn count_older_than(&self, project: Uuid, days: u32) -> StoreResult<u64> {
        self.count(
            "SELECT count() AS n FROM events FINAL
             WHERE project_id = {project_id:UUID}
               AND server_ts < now64(3) - toIntervalDay({days:UInt32})",
            vec![pid(project), days_param(days)],
        )
        .await
    }

    async fn delete_older_than(&self, project: Uuid, days: u32) -> StoreResult<()> {
        self.exec(
            "ALTER TABLE events DELETE
             WHERE project_id = {project_id:UUID}
               AND server_ts < now64(3) - toIntervalDay({days:UInt32})",
            vec![pid(project), days_param(days)],
        )
        .await
    }
}
