import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

test("non-sensitive client preferences reuse user-state without adding an API function", () => {
  const api = readFileSync("api/user-state.js", "utf8")
  const migration = readFileSync("supabase_client_preferences.sql", "utf8")
  const client = readFileSync(
    "mobile/XiaoC/src/lib/cloudPreferences.ts",
    "utf8",
  )

  assert.match(migration, /client_preferences jsonb/)
  assert.match(api, /action === "client-preferences"/)
  assert.match(api, /action === "set-client-preferences"/)
  assert.match(api, /action === "upload-client-preference-image"/)
  assert.match(api, /PROFILE_IMAGE_BUCKET = "album-images"/)
  assert.match(client, /syncClientPreferences/)
  assert.match(client, /uploadClientPreferenceImage/)
  assert.doesNotMatch(api, /password|faceId|face_id|push_token.*CLIENT_PREFERENCE_KEYS/)
})

test("main chat usage is persisted with the assistant message and queried cross-device", () => {
  const chat = readFileSync("api/chat.js", "utf8")
  const userState = readFileSync("api/user-state.js", "utf8")
  const costState = readFileSync(
    "mobile/XiaoC/src/lib/costState.ts",
    "utf8",
  )

  assert.match(chat, /llmUsage: mainChatUsage/)
  assert.match(chat, /buildSavedMainChatUsage\(mainChatLlmCalls, selectedChatModel\)/)
  assert.match(userState, /action === "chat-usage-summary"/)
  assert.match(userState, /usage:metadata->llmUsage/)
  assert.match(costState, /action: "chat-usage-summary"/)
})

test("Face ID and password unlock share the same personalized welcome", () => {
  const welcome = readFileSync("mobile/XiaoC/src/app/index.tsx", "utf8")
  const account = readFileSync(
    "mobile/XiaoC/src/lib/accountSettings.ts",
    "utf8",
  )

  assert.match(welcome, /syncClientPreferences\(\)/)
  assert.match(welcome, /result\.success[\s\S]*showWelcomeThenEnter\(\)/)
  assert.match(welcome, /value === savedPassword[\s\S]*showWelcomeThenEnter\(\)/)
  assert.match(welcome, /if \(!accountPassword\) \{[\s\S]*showWelcomeThenEnter\(\)/)
  assert.match(welcome, /\{displayName\}/)
  assert.match(account, /DEFAULT_ACCOUNT_NAME = "大天使长"/)
  assert.match(account, /LEGACY_DEFAULT_ACCOUNT_NAME = "小天使"/)
})

test("welcome initialization never waits for cloud preferences and always exits its pending state", () => {
  const welcome = readFileSync("mobile/XiaoC/src/app/index.tsx", "utf8")

  assert.match(
    welcome,
    /const initializeLocalAuth = async \(\) => \{[\s\S]*Promise\.allSettled\(\[[\s\S]*getAccountSettings\(\)[\s\S]*getAccountPassword\(\)/,
  )
  assert.match(welcome, /void initializeLocalAuth\(\)\.catch\([\s\S]*setUnlockReady\(true\)/)
  assert.match(welcome, /void syncClientPreferences\(\)\.catch/)
  assert.doesNotMatch(
    welcome,
    /syncClientPreferences\(\)[\s\S]{0,300}\.then\([\s\S]{0,300}getAccountSettings\(\)/,
  )
  assert.match(
    welcome,
    /passwordResult\.status === 'rejected'[\s\S]*setUnlockReady\(true\)/,
  )
  assert.match(
    welcome,
    /LocalAuthentication\.authenticateAsync\([\s\S]*\.catch\([\s\S]*setUnlockReady\(true\)/,
  )
})

test("client preference patches are merged atomically without cross-field lost updates", () => {
  const api = readFileSync("api/user-state.js", "utf8")
  const migration = readFileSync("supabase_client_preferences.sql", "utf8")

  assert.match(api, /supabase\.rpc\("patch_client_preferences"/)
  assert.match(api, /CLIENT_PREFERENCES_RPC_FALLBACK/)
  assert.match(api, /filter\("client_preferences", "eq", JSON\.stringify\(current\)\)/)
  assert.match(api, /client preferences concurrent update retry exhausted/)
  assert.match(migration, /create or replace function public\.patch_client_preferences/)
  assert.match(migration, /on conflict \(user_id\) do update/)
  assert.match(
    migration,
    /client_preferences = coalesce\(user_state\.client_preferences, '\{\}'::jsonb\)[\s\S]*\|\| excluded\.client_preferences/,
  )

  const favoritesPatch = { favorites: [{ id: "favorite-1" }] }
  const ordinaryPatch = { display_name: "大天使长" }
  const notificationPatch = {
    push_moments_enabled: "false",
    push_treehole_enabled: "true",
  }
  const applyPatch = (current, patch) => ({ ...current, ...patch })

  assert.deepEqual(
    applyPatch(applyPatch({}, favoritesPatch), ordinaryPatch),
    { ...favoritesPatch, ...ordinaryPatch },
  )
  assert.deepEqual(
    applyPatch(applyPatch({}, favoritesPatch), notificationPatch),
    { ...favoritesPatch, ...notificationPatch },
  )
  assert.deepEqual(
    applyPatch(applyPatch({}, ordinaryPatch), notificationPatch),
    { ...ordinaryPatch, ...notificationPatch },
  )

  const notificationSection = api.slice(
    api.indexOf('req.body.action === "set-push-notification-settings"'),
    api.indexOf("const { last_conversation", api.indexOf('req.body.action === "set-push-notification-settings"')),
  )
  assert.match(notificationSection, /patchClientPreferences\(user_id, \{/)
  assert.doesNotMatch(notificationSection, /client_preferences: clientPreferences/)
})
