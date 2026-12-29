-- Production manual diagnostics. SELECT only; no text/description/storage URL output.
-- Current eligibility is NOT historical candidate availability.
WITH eligible AS (
  SELECT user_id, count(*) AS eligible_now FROM public.album_assets
  WHERE access_scope = 'shared' AND enabled AND archived_at IS NULL GROUP BY user_id
), audits AS (
  SELECT a.*, c.consideration_mode,
    CASE WHEN a.requested_image_id ~ '^album-[0-9]+$'
      THEN substring(a.requested_image_id FROM 7)::numeric END AS requested_album_id
  FROM public.moment_check_audit a
  LEFT JOIN public.moment_candidates c ON c.id = a.candidate_id AND c.user_id = a.user_id
  WHERE a.checked_at >= now() - interval '14 days'
)
SELECT coalesce(a.consideration_mode, a.trigger_type) AS path,
  CASE
    WHEN a.requested_image_id IS NULL THEN 'NO_IMAGE_REQUEST_RECORDED'
    WHEN a.image_validation_result = 'rejected' THEN 'POST_SELECTION_COMPATIBILITY_REJECTION'
    WHEN a.image_resolution_result = 'failed' THEN 'REFERENCE_RESOLUTION_FAILED'
    WHEN a.image_resolution_result = 'resolved' THEN 'REFERENCE_RESOLVED'
    ELSE 'UNKNOWN_STAGE'
  END AS decision_class,
  a.image_validation_result, a.image_resolution_result, a.outcome, a.error_code,
  CASE WHEN a.requested_album_id IS NULL THEN 'NOT_ALBUM_OR_NOT_REQUESTED'
    WHEN asset.id IS NULL THEN 'NOT_FOUND_FOR_OWNER_NOW'
    ELSE 'EXISTS_FOR_OWNER_NOW_NOT_HISTORICAL_PROOF' END AS requested_id_check,
  count(*) AS events,
  count(*) FILTER (WHERE a.resolved_image_key IS NOT NULL) AS resolved_reference_count,
  min(coalesce(e.eligible_now, 0)) AS eligible_album_now_min,
  max(coalesce(e.eligible_now, 0)) AS eligible_album_now_max,
  'UNKNOWN: historical candidate list not stored here' AS historical_candidates,
  'UNKNOWN: response-time storage/signing not recorded here' AS storage_signing
FROM audits a
LEFT JOIN eligible e ON e.user_id = a.user_id
LEFT JOIN public.album_assets asset ON asset.user_id = a.user_id AND asset.id = a.requested_album_id
GROUP BY 1,2,3,4,5,6,7 ORDER BY events DESC;

-- Autonomous does not have equivalent per-decision image audit. Count persisted outcomes.
SELECT coalesce(consideration_mode, 'legacy_unknown') AS path, status,
  count(*) AS candidates,
  count(*) FILTER (WHERE image_key IS NOT NULL) AS with_image_reference,
  count(*) FILTER (WHERE image_key IS NULL) AS without_image_reference,
  count(*) FILTER (WHERE skip_reason = '共享相册图片已停止授权') AS revoked_before_publish,
  'UNKNOWN: original requested ID, candidate set and pre-persistence image drops' AS missing_audit
FROM public.moment_candidates
WHERE created_at >= now() - interval '14 days'
GROUP BY 1,2 ORDER BY 1,2;

SELECT coalesce(consideration_mode, 'legacy_unknown') AS path,
  count(*) AS published,
  count(*) FILTER (WHERE image_key IS NOT NULL) AS with_image_reference,
  'UNKNOWN: response-time signed URL delivery success' AS display_status
FROM public.moment_entries
WHERE created_at >= now() - interval '14 days' AND author = '小C'
GROUP BY 1;
