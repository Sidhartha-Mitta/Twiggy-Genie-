import { beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "@twiggy/core";
import { loadConfig } from "../../src/config";
import { decodeId, encodeId, GeminiModelClient, quotaCooldown, resetGeminiCooldowns, setGeminiBackoff, toContents } from "../../src/agent/gemini";

setGeminiBackoff(0);
beforeEach(() => resetGeminiCooldowns());
import type { BetaMessageParam, BetaTool } from "../../src/agent/model";

const tools: BetaTool[] = [
  { name: "search_restaurants", description: "Search", input_schema: { type: "object", properties: { query: { type: "string" } } } },
];

/** A fetch that answers with the given SSE chunks and records the request. */
function fakeFetch(chunks: unknown[], status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status });
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("");
    // Split mid-chunk to exercise buffering across reads.
    const bytes = new TextEncoder().encode(body);
    const mid = Math.floor(bytes.length / 2);
    return new Response(
      new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(bytes.slice(0, mid));
          ctrl.enqueue(bytes.slice(mid));
          ctrl.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("Gemini model client", () => {
  it("streams text, returns tool calls, and maps usage", async () => {
    const { impl, calls } = fakeFetch([
      { candidates: [{ content: { role: "model", parts: [{ text: "thinking…", thought: true }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ text: "Let me " }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ text: "look." }] } }] },
      {
        candidates: [
          {
            content: { role: "model", parts: [{ functionCall: { name: "search_restaurants", args: { query: "biryani" } }, thoughtSignature: "c2ln+/=" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 50, thoughtsTokenCount: 30 },
      },
    ]);
    const client = new GeminiModelClient({ model: "gemini-3.8-flash", effort: "medium", apiKey: "k", fetch: impl });
    const deltas: string[] = [];
    const msg = await client.call({ system: "sys", tools, messages: [{ role: "user", content: "biryani" }], onText: (d) => deltas.push(d) });

    expect(deltas.join("")).toBe("Let me look.");
    expect(msg.stop_reason).toBe("tool_use");
    expect(msg.content[0]).toMatchObject({ type: "text", text: "Let me look." });
    const use = msg.content[1] as { type: string; id: string; name: string; input: unknown };
    expect(use).toMatchObject({ type: "tool_use", name: "search_restaurants", input: { query: "biryani" } });
    expect(use.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeId(use.id).signature).toBe("c2ln+/=");
    expect(msg.usage).toMatchObject({ input_tokens: 600, cache_read_input_tokens: 400, output_tokens: 80 });

    expect(calls[0]!.url).toContain("/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.tools[0].functionDeclarations[0]).toMatchObject({ name: "search_restaurants", parametersJsonSchema: { type: "object" } });
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM" });
  });

  it("sends the signature and function name back on the next request", () => {
    const id = encodeId("call-1", "sig-abc");
    const messages: BetaMessageParam[] = [
      { role: "user", content: "biryani please" },
      { role: "assistant", content: [{ type: "text", text: "Searching." }, { type: "tool_use", id, name: "search_restaurants", input: { query: "biryani" } }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: '{"restaurants":[]}' },
          { type: "text", text: "<context>Local time</context>" },
        ],
      },
      { role: "assistant", content: [{ type: "tool_use", id: encodeId(undefined, undefined), name: "view_cart", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_other", content: "oops", is_error: true }] },
    ];
    const contents = toContents(messages);
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user", "model", "user"]);
    expect(contents[1]!.parts[1]).toEqual({
      functionCall: { name: "search_restaurants", args: { query: "biryani" }, id: "call-1" },
      thoughtSignature: "sig-abc",
    });
    expect(contents[2]!.parts[0]).toEqual({ functionResponse: { name: "search_restaurants", response: { result: { restaurants: [] } }, id: "call-1" } });
    expect(contents[3]!.parts[0]).toEqual({ functionCall: { name: "view_cart", args: {} } });
    expect(contents[4]!.parts[0]!.functionResponse!.response).toEqual({ error: "oops" });
  });

  it("maps safety stops to refusal and cut-offs to max_tokens", async () => {
    const safety = fakeFetch([{ candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] }]);
    const a = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: safety.impl }).call({ system: "", tools, messages: [] });
    expect(a.stop_reason).toBe("refusal");

    const blocked = fakeFetch([{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }]);
    const b = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: blocked.impl }).call({ system: "", tools, messages: [] });
    expect(b.stop_reason).toBe("refusal");

    const cut = fakeFetch([{ candidates: [{ content: { parts: [{ text: "Hal" }] }, finishReason: "MAX_TOKENS" }] }]);
    const c = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: cut.impl }).call({ system: "", tools, messages: [] });
    expect(c.stop_reason).toBe("max_tokens");
  });

  it("reports a missing or rejected key as LLM_NOT_CONFIGURED", async () => {
    const none = new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low" });
    await expect(none.call({ system: "", tools, messages: [] })).rejects.toMatchObject({ code: "LLM_NOT_CONFIGURED" });

    const bad = fakeFetch([], 400);
    const err = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "x", fetch: bad.impl })
      .call({ system: "", tools, messages: [] })
      .catch((e) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe("LLM_NOT_CONFIGURED");
  });

  it("retries an overloaded model, then reports the error", async () => {
    let n = 0;
    const ok = fakeFetch([{ candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }] }]);
    const flaky = (async (url: string, init: RequestInit) =>
      ++n <= 2 ? new Response('{"error":{"message":"high demand"}}', { status: 503 }) : ok.impl(url, init)) as unknown as typeof fetch;
    const msg = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: flaky, retries: 2 }).call({ system: "", tools, messages: [] });
    expect(n).toBe(3);
    expect(msg.content[0]).toMatchObject({ text: "hi" });

    let m = 0;
    const down = (async () => (m++, new Response('{"error":{"message":"high demand"}}', { status: 503 }))) as unknown as typeof fetch;
    const err = await new GeminiModelClient({ model: "gemini-3.6-flash", effort: "low", apiKey: "k", fetch: down, retries: 2 })
      .call({ system: "", tools, messages: [] })
      .catch((e) => e);
    expect(m).toBe(3);
    expect(err.code).toBe("RATE_LIMITED");
  });

  it("falls back to the next model, prices the call by it, and skips the busy one for a while", async () => {
    const urls: string[] = [];
    const ok = fakeFetch([{ candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }] }]);
    const impl = (async (url: string, init: RequestInit) => {
      urls.push(url.replace(/^.*models\/([^:]+):.*$/, "$1"));
      return url.includes("gemini-3.8-flash") ? new Response("{}", { status: 429 }) : ok.impl(url, init);
    }) as unknown as typeof fetch;
    const client = new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: impl, fallbackModels: ["gemini-3.8-flash", "gemini-3.6-flash"] });
    const first = await client.call({ system: "", tools, messages: [] });
    expect(urls).toEqual(["gemini-3.8-flash", "gemini-3.8-flash", "gemini-3.6-flash"]);
    expect(first.model).toBe("gemini-3.6-flash");
    urls.length = 0;
    await client.call({ system: "", tools, messages: [] });
    expect(urls).toEqual(["gemini-3.6-flash"]);
  });

  it("treats a used-up daily quota as final: no retry, skips the model for the given delay, says so", async () => {
    const daily = JSON.stringify({
      error: {
        code: 429,
        message: "You exceeded your current quota",
        details: [
          { violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] },
          { retryDelay: "70972s" },
        ],
      },
    });
    expect(quotaCooldown(429, daily)).toBe(70_972_000);
    expect(quotaCooldown(429, '{"error":{"details":[{"retryDelay":"12s"}]}}')).toBeNull();
    expect(quotaCooldown(503, daily)).toBeNull();

    const urls: string[] = [];
    const ok = fakeFetch([{ candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }] }]);
    const impl = (async (url: string, init: RequestInit) => {
      urls.push(url.replace(/^.*models\/([^:]+):.*$/, "$1"));
      return url.includes("gemini-3.8-flash") ? new Response(daily, { status: 429 }) : ok.impl(url, init);
    }) as unknown as typeof fetch;
    const client = new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: impl, retries: 3, fallbackModels: ["gemini-3.5-flash-lite"] });
    expect((await client.call({ system: "", tools, messages: [] })).model).toBe("gemini-3.5-flash-lite");
    expect(urls).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);

    resetGeminiCooldowns();
    const spent = (async () => new Response(daily, { status: 429 })) as unknown as typeof fetch;
    const err = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: spent, fallbackModels: ["gemini-3.6-flash"] })
      .call({ system: "", tools, messages: [] })
      .catch((e) => e);
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.message).toMatch(/quota is used up/);
  });

  it("does not fall back on a request error", async () => {
    const urls: string[] = [];
    const impl = (async (url: string) => (urls.push(url), new Response('{"error":{"message":"bad schema"}}', { status: 400 }))) as unknown as typeof fetch;
    const err = await new GeminiModelClient({ model: "gemini-3.8-flash", effort: "low", apiKey: "k", fetch: impl, fallbackModels: ["gemini-3.6-flash"] })
      .call({ system: "", tools, messages: [] })
      .catch((e) => e);
    expect(urls).toHaveLength(1);
    expect(err.code).toBe("LLM_ERROR");
  });

  it("omits thinkingLevel for Gemini 2 models", async () => {
    const f = fakeFetch([{ candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }] }]);
    await new GeminiModelClient({ model: "gemini-2.5-flash", effort: "high", apiKey: "k", fetch: f.impl }).call({ system: "", tools, messages: [] });
    expect(JSON.parse(String(f.calls[0]!.init.body)).generationConfig.thinkingConfig).toBeUndefined();
  });
});

