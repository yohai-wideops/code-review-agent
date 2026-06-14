# AI Code Review System — Implementation Plan v2

3-agent pipeline on Cloudflare. GitHub App webhook triggers everything. R2 stores index + PR context. Workers AI runs all LLM calls.

**Stack:** Webhook → Worker → Workflows → Queues → R2 + Workers AI → GitHub API + Checks API

No GitHub Actions. No GCS. No GCP.

---

## What Changed From v1

| Area | v1 | v2 |
|------|----|----|
| Stale detection | O(n) R2 content_hash reads | Single `tree_sha` comparison via Git Trees API |
| Cold index ingestion | Tarball buffered in memory | Streaming decompression, file-by-file flush to R2 |
| Workflow step design | Loop files inside step | Step enqueues batches; queue consumers do the work |
| Token scope | Org-wide installation token | Scoped to single repo via `repository_ids` |
| Developer visibility | Silent failures | GitHub Checks API status on every state transition |
| WASM dep parsing | tree-sitter bundled in Worker | R2-hosted dynamic load + tsconfig alias resolution |
| AI validation | Week 4 concern | Week 1 gate — nothing else proceeds until models pass |
| Fork PRs | Flagged, not implemented | Explicit approval gate before any processing |
| Idempotency | Week 3 addition | Day 1 requirement, keyed on `head_sha` |

---

## Architecture

```
GitHub (PR opened / sync / push to main)
        │
        │  HTTPS POST + HMAC
        ▼
Cloudflare Worker  /github        ← ultra-thin: HMAC verify + dispatch only
        │
        └── start Workflow
                ├── POST GitHub Checks API (status: in_progress)
                ├── Agent 1 Indexer (if stale)
                │     └── enqueue file batches → Queue consumers → R2
                ├── Agent 2 Diff Analyst
                ├── Agent 3 Reviewer
                └── POST GitHub Checks API (status: completed / failed)
```

```mermaid
flowchart TD
  gh[GitHub PR or push event] --> wh[Worker /github\nHMAC only]
  wh --> checks_start[Checks API: in_progress]
  wh --> wf[Workflow CodeReviewPipeline]

  wf --> idem{head_sha\nalready processed?}
  idem -->|yes| skip[exit early]
  idem -->|no| fork_check{fork PR?}
  fork_check -->|yes| approval[require maintainer\napproval label]
  fork_check -->|no| stale

  stale{tree_sha\nstale?}
  stale -->|yes| q[Queue file batches\n50 files each]
  q --> idx[Agent1 Indexer consumers]
  idx --> shadow[R2 shadow-head_sha/]
  shadow --> manifest_swap[atomic manifest pointer swap]
  stale -->|no| a2
  manifest_swap --> a2

  a2[Agent2 DiffAnalyst] --> truncation{diff > 300 files\nor 20k lines?}
  truncation -->|yes| files_api[paginate PR Files API]
  truncation -->|no| compare_api[GET /compare]
  files_api --> r2ctx[R2 pr-context/]
  compare_api --> r2ctx
  r2ctx --> a3[Agent3 Reviewer]

  a3 --> hunk_filter[strict diff-hunk\nline validation]
  hunk_filter --> verify_pass[verification pass:\ncode snippet exists in diff?]
  verify_pass --> cap[cap at 8, prioritize critical\nlist filtered in summary]
  cap --> comments[GitHub inline comments]
  comments --> checks_done[Checks API: completed]
```

| Concern | Solution |
|---------|----------|
| Trigger | GitHub App webhook (install once per org) |
| Git data | GitHub REST API (no `git clone`) |
| Storage | R2 native binding |
| LLM | Workers AI `env.AI` binding |
| Scheduled reindex | CF Cron Trigger |
| Secrets | CF Secrets (GitHub App creds only) |
| Developer visibility | GitHub Checks API on every state transition |
| Idempotency | Keyed on `head_sha`, checked before any work |

---

## Project Layout

Decoupled into two Workers to protect the GitHub handshake timeout (10s).

