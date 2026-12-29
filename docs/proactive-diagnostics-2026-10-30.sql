-- Run in production project cncpymfqefyabiclnqzg. SELECT only.
-- Today means 2026-10-30 Asia/Shanghai. No message bodies or credentials.
SELECT 'worker_summary' AS section, count(*) AS runs,
 min(started_at) AT TIME ZONE 'Asia/Shanghai' AS first_run,
 max(started_at) AT TIME ZONE 'Asia/Shanghai' AS last_run,
 count(*) FILTER (WHERE result IN ('PARTIAL_FAILURE','FAILED')) AS failed_runs,
 sum(tasks_due) AS tasks_due, sum(tasks_processed) AS tasks_processed,
 sum(tasks_failed) AS tasks_failed
FROM public.background_worker_run_audit
WHERE user_id='user' AND started_at >= '2026-10-30 00:00:00+08'
 AND started_at < '2026-10-31 00:00:00+08';

SELECT 'recent_workers' AS section, started_at AT TIME ZONE 'Asia/Shanghai' AS started,
 result,tasks_due,tasks_processed,tasks_failed,error_code
FROM public.background_worker_run_audit WHERE user_id='user'
ORDER BY started_at DESC LIMIT 12;

SELECT 'tasks' AS section,id,type,status,
 due_at AT TIME ZONE 'Asia/Shanghai' AS due,
 updated_at AT TIME ZONE 'Asia/Shanghai' AS updated,
 reason,last_error,
 payload->>'background_retry_count' AS retry_count,
 payload->>'background_last_failure' AS last_failure,
 payload->'inactivity_generation'->>'skip_reason' AS generation_skip
FROM public.xiaoc_proactive_tasks
WHERE user_id='user' AND (updated_at >= '2026-10-29 00:00:00+08'
 OR status IN ('pending','processing'))
ORDER BY updated_at DESC LIMIT 60;

SELECT 'message_counts' AS section,role,
 count(*) AS messages,
 count(*) FILTER (WHERE metadata->>'proactive'='true') AS proactive,
 max(created_at) AT TIME ZONE 'Asia/Shanghai' AS latest
FROM public.messages WHERE user_id='user'
AND created_at >= '2026-10-30 00:00:00+08'
AND created_at < '2026-10-31 00:00:00+08'
GROUP BY role;

SELECT 'setting' AS section,inactivity_reach_out_mode
FROM public.user_state WHERE user_id='user';
