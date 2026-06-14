#!/usr/bin/env bash
set -euo pipefail

# Account: NFR-IL-WideOps
ACCOUNT_ID="21c009be8de76118e559e13c6ecbcfbc"
STORE_ID="708a4e4d2a1e496eae7bf5222b87676b" # default_secrets_store
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT"

if ! wrangler whoami >/dev/null 2>&1; then
  echo "Not logged in. Run: wrangler login"
  exit 1
fi

export CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID"

echo "==> Ensuring KV namespace code-review"
KV_ID=$(wrangler kv namespace list | grep '"title": "code-review"' | grep -o '"id": "[^"]*"' | cut -d'"' -f4 | head -1 || true)
if [ -z "$KV_ID" ]; then
  OUTPUT=$(wrangler kv namespace create "code-review")
  KV_ID=$(echo "$OUTPUT" | grep -o 'id = "[^"]*"' | cut -d'"' -f2 || true)
fi
echo "KV Namespace ID: $KV_ID"

patch_kv_id() {
  local file="$1"
  sed -i "s/<KV_NAMESPACE_ID>/$KV_ID/g" "$file"
}

patch_kv_id "$ROOT/apps/webhook-receiver/wrangler.jsonc"
patch_kv_id "$ROOT/apps/review-pipeline/wrangler.jsonc"

echo "==> Ensuring queue index-queue"
wrangler queues create index-queue 2>/dev/null || true

echo "==> Checking Secrets Store secrets"
for secret in github-app-id github-app-private-key github-webhook-secret; do
  if ! wrangler secrets-store secret list "$STORE_ID" --remote 2>/dev/null | grep -q "$secret"; then
    echo "Missing secret: $secret"
    echo "Create: wrangler secrets-store secret create $STORE_ID --name $secret --scopes workers --remote"
    exit 1
  fi
done

echo "==> Deploy review-pipeline (workflow + queue + DO)"
cd "$ROOT/apps/review-pipeline"
wrangler deploy

echo "==> Deploy webhook-receiver"
cd "$ROOT/apps/webhook-receiver"
wrangler deploy

echo "Done."
echo "Set GitHub App private key on both workers (PEM too large for Secrets Store):"
echo "  wrangler secret put GITHUB_APP_PRIVATE_KEY < ../../ai-code-review-cloudflare.2026-06-11.private-key.pem"
echo "Update App ID + webhook secret in Secrets Store if still placeholders:"
echo "  wrangler secrets-store secret update $STORE_ID --secret-id <id> --remote"
