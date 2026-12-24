import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AiError, completeJson, listModels, type AiSettings } from "../extension/src/core/ai/provider.ts";

const KEY = "sk-test-SECRET-do-not-leak";
const anthropic: AiSettings = { provider: "anthropic", apiKey: KEY, model: "claude-opus-5-6" };
const openai: AiSettings = { provider: "openai", apiKey: KEY, model: "gpt-test" };

const Schema = z.object({ city: z.string(), tags: z.array(z.string()) });
const request = { name: "place", schema: Schema, system: "Be exact.", text: "Where?" };
const answer = { city: "London", tags: ["a"] };

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: any;
}

/** A fetch that records each request and answers from a queue of [status, json]. */
function fakeFetch(...replies: [number, unknown][]) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const bodyText = req ? await req.text() : typeof init?.body === "string" ? init.body : "";
    calls.push({
      url: req ? req.url : String(input),
      method: req?.method ?? init?.method ?? "GET",
      headers: new Headers(req?.headers ?? init?.headers),
      body: bodyText ? JSON.parse(bodyText) : undefined,
    });
    const [status, json] = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}

const claudeMessage = (text: string, stop_reason = "end_turn") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-6",
  content: [{ type: "text", text }],
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
});

const openaiReply = (message: object, finish_reason = "stop") => ({ choices: [{ finish_reason, message }] });

describe("Anthropic", () => {
  it("sends the key only to api.anthropic.com and returns the parsed answer", async () => {
    const { fn, calls } = fakeFetch([200, claudeMessage(JSON.stringify(answer))]);
    expect(await completeJson(anthropic, { ...request, pdf: { name: "cv.pdf", base64: "AAAA" } }, fn)).toEqual(answer);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(new URL(call.url).origin).toBe("https://api.anthropic.com");
    expect(call.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(call.body.model).toBe("claude-opus-5-6");
    expect(call.body.system).toBe("Be exact.");
    expect(call.body.fallbacks).toBe("default");
    expect(call.body.output_config.effort).toBe("medium");
    expect(call.body.output_config.format.type).toBe("json_schema");
    expect(call.body.messages[0].content).toEqual([
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "AAAA" } },
      { type: "text", text: "Where?" },
    ]);
  });

  it("asks again once when the output missed the schema", async () => {
    const { fn, calls } = fakeFetch([200, claudeMessage("", "schema_enforcement_failed")], [200, claudeMessage(JSON.stringify(answer))]);
    expect(await completeJson(anthropic, request, fn)).toEqual(answer);
    expect(calls).toHaveLength(2);
  });

  it("gives up after two unusable replies", async () => {
    const { fn, calls } = fakeFetch([200, claudeMessage("", "schema_enforcement_failed")]);
    await expect(completeJson(anthropic, request, fn)).rejects.toThrow(/did not return usable output/);
    expect(calls).toHaveLength(2);
  });

  it("reports a refusal and a cut-off reply without retrying", async () => {
    const refused = fakeFetch([200, claudeMessage("", "refusal")]);
    await expect(completeJson(anthropic, request, refused.fn)).rejects.toThrow("The model declined this request.");
    expect(refused.calls).toHaveLength(1);
    const cut = fakeFetch([200, claudeMessage('{"city":"Lon', "max_tokens")]);
    await expect(completeJson(anthropic, request, cut.fn)).rejects.toThrow(/cut off/);
  });

  it("turns a rejected key into a plain message that does not contain the key", async () => {
    const { fn } = fakeFetch([401, { type: "error", error: { type: "authentication_error", message: `invalid key ${KEY}` } }]);
    const err = await completeJson(anthropic, request, fn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as Error).message).toBe("Anthropic (Claude) rejected the key. Check it in Settings.");
    expect((err as Error).message).not.toContain(KEY);
  });

  it("lists models", async () => {
    const { fn, calls } = fakeFetch([200, { data: [{ id: "claude-opus-5-6", type: "model", display_name: "Opus", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null }]);
    expect(await listModels(anthropic, fn)).toEqual(["claude-opus-5-6"]);
    expect(new URL(calls[0]!.url).pathname).toBe("/v1/models");
  });
});

describe("OpenAI", () => {
  it("sends the key only to api.openai.com, with a strict schema and the PDF as a file part", async () => {
    const { fn, calls } = fakeFetch([200, openaiReply({ content: JSON.stringify(answer), refusal: null })]);
    expect(await completeJson(openai, { ...request, pdf: { name: "cv.pdf", base64: "AAAA" } }, fn)).toEqual(answer);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(call.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call.body.model).toBe("gpt-test");
    expect(call.body.messages[0]).toEqual({ role: "system", content: "Be exact." });
    expect(call.body.messages[1].content).toEqual([
      { type: "file", file: { filename: "cv.pdf", file_data: "data:application/pdf;base64,AAAA" } },
      { type: "text", text: "Where?" },
    ]);
    const format = call.body.response_format;
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.name).toBe("place");
    expect(format.json_schema.strict).toBe(true);
    expect(format.json_schema.schema).toEqual({
      type: "object",
      properties: { city: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
      required: ["city", "tags"],
      additionalProperties: false,
    });
  });

  it("reports a refusal, a cut-off reply, and JSON that does not fit", async () => {
    const run = (reply: unknown) => completeJson(openai, request, fakeFetch([200, reply]).fn);
    await expect(run(openaiReply({ content: null, refusal: "No." }))).rejects.toThrow("The model declined this request.");
    await expect(run(openaiReply({ content: '{"city":"Lon' }, "length"))).rejects.toThrow(/cut off/);
    await expect(run(openaiReply({ content: "not json" }))).rejects.toThrow(/valid JSON/);
    await expect(run(openaiReply({ content: '{"city":5,"tags":[]}' }))).rejects.toThrow(/expected format/);
    await expect(run({ unexpected: true })).rejects.toThrow(/unexpected shape/);
  });

  it("turns HTTP errors into plain messages that do not contain the key", async () => {
    const run = (status: number) => completeJson(openai, request, fakeFetch([status, { error: { message: `bad key ${KEY}` } }]).fn).catch((e: Error) => e.message);
    expect(await run(401)).toBe("OpenAI rejected the key. Check it in Settings.");
    expect(await run(429)).toMatch(/rate limit or out of credit/);
    expect(await run(404)).toMatch(/does not know the model/);
  });

  it("reports a network failure plainly", async () => {
    const failing = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await expect(completeJson(openai, request, failing)).rejects.toThrow("Could not reach OpenAI. Check your connection.");
  });

  it("lists chat models, newest first", async () => {
    const { fn, calls } = fakeFetch([200, { object: "list", data: [
      { id: "gpt-old", created: 1 }, { id: "text-embedding-3", created: 9 }, { id: "gpt-new", created: 5 }, { id: "whisper-1", created: 7 },
    ] }]);
    expect(await listModels(openai, fn)).toEqual(["gpt-new", "gpt-old"]);
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/models");
    expect(calls[0]!.method).toBe("GET");
  });
});