```
code_review/
├── apps/
│   ├── webhook-receiver/           # Ultra-thin ingress only
│   │   ├── src/
│   │   │   └── index.ts            # HMAC verify + idempotency check + Workflow dispatch
│   │   └── wrangler.jsonc
│   │
│   └── review-pipeline/            # All heavy lifting
│       ├── src/
│       │   ├── index.ts            # WorkflowEntrypoint + Queue consumers
│       │   ├── workflows/
│       │   │   └── code-review.ts
│       │   ├── agents/
│       │   │   ├── indexer.ts
│       │   │   ├── diff-analyst.ts
│       │   │   └── reviewer.ts
│       │   ├── queues/
│       │   │   └── index-consumer.ts
│       │   └── lib/
│       │       ├── r2.ts
│       │       ├── github.ts       # includes diff truncation handling
│       │       ├── llm.ts          # self-healing JSON wrapper
│       │       ├── diff-hunk.ts    # line validation utility
│       │       └── parsers.ts      # tsconfig alias resolution
│       └── wrangler.jsonc
│
├── shared/
│   ├── types/
│   ├── validation/                 # Zod schemas
│   └── utils/
│
├── prompts/
│   ├── indexer_system.txt
│   ├── diff_analyst_system.txt
│   └── reviewer_system.txt         # includes few-shot examples
│
├── scripts/
│   └── test-pipeline.ts            # local Node/Bun harness, no CF deps
├── config/ai-review.yml
└── README.md
```

---

## R2 Bucket Structure

```
code-review/
├── repo-index/{owner}/{repo}/
│   ├── manifest.json               # contains active_tree_sha pointer
│   ├── files/{sha256_of_filepath}.json
│   ├── dep-graph.json
│   └── shadow-{head_sha}/          # in-flight index writes go here first
│       ├── files/
│       └── dep-graph.json
│
├── pr-context/{owner}/{repo}/{pr_number}/{head_sha}/
│   ├── diff-analysis.json
│   └── review-comments.json
│
└── assets/
    └── parsers/                    # WASM tree-sitter binaries, loaded dynamically
        ├── typescript.wasm
        ├── python.wasm
        └── ...
```

### Manifest (`manifest.json`)

```json
{
  "active_tree_sha": "a3f9c12...",
  "last_indexed_at": "2024-01-15T10:00:00Z",
  "total_files_indexed": 142,
  "index_version": "2"
}
```

Stale detection is a single string comparison: `manifest.active_tree_sha !== current_tree_sha`. No per-file R2 reads.

### Per-file index (`files/{hash}.json`)

```json
{
  "file_path": "src/auth/token.ts",
  "language": "typescript",
  "summary": "Handles JWT generation and validation.",
  "exports": ["generateToken", "validateToken"],
  "imports": ["src/config/secrets.ts"],
  "resolved_imports": ["src/config/secrets.ts"],
  "last_indexed_tree_sha": "a3f9c12",
  "content_hash": "sha256:abc123..."
}
```

`resolved_imports` are path-alias-resolved via tsconfig.json at index time — no LLM involved.

---

## GitHub App

| Setting | Value |
|---------|-------|
| Webhook events | `pull_request` (opened, synchronize, ready_for_review), `push` |
| Permissions | Contents: Read, Pull requests: Read & Write, Checks: Write, Metadata: Read |
| Webhook URL | `https://code-review.<domain>/github` |

### Installation Token Scoping

Every token is scoped to the single triggering repo. Never mint org-wide tokens.

