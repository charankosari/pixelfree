-- Most recent layout keyframe for one screen in the window ('' when none).
SELECT layout
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'layout_keyframe'
  AND screen_id = {screen_id:String}
  AND layout != ''
ORDER BY server_ts DESC, client_ts DESC, event_id DESC
LIMIT 1
