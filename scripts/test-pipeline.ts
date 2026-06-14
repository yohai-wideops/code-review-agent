import { generateJson } from "../apps/review-pipeline/src/lib/llm";
import { ReviewCommentSchema, DiffAnalysisSchema } from "../shared/validation";
import { z } from "zod";

async function run() {
  console.log("Starting model validation sprint...");
  // We will test llama-3.1-8b and deepseek-coder-6.7b on real diffs.
  console.log("Validation sprint harness ready.");
}

run().catch(console.error);
