// The only module that talks to a model provider. It turns "this prompt, this
// schema" into validated JSON, for whichever provider the user gave a key for.
//
// The key is sent to the provider's own API host and nowhere else. The hosts
// are fixed here and, as a second line of defence, in the extension's
// content security policy.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export type ProviderId = "anthropic" | "openai";

export interface AiSettings {
  provider: ProviderId;
  apiKey: string;
  model: string;
}

export const PROVIDERS: Record<ProviderId, { label: string; defaultModel: string; keysUrl: string }> = {
  anthropic: { label: "Anthropic (Claude)", defaultModel: "claude-opus-5-6", keysUrl: "https://platform.claude.com/settings/keys" },
  // The model OpenAI's structured-outputs guide recommends for new projects.
  openai: { label: "OpenAI", defaultModel: "gpt-6.3-astra", keysUrl: "https://platform.openai.com/api-keys" },
};

const OPENAI_URL = "https://api.openai.com/v1";

/** A failure worth showing to the user as is. Never contains the key. */
export class AiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiError";
  }
}

export interface JsonRequest<S extends z.ZodType> {
  /** Short identifier for the schema: letters, digits and underscores. */
  name: string;
  schema: S;
  system: string;
  text: string;
  pdf?: { name: string; base64: string };
}

type FetchFn = typeof fetch;

function statusMessage(label: string, status: number, detail: string): string {
  if (status === 401 || status === 403) return `${label} rejected the key. Check it in Settings.`;
  if (status === 429) return `${label} says the key is over its rate limit or out of credit. Try again later.`;
  if (status === 404) return `${label} does not know the model set in Settings.`;
  return `${label} error ${status}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
}

// ---------------------------------------------------------------- Anthropic

function anthropicClient(settings: AiSettings, fetchFn: FetchFn): Anthropic {
  // dangerouslyAllowBrowser: the SDK's guard against shipping a company's key
  // to visitors' browsers. Here the key is the user's own, kept in their own
  // browser, which is the case the option exists for.
  return new Anthropic({ apiKey: settings.apiKey, fetch: fetchFn, dangerouslyAllowBrowser: true });
}

function anthropicError(err: unknown): AiError {
  const label = PROVIDERS.anthropic.label;
  if (err instanceof Anthropic.APIConnectionError) return new AiError(`Could not reach ${label}. Check your connection.`);
  if (err instanceof Anthropic.APIError) return new AiError(statusMessage(label, err.status ?? 0, err.message));
  return new AiError(`${label} request failed.`);
}

async function anthropicJson<S extends z.ZodType>(settings: AiSettings, request: JsonRequest<S>, fetchFn: FetchFn): Promise<z.infer<S>> {
  const client = anthropicClient(settings, fetchFn);
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (request.pdf) {
    content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: request.pdf.base64 } });
  }
  content.push({ type: "text", text: request.text });

  // The helper turns the zod schema into the JSON Schema the API accepts and
  // gives back a parser for the reply. The reply is read by hand, not with
  // messages.parse(), so the stop reason is seen before any JSON is parsed:
  // a refusal or a cut-off reply has no valid JSON to offer.
  const format = betaZodOutputFormat(request.schema);

  let lastStop = "unknown";
  // An output that missed the schema can succeed when sent again.
  for (let attempt = 0; attempt < 2; attempt++) {
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await client.beta.messages.create({
        model: settings.model,
        max_tokens: 16000,
        // If the model declines for policy reasons, the API re-runs the
        // request on its default fallback model inside the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: request.system,
        messages: [{ role: "user", content }],
        output_config: { effort: "medium", format: { type: format.type, schema: format.schema } },
      });
    } catch (err) {
      throw anthropicError(err);
    }
    lastStop = message.stop_reason ?? "unknown";
    if (lastStop === "refusal") throw new AiError("The model declined this request.");
    if (lastStop === "max_tokens") throw new AiError("The model's reply was cut off before it finished.");
    if (lastStop !== "end_turn") continue;
    const text = message.content.find((block) => block.type === "text")?.text ?? "";
    try {
      return format.parse(text) as z.infer<S>;
    } catch {
      lastStop = "unreadable";
    }
  }
  throw new AiError(`The model did not return usable output (${lastStop}).`);
}

async function anthropicModels(settings: AiSettings, fetchFn: FetchFn): Promise<string[]> {
  try {
    const ids: string[] = [];
    for await (const model of anthropicClient(settings, fetchFn).models.list()) ids.push(model.id);
    return ids;
  } catch (err) {
    throw anthropicError(err);
  }
}

// ------------------------------------------------------------------- OpenAI

async function openaiFetch(settings: AiSettings, path: string, body: unknown, fetchFn: FetchFn): Promise<unknown> {
  const label = PROVIDERS.openai.label;
  let response: Response;
  try {
    response = await fetchFn(`${OPENAI_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new AiError(`Could not reach ${label}. Check your connection.`);
  }
  const json = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok) throw new AiError(statusMessage(label, response.status, json?.error?.message ?? ""));
  if (json === null) throw new AiError(`${label} sent a reply that could not be read.`);
  return json;
}