```typescript
// lib/github.ts
async function getScopedToken(installationId: number, repoId: number): Promise<string> {
  const resp = await fetch(
    `https://api.github.com/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${getJWT(env)}`, ... },
      body: JSON.stringify({ repository_ids: [repoId] }),  // scoped — not org-wide
    }
  );
  return (await resp.json()).token;
}
```

### Webhook Filters (webhook-receiver)

- Skip draft PRs
- Skip `[skip-ai-review]` in PR title
- Skip bot-authored PRs
- Fork PRs: require maintainer approval label before any processing
- **Idempotency check first**: if R2 key `pr-context/{owner}/{repo}/{pr}/{head_sha}/review-comments.json` exists, return 200 immediately

### GitHub API Usage

| Need | Endpoint | Notes |
|------|----------|-------|
| Stale check | `GET /repos/{repo}/git/trees/{sha}?recursive=1` | Returns flat file list + blob sha per file |
| PR diff (normal) | `GET /repos/{repo}/compare/{base}...{head}` | Use when files ≤ 300 and lines ≤ 20k |
| PR diff (large) | `GET /repos/{repo}/pulls/{pr}/files` (paginated) | Fallback when compare truncates |
| File content | `GET /repos/{repo}/contents/{path}?ref={sha}` | |
| Cold full index | `GET /repos/{repo}/tarball/{ref}` streamed | Never buffer — stream to R2 |
| Incremental index | Trees + Blobs API on `push` | |
| Post comments | `POST /repos/{repo}/pulls/{pr}/reviews` | Single review, multiple inline |
| Status updates | `POST /repos/{repo}/check-runs` | in_progress, completed, failure |

---

## GitHub Checks API Integration

Every PR gets a Check Run posted at workflow start. Developers never see a silent hang.

```typescript
// lib/github.ts
export async function postCheckRun(env: Env, ctx: PRContext, status: CheckStatus) {
  const body =
    status === "in_progress"
      ? { name: "AI Code Review", head_sha: ctx.headSha, status: "in_progress" }
      : status === "completed"
      ? { name: "AI Code Review", head_sha: ctx.headSha, status: "completed",
          conclusion: "neutral", completed_at: new Date().toISOString() }
      : { name: "AI Code Review", head_sha: ctx.headSha, status: "completed",
          conclusion: "failure", output: { title: "Review pipeline failed",
          summary: "Check Worker logs for details." } };

  await fetch(`https://api.github.com/repos/${ctx.owner}/${ctx.repo}/check-runs`, {
    method: "POST",
    headers: { Authorization: `token ${ctx.token}`, ... },
    body: JSON.stringify(body),
  });
}
```

States posted: `in_progress` (workflow start) → `completed` (review posted) or `failure` (any unrecoverable error).

---

## Agent 1: Indexer

Build/update repo index in R2. **Not on PR critical path** — runs on `push` to main, Cron, or when PR detects stale manifest.

### Stale Detection (single API call)

```typescript
// lib/github.ts
async function getTreeSha(owner: string, repo: string, sha: string): Promise<TreeEntry[]> {
  const resp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`
  );
  return (await resp.json()).tree; // [{ path, sha, type }, ...]
}

async function isStale(env: Env, owner: string, repo: string, currentSha: string): Promise<boolean> {
  const manifest = await getManifest(env, owner, repo);
  return !manifest || manifest.active_tree_sha !== currentSha;
}
```

### Cold Index: Streaming Tarball

Never buffer the tarball. Stream → decompress → parse → write to R2 shadow prefix.

```typescript
// agents/indexer.ts
async function coldIndex(env: Env, ctx: RepoContext) {
  const response = await fetch(
    `https://api.github.com/repos/${ctx.owner}/${ctx.repo}/tarball/${ctx.sha}`,
    { headers: { Authorization: `token ${ctx.token}` } }
  );

  const shadowPrefix = `repo-index/${ctx.owner}/${ctx.repo}/shadow-${ctx.sha}`;
  const fileList: string[] = [];

  // Stream decompress — never buffer full tarball in memory
  await streamingTarExtract(response.body, async (filePath, fileStream) => {
    if (shouldSkip(filePath)) return;
    const content = await streamToString(fileStream);
    fileList.push(filePath);
    // Push to queue for AI summarization — don't block here
    await env.INDEX_QUEUE.send({ shadowPrefix, filePath, content, ctx });
  });

  // Queue consumers write file objects and dep-graph to shadow prefix.
  // Manifest pointer swap happens only after queue drains (tracked via DO counter).
}
```

### Queue Consumer (index-consumer.ts)

```typescript
// queues/index-consumer.ts  — max_concurrency matches Workers AI tier
export default {
  async queue(batch: MessageBatch, env: Env) {
    for (const msg of batch.messages) {
      const { shadowPrefix, filePath, content, ctx } = msg.body;
      const parsed = parseImportsExports(content, filePath, ctx.tsconfigAliases);
      const summary = await generateSummary(env, filePath, content);
      await env.REVIEW_BUCKET.put(
        `${shadowPrefix}/files/${sha256(filePath)}.json`,
        JSON.stringify({ file_path: filePath, ...parsed, summary })
      );
      msg.ack();
    }
  }
};
```

### tsconfig Alias Resolution

```typescript
// lib/parsers.ts
export function resolveImports(
  rawImports: string[],
  aliases: Record<string, string>  // parsed from tsconfig.json paths at index start
): string[] {
  return rawImports.map(imp => {
    for (const [alias, target] of Object.entries(aliases)) {
      if (imp.startsWith(alias)) return imp.replace(alias, target);
    }
    return imp;
  });
}
```

### Atomic Manifest Swap

```typescript
// Only called after Durable Object confirms all queue messages ACKed
async function commitShadowIndex(env: Env, owner: string, repo: string, headSha: string) {
  const shadowPrefix = `repo-index/${owner}/${repo}/shadow-${headSha}`;
  // Copy shadow files to live prefix, then update manifest atomically
  await copyR2Prefix(env, shadowPrefix, `repo-index/${owner}/${repo}`);
  await env.REVIEW_BUCKET.put(
    `repo-index/${owner}/${repo}/manifest.json`,
    JSON.stringify({ active_tree_sha: headSha, last_indexed_at: new Date().toISOString() })
  );
}
```

### WASM Parser Loading

```typescript
// lib/parsers.ts
const wasmCache: Record<string, WebAssembly.Module> = {};  // globalThis cache

