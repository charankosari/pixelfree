-- Startup time (cold starts). Parameters: {project_id:UUID}, {from_date:Date}.
SELECT count() AS n,
       if(count() = 0, NULL, toFloat64(quantileExact(0.5)(duration_ms))) AS p50,
       if(count() = 0, NULL, toFloat64(quantileExact(0.95)(duration_ms))) AS p95
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'startup_summary'
  AND start_kind = 'cold'
