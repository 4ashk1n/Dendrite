import { estimate } from "./context.ts";
import type { Chat, ReplyStatus, Turn, Usage } from "./domain.ts";
import type { Request } from "./provider.ts";

export const usagePurposes = ["chat", "concepts", "summary", "rewrite"] as const;
export type UsagePurpose = typeof usagePurposes[number];
export type TokenEstimate = { input: number; output?: number };
export type UsageAttempt = { dispatched: boolean; estimate?: TokenEstimate };
export type UsageEvent = {
  requestId: string; branchId: string; timestamp: number; model: string;
  provider: import("./domain.ts").ProviderId; purpose: UsagePurpose; status: ReplyStatus;
  usage?: Usage; estimate?: TokenEstimate;
};
export const measurements = ["reported", "estimated", "mock", "missing"] as const;
type Measurement = typeof measurements[number];

export function estimateInput(request: Request): number {
  return (request.instructions ? estimate(request.instructions) : 0)
    + request.messages.reduce((total, message) => total + estimate(message.content), 0);
}

export function messageTokenCount(answer: Turn["assistant"], role: "user" | "assistant") {
  if (answer.provider === "mock" || answer.usage?.source === "mock") return;
  const estimate = answer.usageAttempt?.dispatched ? answer.usageAttempt.estimate : undefined;
  const count = (answer.usage ?? estimate)?.[role === "user" ? "input" : "output"];
  if (count === undefined) return;
  return { count, estimated: !answer.usage };
}

export function compactTokenCount(count: number, russian = false) {
  if (count < 1000) return String(count);
  const scales = russian ? ["к", "М", "млрд", "трлн"] : ["K", "M", "B", "T"];
  let scale = 0;
  let value = count / 1000;
  while (value >= 999.95 && scale < scales.length - 1) {
    value /= 1000;
    scale++;
  }
  return Number(value.toFixed(1)) + scales[scale];
}

export function usageEvents(chat: Chat): UsageEvent[] {
  const unique = new Map<string, UsageEvent>();
  for (const branch of chat.branches) {
    for (const { assistant } of branch.turns) {
      const tracked = assistant.usageAttempt;
      if (tracked ? !tracked.dispatched : !assistant.usage && assistant.status !== "complete") continue;
      unique.set(assistant.requestId, { requestId: assistant.requestId, branchId: branch.id,
        timestamp: assistant.createdAt, model: assistant.model, provider: assistant.provider,
        purpose: "chat", status: assistant.status, usage: assistant.usage, estimate: tracked?.estimate });
    }
  }
  for (const event of chat.auxiliaryUsage ?? []) if (!unique.has(event.requestId)) unique.set(event.requestId, event);
  return [...unique.values()].sort((a, b) => b.timestamp - a.timestamp || a.requestId.localeCompare(b.requestId));
}

export function dashboardUsage(chat: Chat) {
  return usageEvents(chat).filter(event => event.provider !== "mock" && event.usage?.source !== "mock");
}

export type Totals = { requests: number; input?: number; output?: number; cached?: number; reasoning?: number };
type Day = { date: string; totals: Record<Measurement, Totals> };

const blank = (): Record<Measurement, Totals> => ({ reported: { requests: 0 }, estimated: { requests: 0 },
  mock: { requests: 0 }, missing: { requests: 0 } });

function add(totals: Record<Measurement, Totals>, event: UsageEvent) {
  const data = event.usage ?? event.estimate;
  const measurement: Measurement = event.usage?.source ?? (event.estimate ? "estimated" : "missing");
  const target = totals[measurement];
  target.requests++;
  if (data?.input !== undefined) target.input = (target.input ?? 0) + data.input;
  if (data?.output !== undefined) target.output = (target.output ?? 0) + data.output;
  if (event.usage?.cached !== undefined) target.cached = (target.cached ?? 0) + event.usage.cached;
  if (event.usage?.reasoning !== undefined) target.reasoning = (target.reasoning ?? 0) + event.usage.reasoning;
}

export function dailyUsage(events: UsageEvent[], now: number, days = 14, zone?: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const date = (value: number) => {
    const parts = formatter.formatToParts(value);
    return ["year", "month", "day"].map(key => parts.find(part => part.type === key)?.value).join("-");
  };
  const today = Date.parse(date(now) + "T00:00:00Z");
  const series: Day[] = Array.from({ length: days }, (_, index) => ({
    date: new Date(today - (days - index - 1) * 86_400_000).toISOString().slice(0, 10), totals: blank(),
  }));
  const byDay = new Map(series.map(day => [day.date, day.totals]));
  const totals = blank();
  const recent: UsageEvent[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (!Number.isFinite(event.timestamp) || Math.abs(event.timestamp) > 8.64e15) continue;
    const day = byDay.get(date(event.timestamp));
    if (!day || seen.has(event.requestId)) continue;
    seen.add(event.requestId);
    add(day, event);
    add(totals, event);
    recent.push(event);
  }
  return { series, totals, recent };
}

export type QuotaWindow = {
  id: string; durationMs: number; remaining: number; total: number; resetsAt: number;
  unit: "requests" | "tokens" | "credits" | "percent";
};
export type QuotaSnapshot =
  | { state: "available"; source: "mock" | "reported"; updatedAt: number; windows: QuotaWindow[] }
  | { state: "unsupported" | "offline" | "unauthorized" | "error" | "loading" };

const maxQuotaAge = 15 * 60 * 1000;
export function quotaWindows(snapshot: QuotaSnapshot, now: number) {
  if (snapshot.state !== "available") return [];
  const seen = new Set<string>();
  return snapshot.windows.flatMap(window => {
    if (!window.id || seen.has(window.id) || !Number.isFinite(window.total) || window.total <= 0
      || !Number.isFinite(window.remaining) || window.remaining < 0 || window.remaining > window.total
      || !Number.isFinite(window.durationMs) || window.durationMs <= 0 || !Number.isFinite(window.resetsAt)
      || !Number.isFinite(snapshot.updatedAt)) return [];
    seen.add(window.id);
    const fresh = now >= snapshot.updatedAt && now - snapshot.updatedAt < maxQuotaAge && now < window.resetsAt;
    return [{ ...window, updatedAt: snapshot.updatedAt, source: snapshot.source,
      percent: fresh ? 100 * window.remaining / window.total : undefined }];
  });
}
