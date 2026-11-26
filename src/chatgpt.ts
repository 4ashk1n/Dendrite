import { record, validUsage } from "./domain.ts";
import { isEffort, ProviderError } from "./provider.ts";
import type { Model, Provider, Request, StreamEvent } from "./provider.ts";
import { openAiHttp } from "./openai-http.ts";
import type { Http } from "./openai-http.ts";

export const resource = "https://api.openai.com/v1";
export const usageSettings = "https://chatgpt.com/settings/usage";

export function responsesPayload(request: Request) {
  return { model: request.model, ...(request.instructions ? { instructions: request.instructions } : {}),
    ...(request.effort ? { reasoning: { effort: request.effort } } : {}),
    input: request.messages, store: false, stream: true };
}

export function responsesUsage(value: unknown) {
  const usage = record(value);
  const cached = record(usage.input_tokens_details).cached_tokens;
  const reasoning = record(usage.output_tokens_details).reasoning_tokens;
  const counts = { input: usage.input_tokens, output: usage.output_tokens, source: "reported" };
  if (!validUsage(counts)) return;
  return { ...counts,
    ...(typeof cached === "number" && Number.isSafeInteger(cached) && cached >= 0 && cached <= counts.input ? { cached } : {}),
    ...(typeof reasoning === "number" && Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= counts.output ? { reasoning } : {}),
  };
}

export function ensureOk(response: Response) {
  if (response.ok) return;
  void response.body?.cancel().catch(() => undefined);
  if (response.status === 401) throw new ProviderError("auth");
  if (response.status === 403) throw new ProviderError("consent");
  if (response.status === 429) throw new ProviderError("quota");
  throw new ProviderError("provider");
}

export async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      // Keep a trailing CR until the next chunk can distinguish it from CRLF.
      while ((end = buffer.search(/[\n\r]/u)) >= 0) {
        if (buffer[end] === "\r" && end === buffer.length - 1) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (buffer.slice(end, end + 2) === "\r\n" ? 2 : 1));
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line === "data" || line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /u, ""));
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class ChatGptProvider implements Provider {
  readonly id = "chatgpt";
  private readonly lifecycle = new AbortController();

  constructor(
    private readonly accessToken: (signal: AbortSignal) => Promise<string>,
    private readonly http: Http = openAiHttp,
  ) {}

  capabilities() { return { modelSelection: true, effort: true, quota: false }; }
  dispose() { this.lifecycle.abort(); }

  private async fetch(path: string, signal: AbortSignal, body?: string) {
    const scoped = AbortSignal.any([signal, this.lifecycle.signal]);
    const token = await this.accessToken(scoped);
    scoped.throwIfAborted();
    const response = await this.http(resource + path, {
      signal: scoped, body,
      headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    });
    ensureOk(response);
    return response;
  }

  async getModels(signal: AbortSignal): Promise<Model[]> {
    const { models } = record(await (await this.fetch("/models", signal)).json());
    const catalog = Array.isArray(models) ? models.map(record) : [];
    const visible = catalog.flatMap(({ visibility, slug, display_name, supported_reasoning_efforts }): Model[] =>
      visibility === "list" && typeof slug === "string" && slug && typeof display_name === "string"
        ? [{ id: slug, label: display_name, ...(Array.isArray(supported_reasoning_efforts)
          ? { efforts: supported_reasoning_efforts.filter(isEffort) } : /^gpt-6\.(?:1-sol|2-(?:sol|astra))(?:$|-)/u.test(slug)
            ? { efforts: ["low", "medium", "high"] } : {}) }] : []);
    if (!visible.length) throw new ProviderError("provider");
    return visible;
  }

  async *stream(request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const response = await this.fetch("/responses", signal, JSON.stringify(responsesPayload(request)));
    if (!response.body) throw new ProviderError("provider");
    for await (const payload of sse(response.body)) {
      if (payload === "[DONE]") break;
      const event = record(JSON.parse(payload));
      if ((event.type === "response.output_text.delta" || event.type === "response.refusal.delta")
        && typeof event.delta === "string") {
        yield { type: "delta", text: event.delta };
      }
      if (["response.completed", "response.failed", "response.incomplete"].includes(String(event.type))) {
        const usage = responsesUsage(record(event.response).usage);
        if (usage) yield { type: "usage", usage };
      }
      if (["error", "response.failed", "response.incomplete"].includes(String(event.type))) {
        const code = event.code ?? record(record(event.response).error).code;
        yield { type: "error", code: code === "rate_limit_exceeded" || code === "insufficient_quota" ? "quota" : "provider" };
        return;
      }
      if (event.type === "response.completed") {
        yield { type: "complete" };
        return;
      }
    }
    yield { type: "error", code: "provider" };
  }
}
