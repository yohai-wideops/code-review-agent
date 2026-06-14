import {
  DIFF_ANALYST_MODEL,
  REVIEWER_MODEL,
} from "../../shared/config/models";

interface Env {
  AI: Ai;
}

function extractJsonObject(text: string): string {
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const start = trimmed.indexOf("{");
  if (start === -1) throw new Error(`no JSON object in: ${trimmed.slice(0, 200)}`);
  let depth = 0;
  for (let i = start; i < trimmed.length; i++) {
    if (trimmed[i] === "{") depth++;
    if (trimmed[i] === "}") {
      depth--;
      if (depth === 0) return trimmed.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced JSON in: ${trimmed.slice(0, 200)}`);
}

function aiText(result: unknown): string {
  if (!result || typeof result !== "object") return String(result ?? "");
  const r = result as Record<string, unknown>;
  if (typeof r.response === "string") return r.response;
  if (r.response && typeof r.response === "object") {
    return JSON.stringify(r.response);
  }
  return JSON.stringify(result);
}

async function testRawModel(env: Env, model: string) {
  const result = await env.AI.run(model, {
    messages: [{ role: "user", content: "Reply with exactly: OK" }],
    max_tokens: 16,
    temperature: 0,
  });
  const text = aiText(result).trim();
  if (!text) throw new Error(`empty response from ${model}`);
  return { model, response: text.slice(0, 80) };
}

async function testLlamaJsonSummary(env: Env) {
  const result = await env.AI.run(DIFF_ANALYST_MODEL, {
    messages: [
      {
        role: "system",
        content:
          "Summarize code files. Return ONLY raw JSON like {\"summary\":\"...\"}. No markdown.",
      },
      {
        role: "user",
        content: "File: src/math.ts\n\nexport const add = (a: number, b: number) => a + b;",
      },
    ],
    max_tokens: 256,
    temperature: 0.1,
  });
  const text = aiText(result);
  const parsed = JSON.parse(extractJsonObject(text)) as { summary?: string };
  if (!parsed.summary) throw new Error("missing summary field");
  return {
    model: DIFF_ANALYST_MODEL,
    task: "indexer-summary",
    summary: parsed.summary,
  };
}

async function testQwenReviewJson(env: Env) {
  const result = await env.AI.run(REVIEWER_MODEL, {
    messages: [
      {
        role: "system",
        content:
          'Find bugs. Return ONLY a JSON array like [{"file_path":"src/x.ts","line":1,"severity":"critical","category":"bug","comment":"...","confidence":0.9}]. No markdown.',
      },
      {
        role: "user",
        content:
          "Diff adds: const x = null; console.log(x.length); in src/foo.ts line 2. Return one comment.",
      },
    ],
    max_tokens: 512,
    temperature: 0.1,
  });
  const text = aiText(result).trim();
  const jsonText = text.startsWith("[")
    ? text.replace(/^```(?:json)?\s*|\s*```$/g, "")
    : extractJsonObject(text);
  const parsed = JSON.parse(jsonText) as unknown[];
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("expected non-empty comment array");
  }
  return {
    model: REVIEWER_MODEL,
    task: "review-comments",
    count: parsed.length,
    sample: parsed[0],
  };
}

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const results: Record<string, unknown> = {};

    try {
      results.rawLlama = await testRawModel(env, DIFF_ANALYST_MODEL);
      results.rawQwen = await testRawModel(env, REVIEWER_MODEL);
      results.indexer = await testLlamaJsonSummary(env);
      results.reviewer = await testQwenReviewJson(env);

      return Response.json({
        success: true,
        elapsed_ms: Date.now() - started,
        results,
      });
    } catch (err) {
      return Response.json(
        {
          success: false,
          elapsed_ms: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
          results,
        },
        { status: 500 }
      );
    }
  },
};
