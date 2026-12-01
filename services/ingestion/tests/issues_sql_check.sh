#!/usr/bin/env bash
# Live check of the heuristic SQL (src/sql/*.sql) against a real ClickHouse.
#
# NOT part of `cargo test` (needs a running ClickHouse). Usage, with the dev stack up:
#
#   docker compose -f infra/docker-compose.yml up -d clickhouse
#   bash services/ingestion/tests/issues_sql_check.sh
#
# Env: CH_URL (default http://localhost:8123), CH_USER / CH_PASSWORD (default pixelfree).
#
# It inserts synthetic events into a fresh random project_id, runs the *exact* SQL files
# the server embeds (same {name:Type} parameters), diffs the output against the expected
# rows below, and always deletes that temporary project's rows again.
set -euo pipefail

CH_URL="${CH_URL:-http://localhost:8123}"
CH_USER="${CH_USER:-pixelfree}"
CH_PASSWORD="${CH_PASSWORD:-pixelfree}"
SQL_DIR="$(cd "$(dirname "$0")/../src/sql" && pwd)"

ch() { # ch <sql> [extra url params...]
  local sql="$1"; shift
  local url="$CH_URL/?database=pixelfree"
  for p in "$@"; do url="$url&$p"; done
  curl -sS --fail-with-body -u "$CH_USER:$CH_PASSWORD" "$url" --data-binary "$sql"
}

P="$(ch 'SELECT generateUUIDv4()')"
FROM_DATE="$(ch 'SELECT today() - 6')"
BASE_MS="$(ch 'SELECT toUnixTimestamp64Milli(now64(3)) - 2 * 3600 * 1000')"
echo "temporary project_id: $P  from_date: $FROM_DATE"

cleanup() {
  ch "ALTER TABLE pixelfree.events DELETE WHERE project_id = '$P'" mutations_sync=1 >/dev/null
  echo "deleted rows of temporary project $P (remaining: $(ch "SELECT count() FROM pixelfree.events WHERE project_id = '$P'"))"
}
trap cleanup EXIT

# Session k starts at BASE + k minutes (so higher k = newer). Columns:
#   (session, seq, type, screen, target, offset_ms, x, y)
ROWS="
 (1, 1, 'layout_keyframe', 'home', '',       -100, NULL,  NULL),
 (1, 2, 'tap',             'home', 'buy',       0, 0.5,   0.3),
 (1, 3, 'tap',             'home', 'buy',     400, 0.5,   0.3),
 (1, 4, 'tap',             'home', 'buy',     800, 1.0,   0.3),
 (1, 5, 'app_background',  '',     '',        900, NULL,  NULL),
 (2, 1, 'tap',             'home', 'spread',    0, NULL,  NULL),
 (2, 2, 'tap',             'home', 'spread', 2500, NULL,  NULL),
 (2, 3, 'tap',             'home', 'spread', 5000, NULL,  NULL),
 (2, 4, 'custom',          'home', '',       5500, NULL,  NULL),
 (3, 1, 'tap',             'home', 'ok',        0, 0.999, 0.999),
 (3, 2, 'screen_view',     'cart', '',        500, NULL,  NULL),
 (3, 3, 'tap',             'home', 'ok',     1000, NULL,  NULL),
 (3, 4, 'screen_view',     'home', '',       1500, NULL,  NULL),
 (3, 5, 'tap',             'home', 'ok',    10000, NULL,  NULL),
 (3, 6, 'tap',             'home', 'other', 10100, NULL,  NULL),
 (4, 1, 'tap',             'home', 'buy',       0, 0.5,   0.3),
 (4, 2, 'tap',             'home', 'buy',    2000, 0.5,   0.3),
 (4, 3, 'tap',             'home', 'buy',    2500, 0.5,   0.3),
 (4, 4, 'tap',             'home', 'buy',    2900, 0.5,   0.3),
 (5, 1, 'tap',             'home', 'buy',       0, 0.5,   0.3),
 (5, 2, 'tap',             'home', 'buy',     600, 0.5,   0.3),
 (5, 3, 'tap',             'home', 'buy',    1100, 0.5,   0.3),
 (6, 1, 'tap',             'home', 'ok',        0, NULL,  NULL),
 (6, 2, 'screen_view',     'next', '',       2000, NULL,  NULL)"

INSERT="INSERT INTO pixelfree.events (project_id, event_id, batch_id, anon_id, session_id, protocol_version,
    type, seq, purpose, screen_id, target_id, x, y, layout, client_ts, server_ts, sent_at, received_at)
