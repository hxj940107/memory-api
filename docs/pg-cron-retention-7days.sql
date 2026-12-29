-- Production project cncpymfqefyabiclnqzg. MANUAL execution only.
-- Confirmed PostgreSQL 17.6 / pg_cron 1.6.4 / postgres BYPASSRLS and required grants.
-- Run numbered sections separately. Only completed run details are deleted.

-- 1. Pre-cleanup statistics (read only).
SELECT count(*) AS total_rows,
  count(*) FILTER (WHERE status IN ('succeeded','failed') AND end_time < now() - interval '7 days') AS removable_rows,
  pg_total_relation_size('cron.job_run_details') AS relation_bytes
FROM cron.job_run_details;

-- 2. One-time cleanup. Rollback on lock timeout/error; no job definitions touched.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
WITH removed AS (
  DELETE FROM cron.job_run_details
  WHERE status IN ('succeeded', 'failed')
    AND end_time IS NOT NULL
    AND end_time < now() - interval '7 days'
  RETURNING 1
)
SELECT count(*) AS deleted_rows FROM removed;
COMMIT;

-- 3. Install/update ONLY this named cleanup job for the same postgres owner.
-- Named cron.schedule updates the existing same-name/same-owner job on rerun.
-- 03:17 GMT = 11:17 Asia/Shanghai. Daily sweep retains 7 to <8 days between runs.
SELECT cron.schedule(
  'xiaoc-cron-run-log-retention-7d',
  '17 3 * * *',
  $cleanup$
    DELETE FROM cron.job_run_details
    WHERE status IN ('succeeded', 'failed')
      AND end_time IS NOT NULL
      AND end_time < now() - interval '7 days';
  $cleanup$
) AS cleanup_job_id;

-- 4. Verify logs (read only). Nonzero old terminal rows later can await daily sweep.
SELECT count(*) AS remaining_rows,
  count(*) FILTER (WHERE status IN ('succeeded','failed') AND end_time < now() - interval '7 days') AS old_terminal_remaining,
  count(*) FILTER (WHERE end_time >= now() - interval '7 days') AS completed_recent_7d,
  count(*) FILTER (WHERE end_time IS NULL OR status IS NULL OR status NOT IN ('succeeded','failed')) AS preserved_other,
  pg_total_relation_size('cron.job_run_details') AS relation_bytes
FROM cron.job_run_details;

-- 5. Verify schedules (read only). Original jobs must remain unchanged.
SELECT jobid, jobname, schedule, username, active
FROM cron.job WHERE jobid IN (6,7) OR jobname = 'xiaoc-cron-run-log-retention-7d'
ORDER BY jobid;

-- OPTIONAL, separately outside any transaction, not part of the automatic job:
-- VACUUM (ANALYZE) cron.job_run_details;
-- Autovacuum is already enabled. Ordinary VACUUM reclaims reusable space;
-- physical file shrinking and immediate Dashboard usage reduction are NOT guaranteed.

-- OPTIONAL rollback of future cleanup ONLY (separate, explicit user approval):
-- SELECT cron.alter_job(jobid, active := false)
-- FROM cron.job
-- WHERE jobname = 'xiaoc-cron-run-log-retention-7d' AND username = current_user;
-- Never unschedule/alter jobs 6 or 7. Deleted logs cannot be restored by disabling
-- cleanup; export logs securely BEFORE section 2 if historical retention is needed.
