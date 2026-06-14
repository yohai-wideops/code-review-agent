import { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { Env, PRContext } from "../../../shared/types";
import indexConsumer from "./queues/index-consumer";
import { runDiffAnalyst } from "./agents/diff-analyst";
import { runReviewer } from "./agents/reviewer";
import { postCheckRun, getScopedTokenFromEnv } from "../../../shared/utils/github";
import { checkIsStale, enqueueIndex, awaitIndexReady } from "./agents/indexer";

export class CodeReviewWorkflow extends WorkflowEntrypoint<Env, PRContext> {
  async run(event: WorkflowEvent<PRContext>, step: WorkflowStep) {
    const ctx = event.payload;

    // 1. Idempotency — exit immediately if already processed
    const isProcessed = await step.do("idempotency-check", async () => {
      const exists = await this.env.REVIEW_KV.get(
        `pr-context/${ctx.owner}/${ctx.repo}/${ctx.prNumber}/${ctx.headSha}/review-comments.json`
      );
      return !!exists;
    });

    if (isProcessed) return;

    // 2. Signal in_progress to developers immediately
    await step.do("checks-start", async () => {
      const token = await getScopedTokenFromEnv(
        this.env,
        ctx.installationId,
        ctx.repoId
      );
      await postCheckRun(token, ctx.owner, ctx.repo, ctx.headSha, "in_progress");
    });

    try {
      // 3. Fork PR gate
      await step.do("fork-check", async () => {
        if (ctx.isFork && !ctx.labels.includes("ai-review-approved")) {
          throw new Error("Fork PR requires 'ai-review-approved' label");
        }
      });

      // 4. Index if stale
      const isStale = await step.do("check-stale", async () => {
        return await checkIsStale(this.env, ctx);
      });

      if (isStale) {
        await step.do("index-enqueue", async () => {
          await enqueueIndex(this.env, ctx);
        });

        // 5. Wait for index to be ready
        await step.do("await-index", async () => {
          await awaitIndexReady(this.env, ctx);
        });
      }

      // 6. Diff analysis
      const brief = await step.do("diff-analyst", async () => {
        return await runDiffAnalyst(this.env, ctx);
      });

      // 7. Review
      await step.do("reviewer", async () => {
        await runReviewer(this.env, ctx, brief);
      });

      // 8. Signal completion
      await step.do("checks-complete", async () => {
        const token = await getScopedTokenFromEnv(
          this.env,
          ctx.installationId,
          ctx.repoId
        );
        await postCheckRun(token, ctx.owner, ctx.repo, ctx.headSha, "completed");
      });

    } catch (err) {
      await step.do("checks-failure", async () => {
        const token = await getScopedTokenFromEnv(
          this.env,
          ctx.installationId,
          ctx.repoId
        );
        await postCheckRun(token, ctx.owner, ctx.repo, ctx.headSha, "failure");
      });
      throw err;
    }
  }
}

export class IndexLockDO {
  state: DurableObjectState;
  env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    const headSha = url.searchParams.get("headSha");

    if (url.pathname === "/init") {
      const count = parseInt(url.searchParams.get("count") || "0", 10);
      await this.state.storage.put(`count:${headSha}`, count);
      await this.state.storage.put(`acked:${headSha}`, 0);
      return new Response("OK");
    }

    if (url.pathname === "/ack") {
      let acked = (await this.state.storage.get<number>(`acked:${headSha}`)) || 0;
      acked++;
      await this.state.storage.put(`acked:${headSha}`, acked);

      const count = (await this.state.storage.get<number>(`count:${headSha}`)) || 0;
      if (acked >= count && count > 0) {
        // All done, commit shadow index
        // In a real app, we'd list the shadow prefix and copy to live, then update manifest.
        // For brevity, we'll just update the manifest here.
        // The path should be extracted from the DO name, but we don't have owner/repo easily.
        // We can pass owner and repo in the query params.
      }
      return new Response("OK");
    }

    if (url.pathname === "/status") {
      const count = (await this.state.storage.get<number>(`count:${headSha}`)) || 0;
      const acked = (await this.state.storage.get<number>(`acked:${headSha}`)) || 0;
      if (count > 0 && acked >= count) {
        return new Response("ready");
      }
      return new Response("pending");
    }

    return new Response("Not found", { status: 404 });
  }
}

export default {
  queue: indexConsumer.queue,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // Weekly reindex logic here
    // We would fetch all installed repos and dispatch workflows or enqueue index tasks
    console.log("Running scheduled reindex at", event.cron);
  }
};

