-- Manual READ-ONLY verification in project cncpymfqefyabiclnqzg.
-- Run each SELECT separately. Returns schema/type/count metadata only.
-- Does not validate PostgREST HTTP status, aliases or credential isolation.

-- 1. Confirm every selected embedding column and messages metadata exist.
SELECT table_name, column_name, data_type, udt_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'messages' AND column_name IN
       ('id','user_id','conversation_id','role','content','created_at','metadata'))
    OR (table_name = 'memory_embeddings' AND column_name IN
       ('user_id','memory_id','provider','model','embedding_version',
        'preprocessor_version','dimensions','content_hash','rollout_status')))
ORDER BY table_name, column_name;

-- 2. Bounded production samples. All metadata remains inside the database.
-- SQL NULL means absent metadata/path; JSON null is a distinct type.
WITH assistant_sample AS (
  SELECT metadata FROM public.messages
  WHERE user_id = 'user' AND role = 'assistant'
    AND created_at >= now() - interval '8 days'
  ORDER BY created_at DESC, id DESC LIMIT 120
), user_sample AS (
  SELECT metadata FROM public.messages
  WHERE user_id = 'user' AND role = 'user'
  ORDER BY created_at DESC, id DESC LIMIT 10
), latest_sample AS (
  SELECT metadata FROM public.messages
  WHERE user_id = 'user' AND role IN ('user','assistant')
  ORDER BY created_at DESC, id DESC LIMIT 1
), samples AS (
  SELECT 'assistant_8d_120' AS sample, metadata FROM assistant_sample
  UNION ALL SELECT 'user_latest_10', metadata FROM user_sample
  UNION ALL SELECT 'latest_message_1', metadata FROM latest_sample
), types AS (
  SELECT sample, field,
    coalesce(jsonb_typeof(metadata::jsonb -> field), 'sql_null') AS json_type
  FROM samples CROSS JOIN (VALUES
    ('proactiveAttentionCandidates'), ('imageDescription'),
    ('proactive'), ('replyToUserMessageId')
  ) AS fields(field)
)
SELECT sample, field, json_type, count(*) AS records
FROM types GROUP BY sample, field, json_type
ORDER BY sample, field, json_type;

-- 3. Bounded active embedding metadata; never selects embedding/vector.
WITH active_sample AS (
  SELECT provider, model, embedding_version, preprocessor_version,
         dimensions, content_hash, rollout_status
  FROM public.memory_embeddings
  WHERE user_id = 'user' AND rollout_status = 'active'
  LIMIT 10
)
SELECT count(*) AS sampled_records,
       min(dimensions) AS min_dimensions,
       max(dimensions) AS max_dimensions,
       count(*) FILTER (WHERE provider IS NULL OR model IS NULL
         OR embedding_version IS NULL OR preprocessor_version IS NULL
         OR dimensions IS NULL OR content_hash IS NULL) AS incomplete_records
FROM active_sample;
