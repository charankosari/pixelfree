-- Frame health per screen. Parameters: {project_id:UUID}, {from_date:Date}.
SELECT screen_id AS scr,
       count() AS visits,
       toUInt64(sum(frames)) AS total_frames,
       if(sum(frames) = 0, 0, sum(slow_frames) / sum(frames)) AS slow_ratio,
       toUInt64(sum(frozen_frames)) AS frozen
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'frame_summary'
GROUP BY scr
ORDER BY frozen DESC, slow_ratio DESC, scr
LIMIT 50
