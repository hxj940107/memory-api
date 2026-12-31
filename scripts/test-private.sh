#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
test_home=$(mktemp -d)
trap 'rm -rf "$test_home"' EXIT

engine=${XIAOC_TEST_PGLITE_DIR:-}
if [ -n "$engine" ]; then
  test -f "$engine/dist/pglite.wasm"
  set -- scripts/acceptance/private-chat-turn-sql.mjs scripts/acceptance/private-chat-handler.mjs "$@"
fi

env -i PATH="$PATH" HOME="$test_home" \
  SUPABASE_URL=https://synthetic.invalid SUPABASE_SERVICE_ROLE_KEY=synthetic-test-key \
  OPENROUTER_API_KEY=synthetic-test-key XIAOC_TEST_PGLITE_DIR="${engine:+$engine/dist}" \
  XIAOC_PRIVATE_TEST_PGLITE_PACKAGE="$engine" \
  node --import ./tests/helpers/no-network.mjs --test --test-reporter=tap \
  tests/*.test.js scripts/cross-window-eval/budget.test.mjs "$@"
