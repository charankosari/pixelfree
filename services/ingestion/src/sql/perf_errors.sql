-- Errors by type. Parameters: {project_id:UUID}, {from_date:Date}.
SELECT error_type AS et,
       count() AS n,
       uniqExact(session_id) AS sessions,
       countIf(handled) / count() AS handled_ratio
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'error_summary'
GROUP BY et
ORDER BY n DESC, et
LIMIT 50
