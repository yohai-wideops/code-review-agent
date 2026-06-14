import { z } from "zod";
import { Env } from "../../../../shared/types";

function aiResponseText(result: unknown): string {
  if (!result || typeof result !== "object") return String(result ?? "");
  const r = result as Record<string, unknown>;
  if (typeof r.response === "string") return r.response;
  if (r.response && typeof r.response === "object") {
    return JSON.stringify(r.response);
  }
  return JSON.stringify(result);
}

function extractJsonPayload(text: string): string {
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const arrayStart = trimmed.indexOf("[");
  const objectStart = trimmed.indexOf("{");

  let start = -1;
  let open = "";
  let close = "";

  if (arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)) {
    start = arrayStart;
    open = "[";
    close = "]";
  } else if (objectStart !== -1) {
    start = objectStart;
    open = "{";
    close = "}";
  } else {
    return trimmed;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth++;
    if (ch === close) {
      depth--;
      if (depth === 0) return trimmed.slice(start, i + 1);
    }
  }

  return trimmed.slice(start);
}

export async function generateJson<T>(
  env: Env,
  model: string,
  system: string,
  user: string,
  schema: z.ZodSchema<T>
): Promise<T> {
  let responseText = "";

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await env.AI.run(model, {
        messages: [
          { role: "system", content: system + "\nReturn ONLY raw valid JSON. No markdown, no backticks." },
          { role: "user", content: user },
        ],
        max_tokens: attempt === 0 ? 2048 : 1024,
        temperature: 0.1,
      });

      responseText = aiResponseText(result).trim();

      // Strip accidental markdown fences
      responseText = responseText.replace(/^```(?:json)?\s*|\s*```$/g, "");

      // Extract JSON object if wrapped in prose
      const match = responseText.match(/\{[\s\S]*\}/) || responseText.match(/\[[\s\S]*\]/);
      if (match) {
        responseText = match[0];
      }

      return schema.parse(JSON.parse(responseText));
    } catch (err) {
      console.error(`Attempt ${attempt + 1} failed:`, err);
      if (attempt === 2) {
        throw new Error(`JSON parse failed after 3 attempts: ${err}\nResponse was: ${responseText}`);
      }
    }
  }
  throw new Error("unreachable");
}
