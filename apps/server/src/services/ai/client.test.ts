import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, type Connection } from "./client.js";

type Sent = Record<string, unknown>;

/** A fake /chat/completions server that only accepts one output-limit parameter. */
function server(accepts: "max_tokens" | "max_completion_tokens") {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Sent;
      sent.push(body);
      const other = accepts === "max_tokens" ? "max_completion_tokens" : "max_tokens";
      if (other in body) {
        const error = { message: `Unsupported parameter: '${other}' is not supported with this model. Use '${accepts}' instead.` };
        return new Response(JSON.stringify({ error }), { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "Hi" }, finish_reason: "stop" }] }), { status: 200 });
    }),
  );
  return sent;
}

const conn = (baseUrl: string, model: string): Connection => ({ provider: "openai", apiKey: "k", baseUrl, model });
const req = { system: "Be brief.", messages: [{ role: "user" as const, content: "Hello" }], maxTokens: 500 };

afterEach(() => vi.unstubAllGlobals());

describe("OpenAI-compatible output limit", () => {
  it("sends max_completion_tokens to OpenAI, with room for reasoning", async () => {
    const sent = server("max_completion_tokens");
    expect((await complete(req, conn("https://api.openai.com/v1", "gpt-a"))).text).toBe("Hi");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.max_completion_tokens).toBeGreaterThan(500);
    expect(sent[0]).not.toHaveProperty("max_tokens");
  });

  it("sends max_tokens to other servers", async () => {
    const sent = server("max_tokens");
    await complete(req, conn("http://localhost:11434/v1", "llama"));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.max_tokens).toBe(500);
  });

  it("switches when a server asks for the other parameter, and remembers it", async () => {
    const sent = server("max_completion_tokens");
    const c = conn("https://proxy.example.com/v1", "gpt-b");
    expect((await complete(req, c)).text).toBe("Hi");
    expect(sent.map((s) => "max_tokens" in s)).toEqual([true, false]);
    await complete(req, c);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toHaveProperty("max_completion_tokens");
  });

  it("still falls back from structured output after switching", async () => {
    const sent = server("max_completion_tokens");
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model." } }), { status: 400 }));
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ error: { message: "response_format json_schema is not supported" } }), { status: 400 }));
    const r = await complete({ ...req, schema: { type: "object" } }, conn("https://other.example.com/v1", "m"));
    expect(r.text).toBe("Hi");
    expect(sent.at(-1)).not.toHaveProperty("response_format");
    expect(sent.at(-1)).toHaveProperty("max_completion_tokens");
  });
});
