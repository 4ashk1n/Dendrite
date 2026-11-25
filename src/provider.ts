import { setTimeout as delay } from "node:timers/promises";
import type { ErrorCode, Usage } from "./domain.ts";

export type Request = {
  requestId: string;
  model: string;
  mode: "chat";
  instructions?: string;
  purpose?: "concepts" | "summary";
  messages: { role: "user" | "assistant"; content: string }[];
};
export type Model = { id: string; label: string };
export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "complete" }
  | { type: "error"; code: ErrorCode };

export interface Provider {
  id: "mock" | "chatgpt";
  capabilities(): { modelSelection: boolean; effort: boolean; quota: boolean };
  getModels(signal: AbortSignal): Promise<Model[]>;
  stream(request: Request, signal: AbortSignal): AsyncIterable<StreamEvent>;
  dispose(): void;
}

export class ProviderError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

export class MockProvider implements Provider {
  readonly id = "mock";
  constructor(private readonly chunkDelay = 180) {}
  capabilities() { return { modelSelection: false, effort: false, quota: false }; }
  async getModels() { return [{ id: "mock", label: "Mock" }]; }
  dispose() {}

  async *stream(request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const prompt = request.messages.at(-1)?.content;
    if (request.purpose) {
      await delay(this.chunkDelay, undefined, { signal });
      const source = request.messages.slice(0, -1).map(message => message.content).join("\n");
      const words = [...new Set(source.match(/[\p{L}][\p{L}0-9-]{3,}/gu) ?? [])].slice(0, 6);
      yield { type: "delta", text: request.purpose === "concepts"
        ? JSON.stringify(words) : source.slice(0, 500) };
      yield { type: "complete" };
      return;
    }
    const chunks = [
      "**Mock**\n\n", "Text · Текст\n\n", "$E = mc^2$\n\n",
      "```javascript\n", "const example = true;\n", "```\n",
    ];
    for (const [index, chunk] of chunks.entries()) {
      await delay(this.chunkDelay, undefined, { signal });
      if (index === 1 && prompt === "/error") {
        yield { type: "error", code: "provider" };
        return;
      }
      yield { type: "delta", text: chunk };
    }
    yield { type: "usage", usage: { input: 12, output: 24, source: "mock" } };
    yield { type: "complete" };
  }
}
