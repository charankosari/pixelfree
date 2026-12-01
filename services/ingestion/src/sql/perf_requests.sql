-- Request latency per (method, host, route). Parameters: {project_id:UUID}, {from_date:Date}.
-- error_rate = network failures (status_class 0) and server errors (5) over all requests.
SELECT method, host, route,
       count() AS n,
       countIf(status_class IN (0, 5)) / count() AS error_rate,
       toFloat64(quantileExact(0.5)(duration_ms)) AS p50,
       toFloat64(quantileExact(0.95)(duration_ms)) AS p95
FROM events FINAL
WHERE project_id = {project_id:UUID}
  AND toDate(server_ts) >= {from_date:Date}
  AND type = 'request_summary'
GROUP BY method, host, route
ORDER BY p95 DESC, n DESC, route
LIMIT 50
