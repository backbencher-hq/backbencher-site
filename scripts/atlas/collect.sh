#!/usr/bin/env bash
# scripts/atlas/collect.sh — capture the raw bb responses the atlas is built from.
#
# WHY PER-DIRECTORY
#   `bb_analyze mode=dependencies filePath=src` is bounded: it returns 150 rows
#   however high `limit` is set, and `src` holds 307 analyzable files, so the
#   one-shot call cannot describe the whole tree. Scoping to each immediate
#   subdirectory of `src` returns every file in that subtree with no truncation
#   (checked: 116/116, 82/82, 38/38 …). The responses are collected first and
#   composed second, so a slow directory cannot half-write the dataset.
#
# Output: .atlas-work/deps/<dir>.json and .atlas-work/impact-root.json
set -euo pipefail

BRAIN="${BB_BRAIN_ROOT:-$(cd "$(dirname "$0")/../../.." && pwd)/backbencher-brain}"
OUT="$(cd "$(dirname "$0")/../.." && pwd)/.atlas-work"
ROOT_SYMBOL="${1:-resolveEmbeddingConfig}"

mkdir -p "$OUT/deps"

# The bb CLI resolves the project from the CURRENT DIRECTORY, not from where the
# binary lives, so every call must run inside the product checkout.
cd "$BRAIN"

echo "impact $ROOT_SYMBOL"
node "$BRAIN/bin/bb" tool bb_impact --args "{\"symbol\":\"$ROOT_SYMBOL\"}" > "$OUT/impact-root.json"
echo "  wrote impact-root.json"

for dir in "$BRAIN"/src/*/; do
  rel="src/$(basename "$dir")"
  node "$BRAIN/bin/bb" tool bb_analyze \
    --args "{\"mode\":\"dependencies\",\"filePath\":\"$rel\",\"limit\":2000}" \
    > "$OUT/deps/$(basename "$dir").json"
  echo "  wrote deps/$(basename "$dir").json"
done
