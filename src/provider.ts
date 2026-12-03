import { setTimeout as delay } from "node:timers/promises";
import type { ErrorCode, ProviderId, Usage } from "./domain.ts";
import type { MemorySuggestion } from "./memory.ts";
import type { QuotaSnapshot, UsagePurpose } from "./usage.ts";

export const effortLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = typeof effortLevels[number];
export const isEffort = (value: unknown): value is Effort => effortLevels.some(effort => effort === value);
export type CodexPermission = "read-only" | "workspace-write" | "project-write";
export function codexCanWrite(permission: unknown): permission is "workspace-write" | "project-write" {
  return permission === "workspace-write" || permission === "project-write";
}

export type Request = {
  requestId: string;
  model: string;
  effort?: Effort;
  permission?: CodexPermission;
  autoProjectMemory?: boolean;
  projectTags?: string[];
  agentMemory?: boolean;
  agentMemoryPath?: string;
  mode: "chat";
  instructions?: string;
  purpose?: Exclude<UsagePurpose, "chat">;
  messages: { role: "user" | "assistant"; content: string }[];
};
export type Model = { id: string; label: string; description?: string; efforts?: Effort[] };
export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "project-memory"; suggestion: MemorySuggestion }
  | { type: "complete" }
  | { type: "error"; code: ErrorCode };

export interface Provider {
  id: ProviderId;
  capabilities(): { modelSelection: boolean; effort: boolean; quota: boolean };
  getModels(signal: AbortSignal): Promise<Model[]>;
  getQuota?(signal: AbortSignal): Promise<QuotaSnapshot>;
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
  constructor(private readonly chunkDelay = 180, private readonly now = Date.now) {}
  capabilities() { return { modelSelection: false, effort: false, quota: true }; }
  async getModels() { return [{ id: "mock", label: "Mock" }]; }
  dispose() {}

  async getQuota(signal: AbortSignal): Promise<QuotaSnapshot> {
    signal.throwIfAborted();
    const updatedAt = this.now();
    const day = 24 * 60 * 60 * 1000;
    const windows = [5 * day / 24, 7 * day].map((durationMs, index) => ({
      id: String(index), durationMs, remaining: index ? 74 : 28, total: index ? 100 : 40,
      resetsAt: (Math.floor(updatedAt / durationMs) + 1) * durationMs, unit: "requests" as const,
    }));
    return { state: "available", source: "mock", updatedAt, windows };
  }

  async *stream(request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const prompt = request.messages.at(-1)?.content;
    if (request.purpose) {
      await delay(this.chunkDelay, undefined, { signal });
      const source = request.purpose === "rewrite" ? prompt ?? ""
        : request.messages.slice(0, -1).map(message => message.content).join("\n");
      const words = [...new Set(source.match(/[\p{L}][\p{L}0-9-]{3,}/gu) ?? [])].slice(0, 6);
      if (request.purpose === "rewrite" && source.trim() === "/error") {
        yield { type: "error", code: "provider" };
        return;
      }
      const text = request.purpose === "concepts" ? JSON.stringify(words)
        : request.purpose === "rewrite" ? source.trim().replace(/[ \t]+/gu, " ") : source.slice(0, 500);
      yield { type: "delta", text };
      yield { type: "usage", usage: { input: 8, output: 12, cached: 0, reasoning: 0, source: "mock" } };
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
    yield { type: "usage", usage: { input: 12, output: 24, cached: 3, reasoning: 4, source: "mock" } };
    yield { type: "complete" };
  }
}
