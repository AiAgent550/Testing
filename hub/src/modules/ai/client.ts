// Shared Claude client. Every AI feature (tool suggestions, lead triage) goes through structured()
// so they share one model choice, one refusal policy and one way of failing gracefully.
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { Env } from "../../lib/env";

/**
 * Model per job, chosen for cost: the cheapest model that does each job well.
 *   triage       - sorting public comments into leads: Claude Haiku 5.5 (simple classification)
 *   suggestions  - workshop tool suggestions: Claude Sonnet 5.5 (needs real technical judgement)
 *   translate    - translating customer and staff text between English and Polish: Claude Haiku 5.5
 *   invoices     - reading supplier parts invoices (PDF) into lines and prices: Claude Opus 5.5 (money, so accuracy first;
 *                  about 1-2p per invoice at low effort)
 *   writeup      - writing the labour section of an invoice (and translating Polish notes): Claude Opus 5.5
 *   social       - social media captions from a job and its photos: Claude Sonnet 5.5 (good writing and vision, cheap enough per post)
 */
export const AI_MODELS = {
  triage: "claude-haiku-5-5",
  suggestions: "claude-sonnet-5-5",
  translate: "claude-haiku-5-5",
  invoices: "claude-opus-5-5",
  writeup: "claude-opus-5-5",
  social: "claude-sonnet-5-5",
} as const;
export type AiTask = keyof typeof AI_MODELS;

// Server-side refusal fallback is available for Claude Sonnet 5.5 (default form) but not for
// Claude Haiku 5.5; a declined Haiku request returns null and the caller's rules take over.
const SUPPORTS_FALLBACK = new Set<string>([AI_MODELS.suggestions, AI_MODELS.invoices, AI_MODELS.writeup, AI_MODELS.social]);

export const aiAvailable = (env: Env) => !!env.ANTHROPIC_API_KEY;

export interface StructuredRequest<T extends z.ZodType> {
  task: AiTask;
  system: string;
  prompt: string;
  schema: T;
  /** JSON Schema for the same shape, sent as the output format. */
  jsonSchema: Record<string, unknown>;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  /** PDFs to read, sent as base64 document blocks before the prompt. */
  pdfs?: string[];
  /** JPEG photos to look at, base64, sent as image blocks before the prompt. */
  images?: string[];
}

export interface StructuredResult<T> {
  data: T;
  model: string;
}

/**
 * Ask Claude for JSON matching `schema`. Returns null when AI isn't configured, when the
 * request is declined, or when the answer doesn't validate, so callers always have a
 * non-AI fallback path and the Hub keeps working without a key.
 */
export async function structured<T extends z.ZodType>(env: Env, req: StructuredRequest<T>): Promise<StructuredResult<z.infer<T>> | null> {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 60_000 });
  try {
    const model = AI_MODELS[req.task];
    const fallback = SUPPORTS_FALLBACK.has(model)
      ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } // on a policy decline, retry on Anthropic's recommended model
      : {};
    const response = await client.beta.messages.create({
      model,
      max_tokens: req.maxTokens ?? 4000,
      system: req.system,
      messages: [{
        role: "user",
        content: req.pdfs?.length || req.images?.length
          ? [
            ...(req.pdfs ?? []).map(data => ({ type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data } })),
            ...(req.images ?? []).map(data => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } })),
            { type: "text" as const, text: req.prompt },
          ]
          : req.prompt,
      }],
      output_config: {
        effort: req.effort ?? "medium",
        format: { type: "json_schema", schema: req.jsonSchema },
      },
      ...fallback,
    } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);

    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
    const text = response.content.find(b => b.type === "text");
    if (!text || text.type !== "text") return null;
    const parsed = req.schema.safeParse(JSON.parse(text.text));
    if (!parsed.success) return null;
    return { data: parsed.data, model: response.model };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) console.warn("AI rate limited");
    else if (err instanceof Anthropic.AuthenticationError) console.error("AI key rejected");
    else if (err instanceof Anthropic.APIError) console.error(`AI error ${err.status}`);
    else console.error("AI request failed", err);
    return null;
  }
}
