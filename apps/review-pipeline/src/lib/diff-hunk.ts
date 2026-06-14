import { PRFile } from "../../../../shared/utils/github";
import { ReviewComment } from "../../../../shared/validation";

export type SummaryFallback = { type: "summary_fallback"; original: ReviewComment };

export function buildValidLineMap(files: PRFile[]): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const file of files) {
    const validLines = new Set<number>();
    let currentLine = 0;
    for (const line of file.patch?.split("\n") ?? []) {
      if (line.startsWith("@@")) {
        const match = line.match(/@@ -\d+(?:,\d+)? \+(\d+)/);
        if (match) {
          currentLine = parseInt(match[1]) - 1;
        }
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
    if (Math.abs(nearest - comment.line) <= 5) {
      return { ...comment, line: nearest };
    }
  }

  // Escalate to PR summary
  return { type: "summary_fallback", original: comment };
}

export function verifyCodeToken(comment: ReviewComment, diffContent: string): boolean {
  if (!comment.code_token) return true;
  return diffContent.includes(comment.code_token);
}