async function getParser(env: Env, language: string): Promise<WebAssembly.Module> {
  if (wasmCache[language]) return wasmCache[language];
  const obj = await env.REVIEW_BUCKET.get(`assets/parsers/${language}.wasm`);
  const module = await WebAssembly.compile(await obj.arrayBuffer());
  wasmCache[language] = module;
  return module;
}
```

---

## Agent 2: Diff Analyst

PR diff + R2 index → structured review brief.

### Diff Truncation Handling

```typescript
// lib/github.ts
export async function getPRFiles(env: Env, ctx: PRContext): Promise<PRFile[]> {
  // Try compare endpoint first
  const compareResp = await githubFetch(
    `/repos/${ctx.owner}/${ctx.repo}/compare/${ctx.baseSha}...${ctx.headSha}`
  );
  const data = await compareResp.json();

  // Detect truncation — compare silently caps at 300 files / 20k lines
  if (data.files?.length >= 300 || data.status === "ahead") {
    // Fallback: paginate PR Files API
    return paginatePRFiles(ctx);
  }
  return data.files;
}

async function paginatePRFiles(ctx: PRContext): Promise<PRFile[]> {
  const files: PRFile[] = [];
  let page = 1;
  while (true) {
    const resp = await githubFetch(
      `/repos/${ctx.owner}/${ctx.repo}/pulls/${ctx.prNumber}/files?per_page=100&page=${page}`
    );
    const batch = await resp.json();
    if (!batch.length) break;
    files.push(...batch);
    page++;
  }
  return files;
}
```

### Output (`diff-analysis.json`)

```json
{
  "pr_number": 412,
  "head_sha": "b7e2a91",
  "summary": "Refactors JWT validation for refresh tokens.",
  "files_total": 8,
  "files_analyzed": 8,
  "truncated": false,
  "changed_files": [
    { "path": "src/auth/token.ts", "diff": "...", "index_summary": "..." }
  ],
  "related_context": [
    { "path": "src/middleware/auth.ts", "relationship": "imports token.ts", "invokes": ["validateToken"] }
  ],
  "risk_signals": ["auth flow modified"],
  "focus_areas": ["Token expiry in validateToken", "Refresh token error propagation"]
}
```

`invokes` is populated from the dep-graph (AST-verified call sites), not just import presence.

---

## Agent 3: Reviewer

Brief → inline GitHub comments.

### Diff-Hunk Line Validation

```typescript
// lib/diff-hunk.ts
export function buildValidLineMap(files: PRFile[]): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const file of files) {
    const validLines = new Set<number>();
    let currentLine = 0;
    for (const line of file.patch?.split("\n") ?? []) {
      if (line.startsWith("@@")) {
        const match = line.match(/@@ -\d+(?:,\d+)? \+(\d+)/);
        if (match) currentLine = parseInt(match[1]) - 1;
      } else if (line.startsWith("+")) {
        currentLine++;
        validLines.add(currentLine);
      } else if (!line.startsWith("-")) {
        currentLine++;
      }
    }
    map.set(file.filename, validLines);
  }
  return map;
}

