-- All taps on one screen (with or without coordinates) by target, top 50.
SELECT target_id AS tgt,
       count() AS taps,
       uniqExact(session_id) AS sessions
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'tap'
  AND screen_id = {screen_id:String}
GROUP BY tgt
ORDER BY taps DESC, tgt
LIMIT 50
