-- Read-only diagnostics; run each SELECT independently for separate result tabs.
-- No contents, IDs, vectors, storage paths or image bytes are returned.

-- All user tables: heap/TOAST vs indexes; row counts are estimates, not COUNT scans.
SELECT s.schemaname, s.relname AS table_name,
  s.n_live_tup AS estimated_live_rows, s.n_dead_tup AS estimated_dead_rows,
  pg_table_size(s.relid) AS table_and_toast_bytes,
  pg_indexes_size(s.relid) AS index_bytes,
  pg_total_relation_size(s.relid) AS total_bytes
FROM pg_stat_user_tables s
ORDER BY pg_total_relation_size(s.relid) DESC;

WITH sizes AS (
  SELECT sum(pg_total_relation_size(relid)) AS user_relation_bytes
  FROM pg_stat_user_tables
)
SELECT pg_database_size(current_database()) AS database_bytes,
  user_relation_bytes,
  pg_database_size(current_database()) - user_relation_bytes AS other_database_bytes,
  'Other includes catalogs and relations outside pg_stat_user_tables; not Storage object bytes or project-wide quota accounting' AS note
FROM sizes;

-- Bounded latest 100 messages. Physical field sizes; not full-history totals.
WITH sample AS MATERIALIZED (
  SELECT role, content, metadata FROM public.messages
  ORDER BY created_at DESC, id DESC LIMIT 100
)
SELECT role, count(*) AS sample_rows,
  round(avg(pg_column_size(content))) AS avg_content_bytes,
  max(pg_column_size(content)) AS max_content_bytes,
  round(avg(pg_column_size(metadata))) AS avg_metadata_bytes,
  max(pg_column_size(metadata)) AS max_metadata_bytes,
  sum(pg_column_size(metadata)) AS sample_metadata_bytes
FROM sample GROUP BY role;

-- Inspect only prefixes of the latest 10 user-message image fields; never return images.
-- JSON access may detoast these 10 rows. Avoid increasing this sample casually.
WITH sample AS MATERIALIZED (
  SELECT metadata FROM public.messages WHERE role = 'user'
  ORDER BY created_at DESC, id DESC LIMIT 10
)
SELECT count(*) AS sample_rows,
  count(*) FILTER (WHERE left(metadata->>'imageUrl', 11) = 'data:image/') AS inline_primary_images,
  count(*) FILTER (WHERE left(metadata->'imageUrls'->>0, 11) = 'data:image/') AS inline_array_first_images,
  count(*) FILTER (WHERE metadata->>'imageUrl' IS NOT NULL
    AND metadata->>'imageUrl' = metadata->'imageUrls'->>0) AS duplicated_primary_field_rows,
  count(*) FILTER (WHERE jsonb_typeof(metadata->'attachments') = 'array') AS attachment_array_rows
FROM sample;

-- Private object inventory metadata only; size is storage metadata, not a download.
SELECT bucket_id, count(*) AS object_count,
  sum(CASE WHEN metadata->>'size' ~ '^[0-9]+$' THEN (metadata->>'size')::numeric ELSE 0 END) AS recorded_object_bytes
FROM storage.objects
WHERE bucket_id IN ('generated-files', 'album-images')
GROUP BY bucket_id;
