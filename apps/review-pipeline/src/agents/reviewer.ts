import { Env, PRContext } from "../../../../shared/types";
import { getScopedTokenFromEnv, getPRFiles, postReviewComments } from "../../../../shared/utils/github";
import { generateJson } from "../lib/llm";
import { ReviewCommentsLLMSchema, DiffAnalysis, ReviewComment } from "../../../../shared/validation";
import { buildValidLineMap, validateComment, verifyCodeToken } from "../lib/diff-hunk";
import { REVIEWER_MODEL } from "../../../../shared/config/models";

export async function runReviewer(env: Env, ctx: PRContext, brief: DiffAnalysis) {
  const token = await getScopedTokenFromEnv(env, ctx.installationId, ctx.repoId);

  const files = await getPRFiles(token, ctx.owner, ctx.repo, ctx.prNumber, ctx.baseSha, ctx.headSha);
  const validLinesMap = buildValidLineMap(files);

  const systemPrompt = `You are an expert code reviewer. Your job is to find real bugs, security issues, and missing error handling. Do NOT comment on style, naming, or formatting. Be specific and actionable. Return a JSON array of objects with: file_path, line, severity (critical|warning|suggestion), category (security|bug|logic|performance|error-handling), comment, confidence (0-1).`;

  const userPrompt = `
Focus areas identified by pre-analysis: ${JSON.stringify(brief.focus_areas)}

Review these file changes:
${JSON.stringify(brief.changed_files, null, 2)}
  `;

  const commentsArray = await generateJson(
    env,
    REVIEWER_MODEL,
    systemPrompt,
    userPrompt,
    ReviewCommentsLLMSchema
  );

  const validComments: ReviewComment[] = [];
  const fallbacks: ReviewComment[] = [];

  for (const comment of commentsArray) {
    if (comment.confidence < 0.7) continue;

    const fileDiff = brief.changed_files.find(f => f.path === comment.file_path)?.diff || "";
    if (!verifyCodeToken(comment, fileDiff)) continue;

    const validated = validateComment(comment, validLinesMap);
    if ("type" in validated && validated.type === "summary_fallback") {
      fallbacks.push(validated.original);
    } else {
      validComments.push(validated as ReviewComment);
    }
  }

  // Filter and cap
  const critical = validComments.filter(c => c.severity === "critical");
  const warnings = validComments.filter(c => c.severity === "warning");
  
  let finalComments = [...critical, ...warnings].slice(0, 8);

  const githubComments = finalComments.map(c => ({
    path: c.file_path,
    line: c.line,
    body: `**[${c.category.toUpperCase()}]** ${c.comment}`
  }));

  let summaryBody = `### AI Code Review Summary\n\n${brief.summary}\n\n**Risk Signals:** ${brief.risk_signals.join(", ")}\n`;
  if (fallbacks.length > 0) {
    summaryBody += `\n**Additional Notes (could not attach to specific lines):**\n`;
    fallbacks.forEach(f => {
      summaryBody += `- \`${f.file_path}\`: ${f.comment}\n`;
    });
  }

  await postReviewComments(
    token,
    ctx.owner,
    ctx.repo,
    ctx.prNumber,
    ctx.headSha,
    summaryBody,
    githubComments
  );

  // Write audit trail
  await env.REVIEW_KV.put(
    `pr-context/${ctx.owner}/${ctx.repo}/${ctx.prNumber}/${ctx.headSha}/review-comments.json`,
    JSON.stringify({ posted: githubComments, fallbacks })
  );
}
