//! Conversion of validated protocol JSON into ClickHouse rows.

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

/// Upper bound for any stored timestamp (2200-01-01), keeps skew-corrected
/// values inside the ClickHouse `DateTime64` range.
const MAX_TS_MS: i64 = 7_258_118_400_000;

/// Envelope fields denormalised onto every row.
#[derive(Debug, Clone)]
pub struct Envelope {
    pub batch_id: String,
    pub anon_id: String,
    pub sent_at: i64,
    pub protocol_version: u8,
    pub sdk_name: String,
    pub sdk_version: String,
    pub app_version: String,
    pub app_build: String,
    pub platform: String,
    pub os_version: String,
    pub ui_toolkit: String,
    pub form_factor: String,
}

impl Envelope {
    /// Extract from a batch that already passed envelope validation.
    pub fn from_validated(batch: &Value) -> Self {
        Self {
            batch_id: uuid_str(batch.get("batch_id")),
            anon_id: uuid_str(batch.get("anon_id")),
            sent_at: int(batch.get("sent_at")).unwrap_or(0),
            protocol_version: int(batch.get("protocol_version")).unwrap_or(1) as u8,
            sdk_name: s(batch.pointer("/sdk/name")),
            sdk_version: s(batch.pointer("/sdk/version")),
            app_version: s(batch.pointer("/app/version")),
            app_build: s(batch.pointer("/app/build")),
            platform: s(batch.pointer("/device/platform")),
            os_version: s(batch.pointer("/device/os_version")),
            ui_toolkit: s(batch.pointer("/device/ui_toolkit")),
            form_factor: s(batch.pointer("/device/form_factor")),
        }
    }
}

/// One row of `pixelfree.events` in `JSONEachRow` form.
///
/// Optional identifier fields are stored as `''` when absent (the protocol
/// never allows an empty identifier, so `''` unambiguously means "absent").
/// `props` is stored as the JSON text of the props object (`''` when absent),
/// which keeps value types (string/number/bool/null) intact.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EventRow {
    pub project_id: String,
    pub event_id: String,
    pub batch_id: String,
    pub anon_id: String,
    pub session_id: String,
    pub protocol_version: u8,
    pub sdk_name: String,
    pub sdk_version: String,
    pub app_version: String,
    pub app_build: String,
    pub platform: String,
    pub os_version: String,
    pub ui_toolkit: String,
    pub form_factor: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub seq: u64,
    pub purpose: String,
    pub screen_id: String,
    pub prev_screen_id: String,
    pub layout_id: String,
    pub sensitive: Option<bool>,
    pub target_id: String,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub max_offset_y: Option<f64>,
    pub duration_ms: Option<u64>,
    pub foreground_ms: Option<u64>,
    pub name: String,
    pub props: String,
    /// `layout_keyframe` only: JSON text `{"viewport":{..},"nodes":[..]}` (`''` otherwise).
    pub layout: String,
    /// request_summary / startup_summary / frame_summary (protocol section 4d).
    pub method: String,
    pub host: String,
    pub route: String,
    pub status_class: Option<u8>,
    pub start_kind: String,
    pub frames: Option<u32>,
    pub slow_frames: Option<u32>,
    pub frozen_frames: Option<u32>,
    pub error_type: String,
    pub handled: Option<bool>,
    /// Server-side coarse location (`''` = absent), see `geo.rs`. Derived from
    /// the client IP once per batch; the IP itself is never part of a row.
    pub geo_country: String,
    pub geo_region: String,
    pub geo_city: String,
    /// Event `ts` as reported by the device.
    pub client_ts: String,
    /// `ts + (received_at - sent_at)`: clock-skew corrected.
    pub server_ts: String,
    pub sent_at: String,
    pub received_at: String,
    #[serde(skip)]
    pub client_ts_ms: i64,
    #[serde(skip)]
    pub server_ts_ms: i64,
}

impl EventRow {
    pub fn set_geo(&mut self, geo: &crate::geo::GeoFields) {
        self.geo_country.clone_from(&geo.country);
        self.geo_region.clone_from(&geo.region);
        self.geo_city.clone_from(&geo.city);
    }

