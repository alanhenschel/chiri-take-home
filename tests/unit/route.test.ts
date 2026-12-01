import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/suggest/route";

const SECRET = "FAKE-test-key-0000";
const validBody = {
  instruction: "Shorten",
  mode: "selection",
  blocks: [
    { id: "b0", markdown: "context", editable: false },
    { id: "b1", markdown: "A very long paragraph.", editable: true },
  ],
};
const goodContent = JSON.stringify({
  summary: "Shortened.",
  edits: [
    { blockId: "b1", op: "replace", markdown: "Short.", reason: "Tighter" },
    { blockId: "b0", op: "replace", markdown: "hack", reason: "not allowed" },
    { blockId: "zz", op: "delete", markdown: "", reason: "unknown" },
  ],
});

const completion = (content: string) =>
  new Response(JSON.stringify({ model: "m/x", choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 2, cost: 0.1 } }), {
    status: 200,
  });
const call = (body: unknown, raw = false, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  POST(
    new Request("http://localhost/api/suggest", {
      method: "POST",
      headers,
      signal,
      body: raw ? (body as string) : JSON.stringify(body),
    }),
  );

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", SECRET);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/suggest", () => {
  it("returns sanitized edits for a valid response and logs usage", async () => {
    fetchMock.mockResolvedValueOnce(completion(goodContent));
    const res = await call(validBody);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.edits).toEqual([{ blockId: "b1", op: "replace", markdown: "Short.", reason: "Tighter" }]);
    expect(json.model).toBe("m/x");
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining("cost_usd=0.1"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const sent = JSON.parse(init.body);
    expect(sent.models).toHaveLength(2);
    expect(sent.response_format.json_schema.strict).toBe(true);
    expect(sent.provider.require_parameters).toBe(true);
    expect(sent.max_tokens).toBe(1500);
  });

  it("retries once on malformed JSON", async () => {
    fetchMock.mockResolvedValueOnce(completion("{oops")).mockResolvedValueOnce(completion(goodContent));
    const res = await call(validBody);
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryMessages = JSON.parse(fetchMock.mock.calls[1][1].body).messages;
    expect(retryMessages.at(-1).content).toContain("invalid");
  });

  it("returns 502 when the output is malformed twice", async () => {
    fetchMock.mockImplementation(async () => completion("{oops"));
    const res = await call(validBody);
    expect(res.status).toBe(502);
    expect((await res.json()).error.code).toBe("ai_invalid_response");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps upstream 429 to 429 without leaking the upstream body", async () => {
    fetchMock.mockResolvedValueOnce(new Response(`quota exceeded for key ${SECRET}`, { status: 429 }));
    const res = await call(validBody);
    expect(res.status).toBe(429);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("rate_limited");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("quota");
  });

  it("maps other upstream failures to 502", async () => {
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect((await call(validBody)).status).toBe(502);
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await call(validBody)).status).toBe(502);
  });

  it("maps a timeout to 504", async () => {
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    vi.useFakeTimers();
    try {
      const pending = call(validBody);
      await vi.advanceTimersByTimeAsync(30_001);
      const res = await pending;
      expect(res.status).toBe(504);
      expect((await res.json()).error.code).toBe("timeout");
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the retry and returns 504 when the shared budget is nearly spent", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(21_000);
        return completion("{oops");
      });
      const res = await call(validBody);
      expect(res.status).toBe(504);
      expect((await res.json()).error.code).toBe("timeout");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects cross-origin requests with 403 and accepts same-origin ones", async () => {
    const res = await call(validBody, false, { origin: "https://evil.example", host: "localhost" });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("invalid_request");
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(completion(goodContent));
    expect((await call(validBody, false, { origin: "http://localhost", host: "localhost" })).status).toBe(200);
  });

  it("rejects an oversized content-length before reading the body", async () => {
    const res = await call(validBody, false, { "content-length": "999999999" });
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an empty 499 when the client aborts", async () => {
    const ctrl = new AbortController();
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    const pending = call(validBody, false, {}, ctrl.signal);
    await new Promise((r) => setTimeout(r, 10));
    ctrl.abort();
    const res = await pending;
    expect(res.status).toBe(499);
    expect(await res.text()).toBe("");
  });

  it("rejects oversized requests with 413 before calling the AI", async () => {
    const big = { ...validBody, blocks: [{ id: "b0", markdown: "x".repeat(40_001), editable: true }] };
    const res = await call(big);
    expect(res.status).toBe(413);
    const docMode = { ...validBody, mode: "document", blocks: [{ id: "b0", markdown: "x".repeat(13_000), editable: true }] };
    expect((await call(docMode)).status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid requests with 400", async () => {
    expect((await call("not json", true)).status).toBe(400);
    expect((await call({ ...validBody, instruction: "" })).status).toBe(400);
    expect((await call({ ...validBody, blocks: [{ id: "b0", markdown: "x", editable: false }] })).status).toBe(400);
    expect((await call({ ...validBody, mode: "insert", insertAfter: "nope" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a generic 500 when the key is missing", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const res = await call(validBody);
    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("OPENROUTER");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends the key anywhere except the Authorization header", async () => {
    fetchMock.mockResolvedValueOnce(completion(goodContent));
    const res = await call(validBody);
    expect(JSON.stringify(await res.json())).not.toContain(SECRET);
    const init = fetchMock.mock.calls[0][1];
    expect(init.body).not.toContain(SECRET);
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
  });
});
