-- Suspected dead taps (heuristic). Parameters: {project_id:UUID}, {from_date:Date}.
--
-- A tap is dead when no *response* event (any type except tap, app_background,
-- app_foreground) follows it in the same session within 2000 ms (device clock,
-- order (client_ts, seq); a response exactly 2000 ms later still counts).
-- `next_resp` = earliest response strictly after the tap: rows are walked newest
-- first so "later events" is the running frame UNBOUNDED PRECEDING .. 1 PRECEDING.
-- One row per (screen_id, target_id) with >= 3 taps and >= 1 dead tap.
SELECT scr, tgt,
       sum(n) AS taps,
       sum(d) AS dead,
       countIf(d > 0) AS sessions,
       arrayMap(t -> t.2, arraySlice(arrayReverseSort(groupArrayIf((last_dead, sid), d > 0)), 1, 3)) AS examples
FROM
(
    SELECT screen_id AS scr, target_id AS tgt, toString(session_id) AS sid,
           count() AS n,
           countIf(isNull(next_resp) OR next_resp - cts > 2000) AS d,
           maxIf(cts, isNull(next_resp) OR next_resp - cts > 2000) AS last_dead
    FROM
    (
        SELECT session_id, type, screen_id, target_id,
               toInt64(toUnixTimestamp64Milli(client_ts)) AS cts,
               min(if(type NOT IN ('tap', 'app_background', 'app_foreground'),
                      toNullable(toInt64(toUnixTimestamp64Milli(client_ts))), NULL))
                   OVER (PARTITION BY session_id
                         ORDER BY client_ts DESC, seq DESC
                         ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS next_resp
        FROM events FINAL
        WHERE project_id = {project_id:UUID}
          AND toDate(server_ts) >= {from_date:Date}
    )
    WHERE type = 'tap'
    GROUP BY scr, tgt, sid
)
GROUP BY scr, tgt
HAVING taps >= 3 AND dead > 0
ORDER BY dead DESC, scr, tgt
LIMIT 50