export function validateComment(
  comment: ReviewComment,
  validLines: Map<string, Set<number>>
): ReviewComment | SummaryFallback {
  const lines = validLines.get(comment.file_path);
  if (lines?.has(comment.line)) return comment;

  // Find nearest valid line in same file
  if (lines?.size) {
    const nearest = [...lines].reduce((a, b) =>
      Math.abs(a - comment.line) < Math.abs(b - comment.line) ? a : b
    );
    if (Math.abs(nearest - comment.line) <= 5) return { ...comment, line: nearest };
  }

  // Escalate to PR summary
  return { type: "summary_fallback", original: comment };
}
```

### Verification Pass

```typescript
// agents/reviewer.ts
function verifyComment(comment: ReviewComment, diffContent: string): boolean {
  // Model must include the specific code token it's commenting on
  if (!comment.code_token) return true; // no token to verify, keep
  return diffContent.includes(comment.code_token);
}
```

The reviewer prompt requests a `code_token` field: the specific identifier or expression being referenced. Comments whose `code_token` doesn't appear in the diff are dropped before posting.

### Comment Schema

```json
{
  "file_path": "src/auth/token.ts",
  "line": 42,
  "code_token": "validateToken",
  "severity": "critical",
  "category": "security",
  "comment": "validateToken does not verify signature algorithm. Allowlist alg: ['RS256'].",
  "confidence": 0.9
}
```

`confidence` < 0.7 is dropped before the 8-comment cap is applied. Anything filtered (by confidence, line validation, or cap) is listed in the PR summary comment so nothing disappears silently.

### Reviewer Steps

1. Read `diff-analysis.json` from R2.
2. One Workers AI call (batched files). If diff > ~2,000 lines, chunk by file and merge results.
3. Validate each comment: confidence threshold → line-in-hunk → code_token verification.
4. Apply 8-comment cap, prioritize `critical`. Log everything filtered.
5. `POST /repos/{repo}/pulls/{pr}/reviews` — single review, multiple inline comments.
6. One PR summary comment including: overall assessment + any filtered comments listed briefly.
7. Write `review-comments.json` audit trail.
8. Update GitHub Checks API: `completed`.

---

## LLM Self-Healing JSON Wrapper

```typescript
// lib/llm.ts
export async function generateJson<T>(
  env: Env, model: string, system: string, user: string, schema: ZodSchema<T>
): Promise<T> {
  let responseText = "";

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await env.AI.run(model, {
        messages: [
          { role: "system", content: system + "\nReturn ONLY raw valid JSON. No markdown, no backticks." },
          { role: "user", content: user },
        ],
        max_tokens: attempt === 0 ? 2048 : 1024,  // smaller on retry
        temperature: 0.1,
      });

      responseText = result.response.trim();

      // Strip accidental markdown fences
      responseText = responseText.replace(/^```(?:json)?\s*|\s*```$/g, "");

      // Extract JSON object if wrapped in prose
      const match = responseText.match(/\{[\s\S]*\}/);
      if (match) responseText = match[0];

      return schema.parse(JSON.parse(responseText));
    } catch (err) {
      if (attempt === 2) throw new Error(`JSON parse failed after 3 attempts: ${err}`);
    }
  }
  throw new Error("unreachable");
}
```

---

## Workers AI

| Agent | Model | `max_tokens` | Notes |
|-------|-------|--------------|-------|
| Indexer | `@cf/meta/llama-3.1-8b-instruct` | 512 | Summaries only, short output |
| Diff Analyst | `@cf/meta/llama-3.1-8b-instruct` | 2048 | |
| Reviewer | `@cf/deepseek-ai/deepseek-coder-6.7b-instruct` | 4096 | Escalate to llama-70b if quality insufficient |

Model quality is validated in Week 1 before any pipeline work proceeds. If 8B models cannot reliably produce the required JSON schema on real diffs, the architecture pivots to 70B for the Reviewer before week 2 begins.

```yaml
# config/ai-review.yml
models:
  indexer: "@cf/meta/llama-3.1-8b-instruct"
  diff_analyst: "@cf/meta/llama-3.1-8b-instruct"
  reviewer: "@cf/deepseek-ai/deepseek-coder-6.7b-instruct"

