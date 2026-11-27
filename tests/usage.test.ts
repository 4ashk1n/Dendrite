import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ChatGptProvider, responsesUsage } from "../src/chatgpt.ts";
import { ChatController } from "../src/controller.ts";
import { newChat, parseChat } from "../src/domain.ts";
import { collectDraft, RewriteDraft, rewriteLimits } from "../src/draft-tools.ts";
import { MockProvider } from "../src/provider.ts";
import type { Provider, Request, StreamEvent } from "../src/provider.ts";
import { QuotaMonitor } from "../src/quota.ts";
import { compactTokenCount, dailyUsage, dashboardUsage, messageTokenCount, quotaWindows, usageEvents } from "../src/usage.ts";
import type { UsageEvent } from "../src/usage.ts";

const now = Date.parse("2026-11-25T00:20:00Z");
const makeEvent = (overrides: Partial<UsageEvent> = {}): UsageEvent => ({
  requestId: randomUUID(), branchId: randomUUID(), timestamp: now, model: "example",
  provider: "chatgpt", purpose: "rewrite", status: "complete", ...overrides,
});

test("reported, estimated, mock and missing counters stay separate across the local date boundary", () => {
  const actual = makeEvent({ timestamp: Date.parse("2026-11-24T22:59:00Z"),
    usage: { source: "reported", input: 50, output: 40, cached: 20, reasoning: 5 }, estimate: { input: 300, output: 300 } });
  const missing = makeEvent();
  const estimate = makeEvent({ estimate: { input: 20 } });
  const mock = makeEvent({ provider: "mock", usage: { source: "mock", input: 12, output: 24 } });
  const window = dailyUsage([actual, missing, estimate, mock, actual], now, 2, "Europe/Paris");
  assert.deepEqual(window.series.map(day => day.date), ["2026-11-24", "2026-11-25"]);
  assert.deepEqual(window.totals, {
    reported: { requests: 1, input: 50, output: 40, cached: 20, reasoning: 5 },
    estimated: { requests: 1, input: 20 }, mock: { requests: 1, input: 12, output: 24 }, missing: { requests: 1 },
  });
  assert.equal(window.series[0].totals.reported.requests, 1);
  assert.equal(window.series[1].totals.reported.requests, 0);
  assert.deepEqual(dailyUsage([], Date.parse("2026-03-09T01:30:00Z"), 2, "America/New_York")
    .series.map(day => day.date), ["2026-03-07", "2026-03-08"]);
});

test("usage extraction preserves valid cached and reasoning subtotals, including zero", () => {
  assert.deepEqual(responsesUsage({ input_tokens: 25, output_tokens: 48,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 13 } }),
  { input: 25, output: 48, cached: 0, reasoning: 13, source: "reported" });
  assert.deepEqual(responsesUsage({ input_tokens: 25, output_tokens: 48,
    input_tokens_details: { cached_tokens: 42 }, output_tokens_details: { reasoning_tokens: 13 } }),
  { input: 25, output: 48, reasoning: 13, source: "reported" });
  assert.equal(responsesUsage(null), undefined);
});

