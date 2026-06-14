import { Env, PRContext } from "../../../../shared/types";
import { getPRFiles, getScopedTokenFromEnv } from "../../../../shared/utils/github";
import { generateJson } from "../lib/llm";
import { DiffAnalysis, DiffAnalysisLLMSchema } from "../../../../shared/validation";
import { DIFF_ANALYST_MODEL } from "../../../../shared/config/models";

export async function runDiffAnalyst(env: Env, ctx: PRContext): Promise<DiffAnalysis> {
  const token = await getScopedTokenFromEnv(env, ctx.installationId, ctx.repoId);

  const files = await getPRFiles(token, ctx.owner, ctx.repo, ctx.prNumber, ctx.baseSha, ctx.headSha);
  
  // Load KV index entries for changed files
  const changedFilesWithContext = [];
  for (const file of files) {
    let indexSummary = undefined;
    try {
      const data: any = await env.REVIEW_KV.get(`repo-index/${ctx.owner}/${ctx.repo}/files/${file.filename}.json`, "json");
      if (data) {
        indexSummary = data.summary;
      }
    } catch (e) {
      // Ignore
    }

    changedFilesWithContext.push({
      path: file.filename,
      diff: file.patch || "",
      index_summary: indexSummary
    });
  }

  // TODO: Expand via dep-graph.json

  const systemPrompt = `You are a senior engineer performing pre-review analysis. Given a git diff and repo context, identify what the PR is doing, what risks it introduces, and what areas a reviewer should focus on. Return JSON with: summary (string), risk_signals (string[]), focus_areas (string[]), related_context (array of {path, relationship, invokes?}).`;
  
  const userPrompt = `
PR diffs:
${JSON.stringify(changedFilesWithContext, null, 2)}
  `;

  const llm = await generateJson(
    env,
    DIFF_ANALYST_MODEL,
    systemPrompt,
    userPrompt,
    DiffAnalysisLLMSchema
  );

  const analysis: DiffAnalysis = {
    pr_number: ctx.prNumber,
    head_sha: ctx.headSha,
    summary: llm.summary,
    files_total: files.length,
    files_analyzed: changedFilesWithContext.length,
    truncated: files.length >= 300,
    changed_files: changedFilesWithContext,
    related_context: llm.related_context,
    risk_signals: llm.risk_signals,
    focus_areas: llm.focus_areas,
  };

  // Write to KV
  await env.REVIEW_KV.put(
    `pr-context/${ctx.owner}/${ctx.repo}/${ctx.prNumber}/${ctx.headSha}/diff-analysis.json`,
    JSON.stringify(analysis)
  );

  return analysis;
}