exclude_paths:
  - "migrations/"
  - "*.generated.*"

security_sensitive_paths:
  - "src/auth/"
  - "src/middleware/"

min_severity: warning
min_confidence: 0.7
max_comments_per_pr: 8
```

---

## Cloudflare Products

| Component | Product |
|-----------|---------|
| Webhook ingress | Worker (webhook-receiver — thin) |
| Orchestration | Workflows (review-pipeline) |
| Indexer batching | Queues (max_concurrency = Workers AI tier limit) |
| Storage | R2 |
| Index locking + queue drain tracking | Durable Object (per repo) |
| LLM | Workers AI |
| Scheduled reindex | Cron Trigger |
| Developer visibility | GitHub Checks API |

---

## Workflow

```typescript
// workflows/code-review.ts
export class CodeReviewWorkflow extends WorkflowEntrypoint {
  async run(event: WorkflowEvent, step: WorkflowStep) {
    const ctx = event.payload as PRContext;

    // 1. Idempotency — exit immediately if already processed
    await step.do("idempotency-check", async () => {
      const exists = await env.REVIEW_BUCKET.head(
        `pr-context/${ctx.owner}/${ctx.repo}/${ctx.prNumber}/${ctx.headSha}/review-comments.json`
      );
      if (exists) throw new WorkflowEarlyExit("already processed");
    });

    // 2. Signal in_progress to developers immediately
    await step.do("checks-start", () => postCheckRun(env, ctx, "in_progress"));

    try {
      // 3. Fork PR gate
      await step.do("fork-check", () => assertNotUnapprovedFork(env, ctx));

      // 4. Index if stale (enqueues work — does not block on completion)
      await step.do("index-if-stale", () => indexer.maybeEnqueue(ctx));

      // 5. Wait for index to be ready (DO signals completion)
      await step.do("await-index", () => indexer.awaitReady(ctx));

      // 6. Diff analysis
      const brief = await step.do("diff-analyst", () => diffAnalyst.run(ctx));

      // 7. Review
      await step.do("reviewer", () => reviewer.run(ctx, brief));

      // 8. Signal completion
      await step.do("checks-complete", () => postCheckRun(env, ctx, "completed"));

    } catch (err) {
      await postCheckRun(env, ctx, "failure");
      throw err;
    }
  }
}
```

---

## Security

| Risk | Mitigation |
|------|------------|
| Webhook spoofing | Verify `X-Hub-Signature-256` in thin ingress worker |
| R2 exposure | No public access; binding only |
| Code leaving infra | Workers AI runs on CF GPUs |
| Secrets in prompts | Redact before `env.AI.run()` |
| Fork PRs | Require maintainer approval label; gate is in Workflow, not just a skip |
| PR code execution | Never run PR code — read-only API only |
| Token scope creep | `repository_ids` scoped token per request — never org-wide |
| SSRF blast radius | Scoped tokens limit exposure to single repo |

---

## Local Development & Testing

### Local Mock Harness

```typescript
// scripts/test-pipeline.ts — runs under Node.js or Bun, no CF runtime needed
const mockEnv = {
  REVIEW_BUCKET: new LocalR2(".local_storage/"),   // filesystem-backed R2 shim
  AI: new OllamaProxy("llama3.1:8b"),              // local Ollama or CF API key
  INDEX_QUEUE: new LocalQueue(),
};

