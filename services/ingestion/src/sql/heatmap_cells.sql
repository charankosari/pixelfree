-- Heatmap cells on a fixed 12 x 24 grid. Parameters: {project_id:UUID},
-- {from_date:Date}, {screen_id:String}. Only taps with both coordinates.
SELECT greatest(0, least(11, toInt64(floor(x * 12)))) AS c,
       greatest(0, least(23, toInt64(floor(y * 24)))) AS r,
       count() AS n
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'tap'
  AND screen_id = {screen_id:String}
  AND isNotNull(x) AND isNotNull(y)
GROUP BY c, r
ORDER BY r, c