describe("Genie provider selection", () => {
  it("defaults to Claude", () => {
    expect(loadConfig({}).genie).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5" });
  });
  it("picks Gemini when only a Gemini key is set", () => {
    expect(loadConfig({ GEMINI_API_KEY: "g" }).genie).toMatchObject({ provider: "google", model: "gemini-3.8-flash", googleApiKey: "g" });
    expect(loadConfig({ GEMINI_API_KEY: "g" }).genie.fallbackModels).toContain("gemini-3.6-flash");
    expect(loadConfig({ GEMINI_API_KEY: "g", GENIE_FALLBACKS: "false" }).genie.fallbackModels).toEqual([]);
    expect(loadConfig({ GEMINI_API_KEY: "g", GENIE_FALLBACK_MODELS: "a, b" }).genie.fallbackModels).toEqual(["a", "b"]);
    expect(loadConfig({ GOOGLE_API_KEY: "g" }).genie).toMatchObject({ provider: "google", googleApiKey: "g" });
  });
  it("keeps Claude when both keys are set, unless told otherwise", () => {
    expect(loadConfig({ GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" }).genie.provider).toBe("anthropic");
    expect(loadConfig({ GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a", GENIE_PROVIDER: "google" }).genie.provider).toBe("google");
    expect(loadConfig({ GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a", GENIE_MODEL: "gemini-4-neon" }).genie).toMatchObject({ provider: "google", model: "gemini-4-neon" });
  });
});
