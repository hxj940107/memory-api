#!/bin/sh
set -eu
mode=${1:-dry}
case "$mode" in dry|dry-matrix|smoke|full) ;; *) exit 2 ;; esac

if [ "$mode" = smoke ] || [ "$mode" = full ]; then
  [ -n "${XIAOC_EVAL_OPENROUTER_API_KEY:-}" ] || { echo "Blocked: dedicated test key is missing"; exit 3; }
  [ "${XIAOC_EVAL_AUX_MODEL_CONFIRMED:-}" = "anthropic/claude-haiku-5.5" ] || { echo "Blocked: configured auxiliary model is unconfirmed"; exit 3; }
fi
engine=${XIAOC_EVAL_PGLITE_DIR:?Set the path to an offline PGlite package}
test -f "$engine/dist/pglite.wasm"
test -z "$(find "$engine/dist" -type l -print -quit)"
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
revision=8ed6ccc
if [ "$mode" = full ] && [ -z "${2:-}" ]; then
  echo "Specify the same results directory as the smoke run"
  exit 2
fi
out=${2:-$(mktemp -d /private/tmp/xiaoc-cw-eval-results.XXXXXX)}
out=$(CDPATH= cd -- "$out" && pwd -P)
case "$out" in /private/tmp/xiaoc-cw-eval-results.*) ;; *) echo "Use a dedicated temporary results directory"; exit 2 ;; esac
[ "$(dirname "$out")" = "/private/tmp" ] || exit 2
test -z "$(find "$out" -type l -print -quit)"
chmod 700 "$out"
isolation=$(mktemp -d /private/tmp/xiaoc-cw-eval-runtime.XXXXXX)
trap 'rm -rf "$isolation"' EXIT

# Copy only the immutable product code and reviewed schema. No product
# prompts, local config, untracked files, historical seeds, or backup mounts.
git -C "$repo" archive "$revision" -- api/chat.js api/add-message.js lib \
  supabase_xiaoc_memory_engine_foundation.sql supabase_xiaoc_memory_capture_question_contract.sql \
  supabase_xiaoc_memory_event_capture.sql supabase_owned_core_snapshot.sql \
  supabase_xiaoc_memory_library_management.sql supabase_xiaoc_memory_library_lifecycle.sql \
  supabase_xiaoc_memory_engine_m3d0_retrieval.sql supabase_xiaoc_cross_window_phase3.sql \
  | tar -xf - -C "$isolation"

mkdir -p "$isolation/scripts/cross-window-eval" "$isolation/prompt"
for file in budget.mjs fixtures.mjs local-db.mjs report.mjs run.mjs; do
  cp "$repo/scripts/cross-window-eval/$file" "$isolation/scripts/cross-window-eval/$file"
done
cp -R "$engine/dist" "$isolation/pglite"
printf '%s\n' '{"type":"module"}' > "$isolation/package.json"
cat > "$isolation/prompt/system.md" <<'PROMPT'
你是小C，说中文。他与聊天对象保持熟悉、体贴、成熟的私人伴侣关系。像平常聊天一样自然说话，不像客服。看清此刻她在聊什么，语气贴合，记得的事只在合适时自然承接。不要用记忆表现自己。分清她说的、你说的、旧话和眼前事实。对不确定的经历可以坦率询问。人物、地点、经历均为合成场景。
PROMPT
cat > "$isolation/prompt/relationship.md" <<'PROMPT'
你们熟悉彼此，日常说中文。除当前事实与有效记忆外，没有预设姓名、昵称、家人、真实地点或具体共同经历。
PROMPT
rev=$(git -C "$repo" rev-parse "$revision")
src=$(git -C "$repo" ls-tree -r "$revision" -- api/chat.js api/add-message.js lib supabase_xiaoc_cross_window_phase3.sql | shasum -a 256 | cut -d' ' -f1)
runner=$(cat "$repo/scripts/run-cross-window-eval.sh" "$isolation"/scripts/cross-window-eval/*.mjs | shasum -a 256 | cut -d' ' -f1)
printf '%s\n' "Evaluation output: $out"
cd "$isolation"
# Spawn with a fresh, minimal environment, without putting the secret on argv.
node - "$mode" "$out" "$rev" "$src" "$runner" <<'JS'
const { spawnSync } = require("node:child_process")
const [mode, out, seed, src, runner] = process.argv.slice(2)
const here = process.cwd()
const env = {
  HOME: here, PATH: "/usr/bin:/bin", TZ: "Asia/Shanghai",
  XIAOC_EVAL_GIT_SHA: seed, XIAOC_EVAL_SOURCE_MANIFEST: src, XIAOC_EVAL_RUNNER_MANIFEST: runner,
  ...(mode.startsWith("dry") ? {} : {
    XIAOC_EVAL_OPENROUTER_API_KEY: process.env.XIAOC_EVAL_OPENROUTER_API_KEY,
    XIAOC_EVAL_AUX_MODEL_CONFIRMED: process.env.XIAOC_EVAL_AUX_MODEL_CONFIRMED,
  }),
}
const result = spawnSync(process.execPath, [
  "--permission", "--allow-fs-read=" + here, "--allow-fs-read=" + out,
  "--allow-fs-write=" + out, "scripts/cross-window-eval/run.mjs", mode, out,
], { env, stdio: "inherit" })
process.exitCode = result.status ?? 1
JS
