#!/usr/bin/env bash
# Verifies the RediSearch-backed semantic cache against a running stack on Redis Stack:
#  1. the API reports semanticCacheMode=redisearch
#  2. a paraphrased question (not an exact-cache match) is served as a semantic hit
set -euo pipefail
API=${API:-http://localhost:4000}
DIR="$(cd "$(dirname "$0")/.." && pwd)"

TOKEN=$(curl -sf -XPOST "$API/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"sem$(date +%s)@example.com\",\"password\":\"password123\"}" | jq -r .accessToken)
AUTH="authorization: Bearer $TOKEN"

MODE=$(curl -sf "$API/query/usage" -H "$AUTH" | jq -r .semanticCacheMode)
echo "semanticCacheMode=$MODE"
test "$MODE" = "redisearch"

curl -sf -XPOST "$API/documents" -H "$AUTH" -F files=@"$DIR/samples/orion-architecture.pdf" > /dev/null
for _ in $(seq 1 60); do
  STATUS=$(curl -sf "$API/documents" -H "$AUTH" | jq -r '.[0].status')
  [ "$STATUS" = "ready" ] && break
  [ "$STATUS" = "failed" ] && { echo "ingestion failed"; exit 1; }
  sleep 1
done
test "$STATUS" = "ready"

cache_of() {
  # Read the whole stream first: cutting it short with grep -m1 makes curl exit 23 under pipefail.
  local body
  body=$(curl -sN -XPOST "$API/query/stream" -H "$AUTH" -H 'content-type: application/json' \
    -d "{\"question\":\"$1\"}")
  grep '^data: {"cache"' <<<"$body" | head -n1 | sed 's/^data: //' | jq -r '.cache + " " + ((.similarity // "") | tostring)'
}
FIRST=$(cache_of "who leads the Orion platform team")
SECOND=$(cache_of "who is leading the orion platform team")
echo "first:  $FIRST"
echo "second: $SECOND"
[[ "$FIRST" == miss* ]]
[[ "$SECOND" == semantic* ]]
echo "Semantic cache (RediSearch) OK"
