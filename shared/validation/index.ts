import { z } from "zod";

export const ReviewCommentSchema = z.object({
  file_path: z.string(),
  line: z.number(),
  code_token: z.string().optional(),
  severity: z.enum(["critical", "warning", "suggestion"]),
  category: z.enum(["security", "bug", "logic", "performance", "error-handling"]),
  comment: z.string(),
  confidence: z.number().min(0).max(1)
});

export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

/** Normalize LLM review output (single object or array, alternate field names). */
const ReviewCommentLLMItemSchema = z
  .object({
    file_path: z.string().optional(),
    path: z.string().optional(),
    line: z.number().optional(),
    code_token: z.string().optional(),
    severity: ReviewCommentSchema.shape.severity.optional(),
    category: ReviewCommentSchema.shape.category.optional(),
    comment: z.string(),
    confidence: z.number().min(0).max(1).optional(),
  })
  .transform((item) => ({
    file_path: item.file_path ?? item.path ?? "unknown",
    line: item.line ?? 1,
    code_token: item.code_token,
    severity: item.severity ?? ("warning" as const),
    category: item.category ?? ("logic" as const),
    comment: item.comment,
    confidence: item.confidence ?? 0.8,
  }));

export const ReviewCommentsLLMSchema = z.preprocess(
  (val) => (Array.isArray(val) ? val : val ? [val] : []),
  z.array(ReviewCommentLLMItemSchema)
);

export type ReviewCommentsLLM = z.infer<typeof ReviewCommentsLLMSchema>;

export const DiffAnalysisSchema = z.object({
  pr_number: z.number(),
  head_sha: z.string(),
  summary: z.string(),
  files_total: z.number(),
  files_analyzed: z.number(),
  truncated: z.boolean(),
  changed_files: z.array(z.object({
    path: z.string(),
    diff: z.string(),
    index_summary: z.string().optional()
  })),
  related_context: z.array(z.object({
    path: z.string(),
    relationship: z.string(),
    invokes: z.array(z.string()).optional()
  })),
  risk_signals: z.array(z.string()),
  focus_areas: z.array(z.string())
});

export type DiffAnalysis = z.infer<typeof DiffAnalysisSchema>;

/** Fields the diff-analyst LLM actually returns (metadata merged in code). */
export const DiffAnalysisLLMSchema = z
  .object({
    summary: z.string().optional(),
    pr_description: z.string().optional(),
    related_context: DiffAnalysisSchema.shape.related_context.optional(),
    risk_signals: z.array(z.string()).optional(),
    risks: z.array(z.string()).optional(),
    focus_areas: z.array(z.string()).optional(),
    review_focus: z.array(z.string()).optional(),
  })
  .transform((data) => ({
    summary: data.summary ?? data.pr_description ?? "No summary provided.",
    related_context: data.related_context ?? [],
    risk_signals: data.risk_signals ?? data.risks ?? [],
    focus_areas: data.focus_areas ?? data.review_focus ?? [],
  }));

export type DiffAnalysisLLM = z.infer<typeof DiffAnalysisLLMSchema>;
