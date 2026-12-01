# Ingestion fixtures

Server-side validation cases for `POST /v1/events/batch`, derived from
`schema/batch.v1.schema.json`. Each file is:

```json
{
  "description": "what the case covers",
  "expect": { "status": 202, "accepted": 3, "rejected": [1, 4] },
  "batch": { ...request body... }
}
```

- `valid/*.json` — batches fully valid under the schema: `202`, every event accepted.
- `invalid/envelope_*.json` — envelope-level violations: `400`, nothing stored.
- `invalid/events_*.json` — valid envelope, some invalid events: `202`, with
  `rejected` listing the indices the server must reject (the others are accepted).

The request is sent with `X-Project-Key` equal to `batch.project_key` (or
`pk_test_fixture` when absent / not a string) and the key is assumed to exist.

SDKs can reuse the same files for their local validators: an event listed in
`rejected` must be dropped locally, and an envelope fixture must never be produced.
The Rust tests in `services/ingestion/tests/fixtures.rs` also assert that every
`valid/` batch passes, and every `invalid/` batch fails, the *unmodified* schema.
