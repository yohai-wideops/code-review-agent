export interface PRContext {
  owner: string;
  repo: string;
  repoId: number;
  prNumber: number;
  headSha: string;
  baseSha: string;
  installationId: number;
  isFork: boolean;
  labels: string[];
}

export interface RepoContext {
  owner: string;
  repo: string;
  sha: string;
  installationId: number;
  token?: string;
  tsconfigAliases?: Record<string, string>;
}

/** GitHub App ID from Secrets Store; private key from Worker secret (PEM > 1KB). */
export interface GitHubAppEnv {
  GITHUB_APP_ID: SecretsStoreSecret;
  GITHUB_APP_PRIVATE_KEY: string;
}

/** review-pipeline Worker + Workflow + Queue env. */
export interface Env extends GitHubAppEnv {
  CODE_REVIEW_WORKFLOW: Workflow;
  REVIEW_KV: KVNamespace;
  INDEX_QUEUE: Queue;
  AI: Ai;
  INDEX_LOCK: DurableObjectNamespace;
}

/** webhook-receiver Worker env. */
export interface WebhookReceiverEnv extends GitHubAppEnv {
  CODE_REVIEW_WORKFLOW: Workflow;
  REVIEW_KV: KVNamespace;
  GITHUB_WEBHOOK_SECRET: SecretsStoreSecret;
}