await runFullPipeline(mockEnv, {
  owner: "myorg", repo: "myrepo",
  prNumber: 42, headSha: "abc123", baseSha: "def456",
  installationId: 12345,
});
```

### Staging Environment

```bash
wrangler deploy --env staging   # isolated bucket, no production repo access
wrangler dev --remote           # for Workers AI binding (no local AI inference)
```

---

## Cost (~20 engineers, ~80 PRs/mo)

| Component | Est. /mo |
|-----------|----------|
| Workers + Workflows + Queues | $10–30 |
| R2 (~5 GB) | $1–5 |
| Workers AI | $10–40 |
| **Total** | **~$20–75** |

Skip draft PRs and idempotency checks together prevent 2–3× cost inflation from retries and WIP pushes.

---

## Implementation Phases

### Week 1 — Foundation + AI Model Validation Gate

**This week is a hard gate. Nothing in week 2 starts until models pass.**

- GitHub App setup: permissions include Checks: Write
- Thin `webhook-receiver` Worker: HMAC verification, idempotency check, Workflow dispatch
- GitHub Checks API integration: post `in_progress` / `completed` / `failure` on every PR
- Scoped installation token implementation
- **Model validation sprint:** test `llama-3.1-8b` and `deepseek-coder-6.7b` against 5–10 real diffs
  - Can they produce the required JSON schema reliably?
  - What is the real false positive rate on style vs. substantive issues?
  - Decision point: if quality is insufficient, pivot Reviewer to `llama-3.1-70b` before writing any pipeline code

### Week 2 — Agents 2 + 3 (PR Critical Path)

- Agent 2: diff truncation handling (compare → paginate fallback), R2 pr-context writes
- Agent 3: diff-hunk line validation utility, code_token verification pass, confidence filtering, 8-cap with summary fallback list
- Full Workflow orchestration with error handling and Checks API state machine
- Idempotency keyed on `head_sha`
- Fork PR approval gate

### Week 3 — Agent 1 (Indexer)

- Streaming tarball cold index (never buffer)
- Git Trees API stale detection (`tree_sha` comparison)
- Queue-chunked file batches (step enqueues, consumers write to R2)
- tsconfig alias resolution at index start
- R2-hosted WASM dynamic loading + globalThis cache
- Atomic shadow-prefix commit pattern
- Durable Object per repo: write locking + queue drain counter

### Week 4 — Hardening

- Rate limit handling: Queues `max_concurrency` aligned to Workers AI tier
- Cron Trigger weekly reindex (`0 2 * * 1`)
- Reviewer prompt tuning with few-shot examples from real codebase
- Monitor false positive rate; escalate Reviewer model if needed
- Load test: simulate 5 simultaneous large PRs
- Staging → production cutover

---

## Risks

| Risk | Mitigation |
|------|------------|
| 8B model quality insufficient | Week 1 validation gate; escalation path to 70B defined before pipeline build |
| GitHub API rate limits | Scoped tokens (5k req/hr); tarball for cold index; Queues backoff on 403 |
| Workers AI throttling | Queue `max_concurrency` matches tier allocation; no unbounded `Promise.all` |
| JSON parse failures | Self-healing wrapper: strip fences → regex extract → retry (max 3); Zod validation |
| Diff truncation silent failures | Explicit truncation detection; PR Files API fallback; `truncated` flag in brief |
| Partial index corruption | Atomic shadow-prefix + manifest pointer swap; DO write lock |
| Worker memory (tarball) | Streaming decompression; never buffer full response |
| Line number hallucinations | diff-hunk map validation; code_token verification; summary fallback |
| Silent pipeline failures | GitHub Checks API on every state; failure conclusion posted on any uncaught error |
| Token scope creep | `repository_ids` scoped per request |
| Fork PR prompt injection | Maintainer approval gate before any AI processing |