const OpenAiReply = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
      }),
    )
    .min(1),
});

async function openaiJson<S extends z.ZodType>(settings: AiSettings, request: JsonRequest<S>, fetchFn: FetchFn): Promise<z.infer<S>> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(request.schema) as Record<string, unknown>;
  const userContent: unknown[] = [];
  if (request.pdf) {
    userContent.push({
      type: "file",
      file: { filename: request.pdf.name, file_data: `data:application/pdf;base64,${request.pdf.base64}` },
    });
  }
  userContent.push({ type: "text", text: request.text });

  const json = await openaiFetch(
    settings,
    "/chat/completions",
    {
      model: settings.model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: userContent },
      ],
      response_format: { type: "json_schema", json_schema: { name: request.name, strict: true, schema } },
    },
    fetchFn,
  );

  const reply = OpenAiReply.safeParse(json);
  if (!reply.success) throw new AiError("OpenAI sent a reply in an unexpected shape.");
  const choice = reply.data.choices[0]!;
  if (choice.message.refusal) throw new AiError("The model declined this request.");
  if (choice.finish_reason === "length") throw new AiError("The model's reply was cut off before it finished.");
  if (choice.finish_reason === "content_filter") throw new AiError("OpenAI's content filter blocked the reply.");

  // Strict mode should guarantee the shape; check anyway before trusting it.
  let parsed: unknown;
  try {
    parsed = JSON.parse(choice.message.content ?? "");
  } catch {
    throw new AiError("The model did not return valid JSON.");
  }
  const checked = request.schema.safeParse(parsed);
  if (!checked.success) throw new AiError("The model's reply did not match the expected format.");
  return checked.data;
}

/** Model IDs that are plainly not text chat models, to keep the list short. */
const NOT_CHAT = /embed|whisper|tts|audio|image|dall-e|moderation|realtime|transcribe|sora|search|codex|computer/i;

async function openaiModels(settings: AiSettings, fetchFn: FetchFn): Promise<string[]> {
  const json = await openaiFetch(settings, "/models", undefined, fetchFn);
  const list = z.object({ data: z.array(z.object({ id: z.string(), created: z.number().nullish() })) }).safeParse(json);
  if (!list.success) throw new AiError("OpenAI sent a reply in an unexpected shape.");
  return list.data.data
    .filter((m) => !NOT_CHAT.test(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map((m) => m.id);
}

// ------------------------------------------------------------------- Public

/** Asks the model for JSON matching the schema. Throws AiError with a message fit to show. */
export function completeJson<S extends z.ZodType>(settings: AiSettings, request: JsonRequest<S>, fetchFn: FetchFn = fetch): Promise<z.infer<S>> {
  return settings.provider === "anthropic" ? anthropicJson(settings, request, fetchFn) : openaiJson(settings, request, fetchFn);
}

/** Lists the models the key can use. Free, and doubles as the key check. */
export function listModels(settings: AiSettings, fetchFn: FetchFn = fetch): Promise<string[]> {
  return settings.provider === "anthropic" ? anthropicModels(settings, fetchFn) : openaiModels(settings, fetchFn);
}
