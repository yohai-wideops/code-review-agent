import { GitHubAppEnv, WebhookReceiverEnv } from "../types";

export interface GitHubAppCredentials {
  appId: string;
  privateKey: string;
}

export async function getGitHubAppCredentials(env: GitHubAppEnv): Promise<GitHubAppCredentials> {
  const appId = await env.GITHUB_APP_ID.get();
  return { appId, privateKey: env.GITHUB_APP_PRIVATE_KEY };
}

export async function getWebhookSecret(
  env: Pick<WebhookReceiverEnv, "GITHUB_WEBHOOK_SECRET">
): Promise<string> {
  return env.GITHUB_WEBHOOK_SECRET.get();
}
