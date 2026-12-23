#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node_bin=$(command -v node)
engine=${1:-}
isolated=$(mktemp -d /tmp/xiaoc-cross-window-synthetic.XXXXXX)
trap 'rm -rf "$isolated"' EXIT
mkdir -p "$isolated/api" "$isolated/lib" "$isolated/tests"

# Copy only source needed by the synthetic suite. Never link the workspace,
# its tmp directories, local configuration, or any historical backup.
for path in \
  api/chat.js lib/aiConfig.js lib/assistantOutput.js lib/claudeRequest.js \
  lib/activeConversationContext.js lib/mainChatFixedRules.js lib/userSourceEvidence.js \
  lib/privateCurrentMemory.js lib/memoryAuthority.js lib/coreMemorySnapshot.js \
  lib/crossWindowHistory.js lib/dynamicContextBudget.js lib/memoryEventCapture.js \
  lib/memoryJudge.js lib/promptCaching.js lib/xiaocMemoryEmbedding.js \
  lib/xiaocMemoryNativeCapture.js lib/xiaocMemoryObservationAudit.js \
  supabase_xiaoc_memory_event_capture.sql supabase_xiaoc_memory_event_reevaluation_hardening.sql \
  tests/cross-window-history.test.js tests/active-conversation-context.test.js \
  tests/memory-event-capture.test.js tests/prompt-caching.test.js \
  tests/cross-window-preference.test.js tests/xiaoc-memory-native-capture.test.js \
  tests/xiaoc-memory-capture-v2.test.js
do
  cp "$repo/$path" "$isolated/$path"
done
set -- tests/cross-window-history.test.js tests/active-conversation-context.test.js \
  tests/memory-event-capture.test.js tests/prompt-caching.test.js \
  tests/cross-window-preference.test.js tests/xiaoc-memory-native-capture.test.js \
  tests/xiaoc-memory-capture-v2.test.js
if [ -n "$engine" ]; then
  test -f "$engine/dist/pglite.wasm"
  test -f "$engine/dist/pgcrypto.tar.gz"
  cp -R "$engine/dist" "$isolated/pglite"
  for path in \
    supabase_xiaoc_memory_engine_foundation.sql supabase_owned_core_snapshot.sql \
    supabase_xiaoc_memory_capture_question_contract.sql \
    supabase_xiaoc_memory_library_management.sql supabase_xiaoc_memory_library_lifecycle.sql \
    supabase_xiaoc_cross_window_phase3.sql tests/cross-window-phase3-sql.test.js
  do
    cp "$repo/$path" "$isolated/$path"
  done
  set -- "$@" tests/cross-window-phase3-sql.test.js
fi
printf '%s\n' '{"type":"module"}' > "$isolated/package.json"
printf '%s\n' 'globalThis.fetch = () => { throw new Error("network disabled in synthetic tests") }' \
  > "$isolated/no-network.mjs"
# macOS reports /tmp paths via /private/tmp. Grant only the resolved directory.
cd "$isolated"
isolated=$(pwd -P)
env -i HOME="$isolated" PATH="/usr/bin:/bin" "$node_bin" \
  --permission --allow-fs-read="$isolated" --test-isolation=none --import ./no-network.mjs \
  --test "$@"