test("retries get one distinct attempt, usage reports override estimates and local failures do not count", async () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  controller.setDraft("/error");
  const first = await controller.send(new MockProvider(0), "mock");
  assert.ok(first);
  class Success extends MockProvider {
    async *stream(): AsyncGenerator<StreamEvent> {
      yield { type: "delta", text: "done" };
      yield { type: "usage", usage: { source: "mock", input: 2, output: 5 } };
      yield { type: "usage", usage: { source: "mock", input: 2, output: 5 } };
      yield { type: "complete" };
    }
  }
  const second = await controller.send(new Success(0), "mock", first);
  assert.ok(second);
  const restored = parseChat(JSON.stringify(chat));
  const events = usageEvents(restored);
  assert.equal(events.length, 2);
  const real = makeEvent({ branchId: controller.root.id });
  restored.auxiliaryUsage = [real, makeEvent({ provider: "mock", estimate: { input: 18 } }),
    makeEvent({ usage: { source: "mock", input: 1, output: 0 } })];
  assert.deepEqual(dashboardUsage(restored), [real]);
  assert.notEqual(first.assistant.requestId, second.assistant.requestId);
  assert.equal(events.find(event => event.requestId === first.assistant.requestId)?.status, "error");
  const totals = dailyUsage(events, Date.now()).totals;
  assert.equal(totals.estimated.requests, 1);
  assert.deepEqual(totals.mock, { requests: 1, input: 2, output: 5 });
  const blocked = new ChatController(newChat(), { save: async () => { throw new Error("blocked"); } });
  blocked.setDraft("unsubmitted");
  await blocked.send(new Success(0), "mock");
  assert.deepEqual(usageEvents(blocked.chat), []);
});

test("auxiliary request journal is idempotent, durable and stores only usage metadata", async () => {
  const chat = newChat();
  let stored = "";
  const controller = new ChatController(chat, { save: async value => { stored = JSON.stringify(value); } });
  const cancelled = makeEvent({ branchId: controller.root.id, estimate: { input: 50 }, status: "cancelled" });
  const unsent = makeEvent({ branchId: controller.root.id, estimate: { input: 60 } });
  assert.equal(controller.addAuxiliaryUsage(cancelled), true);
  assert.equal(controller.addAuxiliaryUsage({ ...cancelled }), false);
  assert.equal(controller.addAuxiliaryUsage(unsent), true);
  await controller.finishAuxiliaryUsage(unsent, false);
  await controller.finishAuxiliaryUsage(cancelled, true);
  assert.deepEqual(usageEvents(parseChat(stored)), [cancelled]);
  assert.doesNotMatch(stored, /instructions|messages|original|suggestion/u);
});

test("quota source exposes two mock windows and stale, offline and unsupported states without inference", async () => {
  const mock = new MockProvider(0, () => now);
  const controller = new AbortController();
  const sample = await mock.getQuota(controller.signal);
  const mockMonitor = new QuotaMonitor(() => {}, () => now);
  await mockMonitor.refresh(mock, true, true);
  assert.deepEqual(mockMonitor.snapshot, { state: "unsupported" });
  const windows = quotaWindows(sample, now);
  assert.equal(windows.length, 2);
  assert.deepEqual(windows.map(window => window.percent), [70, 74]);
  assert.equal(quotaWindows(sample, windows[0].resetsAt)[0].percent, undefined);
  assert.equal(quotaWindows(sample, now + 15 * 60_000)[1].percent, undefined);
  let quotaCalls = 0;
  const monitor = new QuotaMonitor(() => {}, () => now);
  const provider: Provider = { id: "chatgpt", getModels: mock.getModels.bind(mock),
    capabilities: () => ({ effort: false, quota: true, modelSelection: true }),
    stream: () => assert.fail("quota cannot run inference"), dispose() {},
    async getQuota() { quotaCalls++; return sample; } };
  await monitor.refresh(provider, false, true);
  assert.equal(monitor.snapshot.state, "offline");
  await monitor.refresh(provider, true, false);
  assert.equal(monitor.snapshot.state, "unauthorized");
  await monitor.refresh(provider, true, true);
  await monitor.refresh(provider, true, true);
  assert.equal(quotaCalls, 1);
  const live = new ChatGptProvider(async () => assert.fail("quota must not acquire credentials"),
    async () => assert.fail("quota must not contact ChatGPT"));
  const liveMonitor = new QuotaMonitor(() => {}, () => now);
  await liveMonitor.refresh(live, true, true);
  assert.deepEqual(liveMonitor.snapshot, { state: "unsupported" });
  assert.deepEqual(quotaWindows(liveMonitor.snapshot, now), []);
});