    /// Build a row from an event that already passed `$defs/event` validation.
    pub fn from_validated(
        project_id: Uuid,
        env: &Envelope,
        event: &Value,
        received_at: i64,
    ) -> Self {
        let client_ts = int(event.get("ts")).unwrap_or(0);
        let server_ts = skew_corrected(client_ts, env.sent_at, received_at);
        let props = match event.get("props") {
            Some(p @ Value::Object(_)) => p.to_string(),
            _ => String::new(),
        };
        let layout = match (event.get("viewport"), event.get("nodes")) {
            (Some(v @ Value::Object(_)), Some(n @ Value::Array(_))) => {
                serde_json::json!({ "viewport": v, "nodes": n }).to_string()
            }
            _ => String::new(),
        };
        Self {
            project_id: project_id.to_string(),
            event_id: uuid_str(event.get("id")),
            batch_id: env.batch_id.clone(),
            anon_id: env.anon_id.clone(),
            session_id: uuid_str(event.get("session_id")),
            protocol_version: env.protocol_version,
            sdk_name: env.sdk_name.clone(),
            sdk_version: env.sdk_version.clone(),
            app_version: env.app_version.clone(),
            app_build: env.app_build.clone(),
            platform: env.platform.clone(),
            os_version: env.os_version.clone(),
            ui_toolkit: env.ui_toolkit.clone(),
            form_factor: env.form_factor.clone(),
            event_type: s(event.get("type")),
            seq: uint(event.get("seq")).unwrap_or(0),
            purpose: s(event.get("purpose")),
            screen_id: s(event.get("screen_id")),
            prev_screen_id: s(event.get("prev_screen_id")),
            layout_id: s(event.get("layout_id")),
            sensitive: event.get("sensitive").and_then(Value::as_bool),
            target_id: s(event.get("target_id")),
            x: event.get("x").and_then(Value::as_f64),
            y: event.get("y").and_then(Value::as_f64),
            max_offset_y: event.get("max_offset_y").and_then(Value::as_f64),
            duration_ms: uint(event.get("duration_ms")),
            foreground_ms: uint(event.get("foreground_ms")),
            name: s(event.get("name")),
            props,
            layout,
            method: s(event.get("method")),
            host: s(event.get("host")),
            route: s(event.get("route")),
            status_class: uint(event.get("status_class")).and_then(|v| u8::try_from(v).ok()),
            start_kind: s(event.get("start_kind")),
            frames: uint(event.get("frames")).and_then(|v| u32::try_from(v).ok()),
            slow_frames: uint(event.get("slow_frames")).and_then(|v| u32::try_from(v).ok()),
            frozen_frames: uint(event.get("frozen_frames")).and_then(|v| u32::try_from(v).ok()),
            error_type: s(event.get("error_type")),
            handled: event.get("handled").and_then(Value::as_bool),
            geo_country: String::new(),
            geo_region: String::new(),
            geo_city: String::new(),
            client_ts: fmt_ts(client_ts),
            server_ts: fmt_ts(server_ts),
            sent_at: fmt_ts(env.sent_at),
            received_at: fmt_ts(received_at),
            client_ts_ms: client_ts,
            server_ts_ms: server_ts,
        }
    }
}

/// `server_ts = ts + (received_at - sent_at)`, clamped to a storable range.
pub fn skew_corrected(ts: i64, sent_at: i64, received_at: i64) -> i64 {
    ts.saturating_add(received_at.saturating_sub(sent_at))
        .clamp(0, MAX_TS_MS)
}

/// Format epoch ms as `YYYY-MM-DD HH:MM:SS.mmm` (UTC), the ClickHouse
/// `DateTime64(3, 'UTC')` text format.
pub fn fmt_ts(ms: i64) -> String {
    let ms = ms.clamp(0, MAX_TS_MS);
    DateTime::<Utc>::from_timestamp_millis(ms)
        .unwrap_or_default()
        .format("%Y-%m-%d %H:%M:%S%.3f")
        .to_string()
}

fn s(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).unwrap_or_default().to_string()
}

/// UUIDs are normalised to lowercase hyphenated form so that retries with a
/// different letter case still deduplicate.
fn uuid_str(v: Option<&Value>) -> String {
    s(v).to_ascii_lowercase()
}

