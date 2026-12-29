# Egress Phase 1 final blockers — 2026-10-08

BACKEND NO-GO. MOBILE ROLLBACK BLOCKED / MOBILE NO-GO.

Supabase tab access timed out once in this run; no repeated attempts, production SQL or REST calls were executed. No production JSON/HTTP evidence exists. No EAS CLI was found. Repository runtime policy is fingerprint and channel is production; actual installed runtime/update group and available rollback group remain UNVERIFIED.

Backend production metadata was read successfully: READY deployment `dpl_E4SS4KU5GsvkyoDYP3Af437dftp1`. This is the previously verified `25ee645` rollback target. Production capture files remain unchanged. No migration or new environment variable is required. Prior complete/critical regressions remain 710/714 and 249/249; four baseline failures remain recorded in `egress-phase1-readiness-gate.md`. No code changed in this run.

## Minimal manual Supabase evidence

1. In the SQL Editor for `cncpymfqefyabiclnqzg`, run the three SELECTs in `egress-phase1-manual-verification.sql` separately. Share only their schema/type/count results. Expected non-null types: candidate array, image description string, proactive boolean, reply ID string. Missing/JSON null is allowed. Absent non-null samples do not prove their type. The embedding sample is bounded, not a full inventory; configured dimension is 1536.
2. In an existing authorized API request interface, reuse its existing authentication without copying headers or keys. Execute GET `/rest/v1/messages` with `limit=0` and each select below, then GET `/rest/v1/memory_embeddings` with `limit=0` and its select. This returns no records or private values. Record HTTP status, PostgREST error code if any, and whether the body is an empty array. Preserve owner scoping `user_id=eq.user`; no POST/RPC/worker calls.

| Check | select |
| --- | --- |
| Proactive | `id,conversation_id,created_at,proactiveAttentionCandidates:metadata->proactiveAttentionCandidates` |
| Moments/Treehole common projection | `id,conversation_id,role,created_at,imageDescription:metadata->imageDescription` |
| Inactivity | `id,conversation_id,role,created_at,proactive:metadata->proactive,replyToUserMessageId:metadata->replyToUserMessageId` |
| Embedding | `provider,model,embedding_version,preprocessor_version,dimensions,content_hash,rollout_status` |

Do not return content, full metadata, vector, candidate values, reply IDs or user IDs. SQL type aggregates + zero-row real HTTP probes together provide schema/type/parser evidence; a zero-row request alone does not prove value types or owner isolation. Existing trusted server identity guard tests verify the private API scope offline. Credential/RLS behavior must be assessed for the actual credential lane, not assumed to isolate service-role reads. No credentials or permissions should be created for this check. An SQL-only success cannot satisfy the HTTP projection gate.

## Minimal manual EAS evidence

Using an already installed/authenticated EAS CLI in `mobile/XiaoC`:

```sh
eas channel:view production --json
eas update:list --all --platform ios --limit 10 --json
```

From the device's existing diagnostics/development tools, record actual `expo-updates` runtimeVersion, updateId, channel and whether it is the embedded launch. Do not assume settings/native build number equals OTA group. Map the device update ID to its group in Expo. Verify a known stable iOS group for the identical runtime is still available; do not select merely by age. If no existing diagnostics can show these fields, keep UNVERIFIED rather than modifying/releasing the app just to obtain them. Share only version/runtime/channel/group/platform/status metadata, never account tokens. No channel edits, republish, rollback or OTA in this run.

## Device acceptance (not run)

Prefer an existing test build/backend and a test account; do not create infrastructure or change production configuration. Check initial chat/history restoration, old image preview, a normal test proactive message, foreground/background/focus/blur, network offline then reconnect, concurrent sending/polling, and no duplicate bubbles. In the test backend simulate only HTTP 400 `unsupported history action`: old list fallback should work and latest should retry after 60 seconds. Separately simulate 401/403: no fallback, no false success. Keep auth failure tests in an isolated test environment, without editing production Auth.

In production only observe a naturally generated proactive message; do not invoke workers or embedding repair. Any send-based production test needs a separately approved validation window. No device acceptance has passed yet.

## Release / rollback order (plan only)

A. After backend gates pass and user approves, release the production-based backend first.
B. Read-only smoke: list/search/context/latest and auth errors; do not invoke write-capable endpoints for smoke.
C. Observe existing natural minute/five-minute workers, error codes and unchanged task protections.
D. Release mobile only after device acceptance and exact runtime-compatible rollback group are locked and user approves.
E. Compare UTC PostgREST daily/hourly usage over comparable pre/post windows, with request count, query shape, payload size, chat/media activity and worker count. Track Storage/Auth separately; don't double-add cached egress. Keep cadence, Memory and RLS/Auth unchanged. Report measured usage only; counts alone are not bytes.

Backend rollback: restore `dpl_E4SS4KU5GsvkyoDYP3Af437dftp1`, not `05e23cb`, then verify the production alias. Mobile rollback: republish only the verified stable group of the same runtime. The new client has tested old-backend fallback, so emergency backend rollback need not wait for every device to consume a mobile rollback. Do not restore a database snapshot or delete Memory/chat/task data. Exact commands and safety checks are in `egress-phase1-readiness-gate.md`.

Unresolved: actual projection HTTP/type evidence, actual credential-lane isolation, installed device update/runtime, stable mobile rollback target, physical device acceptance, and production Egress outcome. No push/deployment/OTA or database/configuration writes occurred.
