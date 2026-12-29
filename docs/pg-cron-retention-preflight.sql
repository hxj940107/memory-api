-- Production READ ONLY. Run each SELECT separately; no commands or credentials returned.
-- Cleanup execution SQL is intentionally withheld until owner/permission evidence is known.

SELECT current_user AS execution_role, current_database() AS database_name,
  current_setting('server_version') AS postgres_version,
  (SELECT extversion FROM pg_extension WHERE extname = 'pg_cron') AS pg_cron_version,
  current_setting('cron.timezone', true) AS cron_timezone,
  current_setting('cron.log_run', true) AS cron_log_run,
  current_setting('autovacuum', true) AS autovacuum,
  has_table_privilege(current_user, 'cron.job_run_details', 'SELECT') AS can_read_logs,
  has_table_privilege(current_user, 'cron.job_run_details', 'DELETE') AS can_delete_logs,
  CASE WHEN to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL
    THEN has_function_privilege(current_user, 'cron.schedule(text,text,text)', 'EXECUTE')
    ELSE false END AS can_schedule_named_job,
  r.rolsuper, r.rolbypassrls,
  c.relrowsecurity AS log_rls_enabled, c.relforcerowsecurity AS log_force_rls
FROM pg_roles r CROSS JOIN pg_class c
WHERE r.rolname = current_user AND c.oid = 'cron.job_run_details'::regclass;

-- Show all visible schedules without HTTP command text / secrets.
SELECT jobid, jobname, schedule, username, database, active,
  command ILIKE '%job_run_details%' AS references_run_logs,
  command ~* '\mdelete\M' AND command ILIKE '%job_run_details%' AS possible_log_cleanup
FROM cron.job ORDER BY jobid;

SELECT jobid, username, count(*) AS total_visible_rows,
  count(*) FILTER (WHERE status IN ('succeeded','failed')
    AND end_time IS NOT NULL AND end_time < now() - interval '7 days') AS safe_terminal_older_than_7d,
  count(*) FILTER (WHERE end_time >= now() - interval '7 days') AS completed_recent_7d,
  count(*) FILTER (WHERE end_time IS NULL OR status NOT IN ('succeeded','failed')) AS preserved_nonterminal_or_unknown,
  count(*) FILTER (WHERE status = 'failed') AS failed_visible_rows,
  min(start_time) AS oldest_start, max(end_time) AS latest_end
FROM cron.job_run_details GROUP BY jobid, username ORDER BY jobid, username;

-- RLS scope matters even when DELETE table privilege is true.
SELECT policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies WHERE schemaname = 'cron' AND tablename IN ('job','job_run_details');
