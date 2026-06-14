import { Env } from "../../../../shared/types";
import { generateJson } from "../lib/llm";
import { getScopedTokenFromEnv } from "../../../../shared/utils/github";
import { z } from "zod";
import { DIFF_ANALYST_MODEL } from "../../../../shared/config/models";

export default {
  async queue(batch: MessageBatch<any>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const { shadowPrefix, filePath, sha, ctx } = msg.body;

        const token = await getScopedTokenFromEnv(env, ctx.installationId, ctx.repoId);

        // Fetch blob content
        const resp = await fetch(
          `https://api.github.com/repos/${ctx.owner}/${ctx.repo}/git/blobs/${sha}`,
          {
            headers: {
              Authorization: `token ${token}`,
              Accept: "application/vnd.github.v3.raw",
              "User-Agent": "Cloudflare-Code-Review-Agent",
            },
          }
        );

        if (!resp.ok) {
          throw new Error(`Failed to fetch blob: ${await resp.text()}`);
        }

        const content = await resp.text();

        // LLM Summary
        const systemPrompt = `You are a code indexing assistant. Summarize the provided file in 1-3 sentences.`;
        const summarySchema = z.object({ summary: z.string() });
        
        let summary = "";
        try {
          const result = await generateJson(
            env,
            DIFF_ANALYST_MODEL,
            systemPrompt,
            `File: ${filePath}\n\n${content.substring(0, 4000)}`, // limit content size
            summarySchema
          );
          summary = result.summary;
        } catch (e) {
          summary = "Failed to generate summary.";
        }

        // Write to KV
        // Using a simple hash for filename
        const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(filePath));
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

        await env.REVIEW_KV.put(
          `${shadowPrefix}/files/${hashHex}.json`,
          JSON.stringify({
            file_path: filePath,
            summary,
            content_hash: sha
          })
        );

        // Notify DO
        const id = env.INDEX_LOCK.idFromName(`${ctx.owner}/${ctx.repo}`);
        const stub = env.INDEX_LOCK.get(id);
        await stub.fetch(`http://do/ack?headSha=${ctx.headSha}`);

        msg.ack();
      } catch (e) {
        console.error("Queue processing error:", e);
        msg.retry();
      }
    }
  }
};
