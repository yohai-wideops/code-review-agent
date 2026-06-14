## [2026-06-14]
- **[Created]** `.gitignore`: Ignore secrets, dependencies, Wrangler artifacts, and local temp files.
- **[Created]** `scripts/validate-models/worker.ts`, `scripts/validate-models.sh`: Remote Workers AI model smoke test.
- **[Modified]** `apps/review-pipeline/src/lib/llm.ts`: Handle object `response` from Workers AI (not just string).
- **[Modified]** `shared/validation/index.ts`, `apps/review-pipeline/src/agents/reviewer.ts`: Normalize single-object LLM review output to comment array.
- **[Modified]** `apps/review-pipeline/wrangler.jsonc`, `apps/webhook-receiver/wrangler.jsonc`: Enable Worker observability (`observability.enabled: true`).
- **[Created]** `shared/config/models.ts`: Centralized Workers AI model IDs.
- **[Modified]** `apps/review-pipeline/src/agents/diff-analyst.ts`: `@cf/meta/llama-3.1-8b-instruct-fast` (deprecated model replaced).
- **[Modified]** `apps/review-pipeline/src/agents/reviewer.ts`: `@cf/qwen/qwen2.5-coder-32b-instruct` (deprecated deepseek replaced).
- **[Modified]** `apps/review-pipeline/src/queues/index-consumer.ts`: Same fast llama model for indexing.

## [2026-06-11]
- **[Modified]** `shared/types/index.ts`: `GITHUB_APP_PRIVATE_KEY` now Worker secret (`string`), not Secrets Store.
- **[Modified]** `shared/utils/github-creds.ts`: Read private key from env directly.
- **[Modified]** `shared/utils/github.ts`: PEM parser supports PKCS#1 `RSA PRIVATE KEY` format.
- **[Modified]** `apps/*/wrangler.jsonc`: Removed `GITHUB_APP_PRIVATE_KEY` from Secrets Store bindings.
- **[Modified]** `scripts/deploy.sh`: Document Worker secret for private key.
- **[Deployed]** Both workers redeployed; `GITHUB_APP_PRIVATE_KEY` set via `wrangler secret put`.

## [2026-06-11]
- **[Modified]** `shared/types/index.ts`: Replaced `R2Bucket` with `KVNamespace` for `REVIEW_KV`.
- **[Modified]** `apps/*/wrangler.jsonc`: Replaced `r2_buckets` with `kv_namespaces`.
- **[Modified]** `apps/webhook-receiver/src/index.ts`: Swapped `REVIEW_BUCKET.head()` for `REVIEW_KV.get()`.
- **[Modified]** `apps/review-pipeline/src/index.ts`: Swapped `REVIEW_BUCKET.head()` for `REVIEW_KV.get()`.
- **[Modified]** `apps/review-pipeline/src/agents/*.ts`: Swapped R2 `get`/`put` for KV `get(..., "json")`/`put`.
- **[Modified]** `apps/review-pipeline/src/queues/index-consumer.ts`: Swapped R2 `put` for KV `put`.
- **[Modified]** `scripts/deploy.sh`: Replaced R2 creation with KV namespace creation and dynamic ID patching.
- **[Deployed]** Successfully deployed `review-pipeline` and `webhook-receiver` to Cloudflare account `21c009be8de76118e559e13c6ecbcfbc`.
- **[Modified]** `apps/review-pipeline/wrangler.jsonc`: Set `account_id` for deploy target.
- **[Created]** `scripts/deploy.sh`: Deploy script (R2, queue, secrets store, both workers).
- **[Created]** `shared/utils/github-creds.ts`: Secrets Store helpers for GitHub App creds + webhook secret.
- **[Modified]** `shared/types/index.ts`: Split `GitHubAppEnv` / `WebhookReceiverEnv`; bindings now `SecretsStoreSecret`.
- **[Modified]** `shared/utils/github.ts`: Added `getScopedTokenFromEnv()` async wrapper.
- **[Modified]** `apps/webhook-receiver/src/index.ts`: Fetch webhook secret + app creds from Secrets Store.
- **[Modified]** `apps/webhook-receiver/wrangler.jsonc`: Added `secrets_store_secrets` bindings (3 secrets).
- **[Modified]** `apps/review-pipeline/wrangler.jsonc`: Added `secrets_store_secrets` bindings (2 secrets).
- **[Modified]** `apps/review-pipeline/src/index.ts`: Use `getScopedTokenFromEnv`.
- **[Modified]** `apps/review-pipeline/src/agents/*.ts`: Use `getScopedTokenFromEnv`.
- **[Modified]** `apps/review-pipeline/src/queues/index-consumer.ts`: Use `getScopedTokenFromEnv`.
- **[Created]** `apps/webhook-receiver/src/index.ts`: Initialized webhook receiver with HMAC verification and workflow dispatch.
- **[Created]** `apps/webhook-receiver/wrangler.jsonc`: Configured webhook receiver worker.
- **[Created]** `apps/review-pipeline/src/index.ts`: Initialized review pipeline workflow and IndexLockDO.
- **[Created]** `apps/review-pipeline/wrangler.jsonc`: Configured review pipeline worker, queues, and DO.
- **[Created]** `apps/review-pipeline/src/agents/indexer.ts`: Implemented stale detection and queue enqueuing.
- **[Created]** `apps/review-pipeline/src/agents/diff-analyst.ts`: Implemented diff fetching and pre-review analysis.
- **[Created]** `apps/review-pipeline/src/agents/reviewer.ts`: Implemented core review logic and comment posting.
- **[Created]** `apps/review-pipeline/src/lib/llm.ts`: Added self-healing JSON wrapper for Workers AI.
- **[Created]** `apps/review-pipeline/src/lib/diff-hunk.ts`: Added diff-hunk line validation.
- **[Created]** `apps/review-pipeline/src/queues/index-consumer.ts`: Implemented queue consumer for file indexing.
- **[Created]** `shared/types/index.ts`: Defined PRContext and Env interfaces.
- **[Created]** `shared/validation/index.ts`: Defined Zod schemas for LLM outputs.
- **[Created]** `shared/utils/github.ts`: Added GitHub API utilities (tokens, checks, comments).
- **[Created]** `scripts/test-pipeline.ts`: Added model validation sprint harness.
- **[Created]** `tsconfig.json`: Configured root TypeScript settings.
- **[Created]** `package.json`: Initialized npm workspaces.
- **[Modified]** `.cursor/plans/ai_code_review_architecture_f8f94192.plan.md`: Marked all execution plan tasks as completed.

## [2026-06-10]
- **[Modified]** `code_review/IMPLEMENTATION_PLAN.md`: Updated to v2 — dual Workers, Checks API, Queues, tree_sha stale detection, Week 1 model gate.
- **[Created]** `code_review/IMPLEMENTATION_PLAN.md`: Full Cloudflare AI code review plan (webhook, Workflows, R2, Workers AI).
