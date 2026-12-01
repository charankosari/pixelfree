-- Suspected rage taps (heuristic). Parameters: {project_id:UUID}, {from_date:Date}.
--
-- Within one session, taps on the same (screen_id, target_id) ordered by
-- (client_ts, seq): a burst exists when some tap and the tap two positions later
-- (i.e. 3 consecutive taps) are <= 1000 ms apart on the device clock.
-- One row per (screen_id, target_id): `sessions` = sessions with >= 1 burst,
-- `examples` = up to 3 of those sessions, newest (latest tap on the target) first.
SELECT scr, tgt,
       count() AS sessions,
       arrayMap(t -> t.2, arraySlice(arrayReverseSort(groupArray((last_ts, sid))), 1, 3)) AS examples
FROM
(
    SELECT screen_id AS scr, target_id AS tgt, toString(session_id) AS sid,
           max(cts) AS last_ts
    FROM
    (
        SELECT session_id, screen_id, target_id,
               toInt64(toUnixTimestamp64Milli(client_ts)) AS cts,
               leadInFrame(toNullable(toInt64(toUnixTimestamp64Milli(client_ts))), 2)
                   OVER (PARTITION BY session_id, screen_id, target_id
                         ORDER BY client_ts ASC, seq ASC
                         ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING) AS cts_2
        FROM events FINAL
        WHERE project_id = {project_id:UUID}
          AND toDate(server_ts) >= {from_date:Date}
          AND type = 'tap'
    )
    GROUP BY scr, tgt, sid
    HAVING countIf(isNotNull(cts_2) AND cts_2 - cts <= 1000) > 0
)
GROUP BY scr, tgt
ORDER BY sessions DESC, scr, tgt
LIMIT 50