/// JSON Schema `integer` admits `1.0`; accept both representations.
fn int(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    v.as_i64()
        .or_else(|| v.as_u64().map(|u| u.min(i64::MAX as u64) as i64))
        .or_else(|| v.as_f64().map(|f| f as i64))
}

fn uint(v: Option<&Value>) -> Option<u64> {
    let v = v?;
    v.as_u64().or_else(|| v.as_f64().map(|f| f as u64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn skew_correction() {
        // Device clock 10 s behind: sent_at=1000, received 11000 -> +10 s.
        assert_eq!(skew_corrected(500, 1_000, 11_000), 10_500);
        // Device clock ahead.
        assert_eq!(
            skew_corrected(1_764_590_400_000, 1_764_590_460_000, 1_764_590_400_000),
            1_764_590_340_000
        );
    }

    #[test]
    fn formats_timestamps() {
        assert_eq!(fmt_ts(1_764_590_400_123), "2025-12-01 12:00:00.123");
    }

    #[test]
    fn builds_row() {
        let batch = json!({
            "protocol_version": 1, "project_key": "pk_demo_local",
            "batch_id": "AAAAAAAA-1111-4222-8333-444455556666", "sent_at": 1_764_590_410_000u64,
            "sdk": {"name": "pixelfree-react-native", "version": "0.1.0"},
            "app": {"version": "1.2.0"},
            "device": {"platform": "android", "ui_toolkit": "react_native"},
            "anon_id": "bbbbbbbb-1111-4222-8333-444455556666", "events": []
        });
        let env = Envelope::from_validated(&batch);
        let ev = json!({"id": "cccccccc-1111-4222-8333-444455556666", "type": "custom", "name": "buy",
            "session_id": "dddddddd-1111-4222-8333-444455556666", "seq": 3.0, "ts": 1_764_590_400_000u64,
            "purpose": "analytics", "props": {"n": 1}});
        let row = EventRow::from_validated(Uuid::nil(), &env, &ev, 1_764_590_420_000);
        assert_eq!(row.batch_id, "aaaaaaaa-1111-4222-8333-444455556666");
        assert_eq!(row.seq, 3);
        assert_eq!(row.server_ts_ms, 1_764_590_410_000);
        assert_eq!(row.props, r#"{"n":1}"#);
        assert_eq!(row.app_build, "");
        let j = serde_json::to_value(&row).unwrap();
        assert_eq!(j["type"], "custom");
        assert!(j.get("client_ts_ms").is_none());
    }
}

#[cfg(test)]
mod layout_tests {
    use super::*;

    #[test]
    fn layout_keyframe_is_stored_as_json_text() {
        let env = Envelope::from_validated(&serde_json::json!({
            "batch_id": "0b8a4a6e-0000-4000-8000-000000000001", "anon_id": "a3f1c2d4-0000-4000-8000-000000000001",
            "sent_at": 1764590460000_i64, "protocol_version": 1,
            "sdk": {"name": "x", "version": "1"}, "app": {"version": "1"},
            "device": {"platform": "android", "ui_toolkit": "flutter"}
        }));
        let event = serde_json::json!({
            "id": "0e0a0000-0000-4000-8000-000000000101", "type": "layout_keyframe",
            "session_id": "5e1f0c2a-7d3b-4c8e-9a6f-1b2c3d4e5f60", "seq": 1, "ts": 1764590401000_i64,
            "purpose": "replay", "screen_id": "home", "viewport": {"w": 400.0, "h": 800.0},
            "nodes": [{"id": "buy", "kind": "button", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.04}]
        });
        let row = EventRow::from_validated(Uuid::nil(), &env, &event, 1764590460000);
        let v: serde_json::Value = serde_json::from_str(&row.layout).unwrap();
        assert_eq!(v["viewport"]["w"], 400.0);
        assert_eq!(v["nodes"][0]["id"], "buy");
        assert_eq!(row.event_type, "layout_keyframe");
        assert_eq!(row.purpose, "replay");
    }

    #[test]
    fn non_layout_events_have_empty_layout() {
        let env = Envelope::from_validated(&serde_json::json!({}));
        let row =
            EventRow::from_validated(Uuid::nil(), &env, &serde_json::json!({"type": "tap"}), 0);
        assert!(row.layout.is_empty());
    }
}