test("refused, cancelled and stale rewrite drafts preserve input, and a retry can be edited and approved", async () => {
  const original = "Write  a short prompt in Russian.";
  const review = new RewriteDraft(original);
  await assert.rejects(review.generate(async () => { throw new Error("provider failure"); }), /failure/u);
  assert.equal(review.suggestion, undefined);
  assert.equal(review.approve(original, "draft"), undefined);
  await review.generate(async text => text.replace("  ", " "));
  assert.equal(review.suggestion, "Write a short prompt in Russian.");
  assert.equal(review.approve("newer text", "edited"), undefined);
  assert.equal(review.approve(original, "edited"), "edited");
  const cancelled = new RewriteDraft(original);
  let finish!: (text: string) => void;
  const generation = cancelled.generate((_text, signal) => {
    signal.addEventListener("abort", () => finish("late data"));
    return new Promise(resolve => { finish = resolve; });
  });
  cancelled.cancel();
  await generation;
  assert.equal(cancelled.approve(original, "edited"), undefined);
  assert.equal(cancelled.suggestion, undefined);
});

test("rewrite collector enforces its output limit, passes only the approved raw prompt, and rejects late chunks", async () => {
  const request: Request = {
    requestId: randomUUID(), model: "mock", mode: "chat", purpose: "rewrite",
    messages: [{ role: "user", content: "Original only." }],
  };
  class TooLarge extends MockProvider {
    async *stream(input: Request): AsyncGenerator<StreamEvent> {
      assert.deepEqual(input.messages, request.messages);
      yield { type: "delta", text: "x".repeat(rewriteLimits.outputBytes + 1) };
      yield { type: "complete" };
    }
  }
  await assert.rejects(collectDraft(new TooLarge(0), request, new AbortController().signal, rewriteLimits.outputBytes,
    () => assert.fail("oversized chunk must not enter the proposal")), /rewriteOutput/u);
  const abort = new AbortController();
  let release!: () => void;
  let waiting!: () => void;
  const next = new Promise<void>(resolve => { waiting = resolve; });
  class Slow extends MockProvider {
    async *stream(): AsyncGenerator<StreamEvent> {
      yield { type: "delta", text: "partial" };
      await new Promise<void>(resolve => { release = resolve; waiting(); });
      yield { type: "delta", text: "late" };
    }
  }
  const chunks: string[] = [];
  const read = collectDraft(new Slow(0), request, abort.signal, rewriteLimits.outputBytes, partial => chunks.push(partial.text));
  await next;
  abort.abort();
  await assert.rejects(read, { name: "AbortError" });
  release();
  assert.deepEqual(chunks, ["partial"]);
});

test("message counters prefer reported input and output and compact large token counts", async () => {
  const controller = new ChatController(newChat(), { save: async () => {} });
  controller.setDraft("question");
  const turn = await controller.send(new MockProvider(0), "mock");
  assert.ok(turn);
  assert.equal(messageTokenCount(turn.assistant, "user"), undefined);
  const answer = { ...turn.assistant, provider: "codex" as const, usage: undefined,
    usageAttempt: { dispatched: true, estimate: { input: 23_300, output: 233 } } };
  assert.deepEqual(messageTokenCount(answer, "user"), { count: 23_300, estimated: true });
  assert.deepEqual(messageTokenCount(answer, "assistant"), { count: 233, estimated: true });
  const reported = { ...answer, usage: { input: 2_300_000, output: 0, source: "reported" as const } };
  assert.deepEqual(messageTokenCount(reported, "assistant"), { count: 0, estimated: false });
  assert.deepEqual(messageTokenCount(reported, "user"), { count: 2_300_000, estimated: false });
  assert.equal(compactTokenCount(233, true), "233");
  assert.equal(compactTokenCount(23_300, true), "23.3к");
  assert.equal(compactTokenCount(2_300_000, true), "2.3М");
  assert.equal(compactTokenCount(999_999), "1M");
});
