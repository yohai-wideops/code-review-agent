import { WebhookReceiverEnv, PRContext } from "../../../shared/types";
import { verifySignature, getScopedTokenFromEnv, postCheckRun } from "../../../shared/utils/github";
import { getWebhookSecret } from "../../../shared/utils/github-creds";

export default {
  async fetch(request: Request, env: WebhookReceiverEnv, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const signature = request.headers.get("x-hub-signature-256");
    if (!signature) {
      return new Response("Missing signature", { status: 401 });
    }

    const bodyText = await request.text();
    const webhookSecret = await getWebhookSecret(env);
    const isValid = await verifySignature(webhookSecret, signature, bodyText);
    if (!isValid) {
      return new Response("Invalid signature", { status: 401 });
    }

    const event = request.headers.get("x-github-event");
    const payload: any = JSON.parse(bodyText);

    if (event === "pull_request") {
      const action = payload.action;
      if (!["opened", "synchronize", "ready_for_review"].includes(action)) {
        return new Response("Ignored action", { status: 200 });
      }

      if (payload.pull_request.draft) {
        return new Response("Ignored draft PR", { status: 200 });
      }

      if (payload.pull_request.title.includes("[skip-ai-review]")) {
        return new Response("Ignored due to skip tag", { status: 200 });
      }

      const prCtx: PRContext = {
        owner: payload.repository.owner.login,
        repo: payload.repository.name,
        repoId: payload.repository.id,
        prNumber: payload.pull_request.number,
        headSha: payload.pull_request.head.sha,
        baseSha: payload.pull_request.base.sha,
        installationId: payload.installation.id,
        isFork: payload.pull_request.head.repo.fork,
        labels: payload.pull_request.labels.map((l: any) => l.name),
      };

      // Idempotency check: see if review-comments.json already exists
      try {
        const existing = await env.REVIEW_KV.get(
          `pr-context/${prCtx.owner}/${prCtx.repo}/${prCtx.prNumber}/${prCtx.headSha}/review-comments.json`
        );
        if (existing) {
          return new Response("Already processed", { status: 200 });
        }
      } catch (e) {
        // Ignore errors, proceed
      }

      // Post in_progress check run
      try {
        const token = await getScopedTokenFromEnv(
          env,
          prCtx.installationId,
          payload.repository.id
        );
        await postCheckRun(token, prCtx.owner, prCtx.repo, prCtx.headSha, "in_progress");
      } catch (e) {
        console.error("Failed to post initial check run:", e);
      }

      // Dispatch Workflow
      await env.CODE_REVIEW_WORKFLOW.create({
        id: `${prCtx.owner}-${prCtx.repo}-${prCtx.prNumber}-${prCtx.headSha}`,
        params: prCtx,
      });

      return new Response("Workflow dispatched", { status: 202 });
    }

    return new Response("Event ignored", { status: 200 });
  },
};