SELECT toUUID('$P'),
       toUUID(concat(leftPad(toString(s), 8, '0'), '-0000-4000-8000-', leftPad(toString(q), 12, '0'))),
       toUUID('00000000-0000-4000-8000-00000000000b'),
       toUUID('00000000-0000-4000-8000-00000000000a'),
       toUUID(concat('00000000-0000-4000-8000-', leftPad(toString(s), 12, '0'))),
       1, t, q, if(t = 'layout_keyframe', 'replay', 'analytics'), scr, tgt, x, y,
       if(t = 'layout_keyframe', '{\"viewport\":{\"w\":411.4,\"h\":817.5},\"nodes\":[{\"id\":\"buy\",\"kind\":\"button\",\"x\":0.1,\"y\":0.2,\"w\":0.8,\"h\":0.05}]}', ''),
       fromUnixTimestamp64Milli(toInt64($BASE_MS + s * 60000 + off), 'UTC') AS ts, ts, ts, ts
FROM values('s UInt32, q UInt32, t String, scr String, tgt String, off Int64, x Nullable(Float64), y Nullable(Float64)', $ROWS)"

ch "$INSERT" >/dev/null
# Insert session 1 a second time: an SDK retry. FINAL must hide the duplicates.
ch "$INSERT WHERE s = 1" >/dev/null
echo "inserted $(ch "SELECT count() FROM pixelfree.events WHERE project_id = '$P'") physical rows"

run() { # run <file.sql>  -> JSONEachRow output
  ch "$(cat "$SQL_DIR/$1")
FORMAT JSONEachRow" "param_project_id=$P" "param_from_date=$FROM_DATE" "param_screen_id=home" \
     output_format_json_quote_64bit_integers=0
}

S() { printf '00000000-0000-4000-8000-%012d' "$1"; }

fail=0
check() { # check <file.sql> <expected>
  local got; got="$(run "$1")"
  if [ "$got" == "$2" ]; then
    echo "OK   $1"; echo "$got" | sed 's/^/     /'
  else
    fail=1; echo "FAIL $1"; diff <(echo "$2") <(echo "$got") || true
  fi
}

# Rage: S1 (3 taps in 800 ms) and S4 (taps 2-4 span 900 ms) burst on home/buy;
# S5 (3 taps over 1100 ms) and S2 (3 taps over 5 s) do not. Newest first: S4, S1.
check rage_taps.sql \
'{"scr":"home","tgt":"buy","sessions":2,"examples":["'"$(S 4)"'","'"$(S 1)"'"]}'

# Dead: home/buy 10 taps, all dead (only taps / app_background follow) in S1, S4, S5.
# home/spread: taps at 0 and 2500 are dead (custom at 5500 is too late), tap at 5000 is not.
# home/ok: S3 taps at 0/1000 answered by screen_views after 500 ms; tap at 10000 only
# followed by another tap -> dead; S6 tap answered exactly 2000 ms later -> not dead.
# home/other has 1 tap (< 3) -> omitted.
check dead_taps.sql \
'{"scr":"home","tgt":"buy","taps":10,"dead":10,"sessions":3,"examples":["'"$(S 5)"'","'"$(S 4)"'","'"$(S 1)"'"]}
{"scr":"home","tgt":"spread","taps":3,"dead":2,"sessions":1,"examples":["'"$(S 2)"'"]}
{"scr":"home","tgt":"ok","taps":4,"dead":1,"sessions":1,"examples":["'"$(S 3)"'"]}'

# Heatmap (screen home): coordinate taps = 3 (S1) + 4 (S4) + 3 (S5) + 1 (S3) = 11 from 4 sessions.
# (0.5,0.3) -> c6 r7; (1.0,0.3) -> clamped c11 r7; (0.999,0.999) -> c11 r23.
check heatmap_summary.sql '{"total_taps":11,"sessions":4}'
check heatmap_cells.sql \
'{"c":6,"r":7,"n":9}
{"c":11,"r":7,"n":1}
{"c":11,"r":23,"n":1}'
check heatmap_targets.sql \
'{"tgt":"buy","taps":10,"sessions":3}
{"tgt":"ok","taps":4,"sessions":2}
{"tgt":"spread","taps":3,"sessions":1}
{"tgt":"other","taps":1,"sessions":1}'
check heatmap_keyframe.sql \
'{"layout":"{\"viewport\":{\"w\":411.4,\"h\":817.5},\"nodes\":[{\"id\":\"buy\",\"kind\":\"button\",\"x\":0.1,\"y\":0.2,\"w\":0.8,\"h\":0.05}]}"}'

if [ "$fail" -ne 0 ]; then echo "SQL CHECK FAILED"; exit 1; fi
echo "ALL SQL CHECKS PASSED"
