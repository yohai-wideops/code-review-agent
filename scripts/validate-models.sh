#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8790}"
URL="http://127.0.0.1:${PORT}/"

cd "$ROOT/scripts/validate-models"

echo "Starting remote Workers AI validation on port ${PORT}..."
: > /tmp/validate-models.log
wrangler dev --remote --port "$PORT" > /tmp/validate-models.log 2>&1 &
DEV_PID=$!

cleanup() {
  kill "$DEV_PID" 2>/dev/null || true
}
trap cleanup EXIT

for i in $(seq 1 60); do
  if grep -q "Ready on" /tmp/validate-models.log 2>/dev/null; then
    sleep 2
    break
  fi
  if ! kill -0 "$DEV_PID" 2>/dev/null; then
    echo "wrangler dev exited early:"
    cat /tmp/validate-models.log
    exit 1
  fi
  sleep 2
done

echo "Hitting validation worker (may take ~2 min for qwen 32b)..."
RESPONSE="$(curl -sS "$URL")"
echo "$RESPONSE" | python3 -m json.tool

SUCCESS="$(echo "$RESPONSE" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("success", False))')"
if [ "$SUCCESS" != "True" ]; then
  echo "Model validation FAILED"
  exit 1
fi

echo "All models validated OK"
