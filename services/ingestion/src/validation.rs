//! JSON-schema validation of batches against the protocol contract.
//!
//! The schema file in `protocol/schema/batch.v1.schema.json` is embedded at
//! compile time and compiled twice:
//!
//! * an **envelope** validator: the full schema, except that `events.items` is
//!   removed so that one bad event does not invalidate the whole batch
//!   (`minItems`/`maxItems` on `events` are kept);
//! * an **event** validator: `{"$defs": <schema $defs>, "$ref": "#/$defs/event"}`.
//!
//! A batch is therefore valid under the original schema if and only if the
//! envelope validator accepts it *and* every event passes the event validator.
//! This is proven by the fixture tests.

use jsonschema::Validator;
use serde_json::{Value, json};

/// The protocol schema, embedded verbatim.
pub const SCHEMA_SRC: &str = include_str!("../../../protocol/schema/batch.v1.schema.json");

/// Maximum number of events in a batch (schema `events.maxItems`).
pub const MAX_EVENTS: usize = 500;

/// Maximum number of error messages reported for an invalid envelope.
const MAX_ENVELOPE_ERRORS: usize = 8;

pub struct BatchValidator {
    envelope: Validator,
    event: Validator,
    full: Validator,
}

impl BatchValidator {
    /// Compile validators from the embedded schema. Panics only if the embedded
    /// schema itself is broken (a build-time invariant, covered by tests).
    pub fn new() -> Self {
        let schema: Value =
            serde_json::from_str(SCHEMA_SRC).expect("embedded batch schema is valid JSON");
        Self::from_schema(&schema).expect("embedded batch schema compiles")
    }

    pub fn from_schema(schema: &Value) -> Result<Self, String> {
        let mut envelope_schema = schema.clone();
        let events = envelope_schema
            .pointer_mut("/properties/events")
            .and_then(Value::as_object_mut)
            .ok_or("schema has no properties.events")?;
        events.remove("items");

        let defs = schema.get("$defs").cloned().ok_or("schema has no $defs")?;
        if defs.get("event").is_none() {
            return Err("schema has no $defs/event".into());
        }
        let event_schema = json!({
            "$schema": schema.get("$schema").cloned().unwrap_or(Value::Null),
            "$defs": defs,
            "$ref": "#/$defs/event"
        });

        let build = |s: &Value| {
            jsonschema::options()
                .with_draft(jsonschema::Draft::Draft202012)
                .build(s)
                .map_err(|e| e.to_string())
        };
        Ok(Self {
            envelope: build(&envelope_schema)?,
            event: build(&event_schema)?,
            full: build(schema)?,
        })
    }

    /// Validate everything except the individual events.
    pub fn validate_envelope(&self, batch: &Value) -> Result<(), Vec<String>> {
        let errors: Vec<String> = self
            .envelope
            .iter_errors(batch)
            .take(MAX_ENVELOPE_ERRORS)
            .map(|e| describe(&e))
            .collect();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    /// Validate a single event against `$defs/event`. Returns a short reason.
    pub fn validate_event(&self, event: &Value) -> Result<(), String> {
        let mut errors = self.event.iter_errors(event).peekable();
        if errors.peek().is_none() {
            return Ok(());
        }
        let reasons: Vec<String> = errors.take(3).map(|e| describe(&e)).collect();
        Err(reasons.join("; "))
    }

    /// Validate against the unmodified schema (used by tests to prove the split
    /// validators agree with the original).
    pub fn is_valid_full(&self, batch: &Value) -> bool {
        self.full.is_valid(batch)
    }
}

impl Default for BatchValidator {
    fn default() -> Self {
        Self::new()
    }
}

/// Render an error as `<json pointer>: <message>`, with instance values masked
/// so that payload content never ends up in responses or logs.
fn describe(e: &jsonschema::ValidationError<'_>) -> String {
    let path = e.instance_path().to_string();
    let path = if path.is_empty() {
        "/".to_string()
    } else {
        path
    };
    let mut msg = format!("{path}: {}", e.masked_with("value"));
    if msg.len() > 300 {
        let mut cut = 300;
        while !msg.is_char_boundary(cut) {
            cut -= 1;
        }
        msg.truncate(cut);
    }
    msg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_schema_compiles() {
        let _ = BatchValidator::new();
    }

    fn event() -> Value {
        json!({
            "id": "0b8a4a6e-1111-4222-8333-444455556666",
            "type": "custom",
            "session_id": "0b8a4a6e-1111-4222-8333-444455556667",
            "seq": 1,
            "ts": 1764590400000u64,
            "purpose": "analytics",
            "name": "add_to_cart"
        })
    }

    #[test]
    fn event_rules() {
        let v = BatchValidator::new();
        assert!(v.validate_event(&event()).is_ok());

        let mut e = event();
        e["type"] = json!("nope");
        assert!(v.validate_event(&e).is_err());

        let mut e = event();
        e.as_object_mut().unwrap().remove("name");
        assert!(v.validate_event(&e).is_err(), "custom requires name");

        let mut e = event();
        e["x"] = json!(0.5);
        assert!(v.validate_event(&e).is_err(), "x requires y");
        e["y"] = json!(0.5);
        assert!(v.validate_event(&e).is_ok());

        let mut e = event();
        e["props"] = json!({"nested": {"a": 1}});
        assert!(v.validate_event(&e).is_err(), "nested props rejected");

        let mut e = event();
        e["props"] = json!({"s": "x".repeat(129)});
        assert!(v.validate_event(&e).is_err(), "long prop string rejected");

        let mut e = event();
        e["seq"] = json!(0);
        assert!(v.validate_event(&e).is_err());

        let mut e = event();
        e["type"] = json!("error_summary");
        e["error_type"] = json!("TypeError");
        e["handled"] = json!(true);
        assert!(
            v.validate_event(&e).is_err(),
            "error_summary must be diagnostics"
        );
        e["purpose"] = json!("diagnostics");
        assert!(v.validate_event(&e).is_ok());

        assert!(v.validate_event(&json!(42)).is_err());
    }

    #[test]
    fn reasons_do_not_leak_values() {
        let v = BatchValidator::new();
        let mut e = event();
        e["name"] = json!("SECRET-Value");
        let reason = v.validate_event(&e).unwrap_err();
        assert!(!reason.contains("SECRET"), "{reason}");
        assert!(reason.contains("/name"), "{reason}");
    }
}
