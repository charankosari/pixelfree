-- Coordinate taps on one screen and the distinct sessions they come from
-- (the privacy threshold is applied to `sessions`).
SELECT count() AS total_taps,
       uniqExact(session_id) AS sessions
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'tap'
  AND screen_id = {screen_id:String}
  AND isNotNull(x) AND isNotNull(y)
