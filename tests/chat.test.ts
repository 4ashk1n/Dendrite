import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { newChat, parseChat } from "../src/domain.ts";
import { ChatController } from "../src/controller.ts";
import { MockProvider } from "../src/provider.ts";
import type { Request, StreamEvent } from "../src/provider.ts";
import { ChatStore, folderParts } from "../src/storage.ts";
import { safeMarkdown } from "../src/markdown.ts";

test("streams mock chunks, retains drafts and history on restart, and serializes writes", async t => {
  const vault = await mkdtemp(join(tmpdir(), "dendrite-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const store = new ChatStore(vault, "Dendrite/History");
  const initial = await store.load();
  const controller = new ChatController(initial, store);
  const chunks: string[] = [];
  controller.subscribe(() => {
    const answer = controller.root.turns.at(-1)?.assistant;
    if (answer?.status === "streaming") chunks.push(answer.content);
  });
  controller.setDraft("Hello");
  const turn = await controller.send(new MockProvider(1), "mock");
  assert.ok(chunks.length >= 4);
  assert.equal(turn?.assistant.status, "complete");
  assert.match(turn.assistant.content, /const example/u);
  assert.equal(turn.assistant.usage?.source, "mock");
  controller.setDraft("next");
  const first = controller.flush();
  controller.setDraft("next draft");
  const second = controller.flush();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  controller.dispose();
  assert.deepEqual(await new ChatStore(vault, "Dendrite/History").load(), initial);
});

test("reports provider errors and retries without replacing the failed turn", async () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  controller.setDraft("/error");
  const failed = await controller.send(new MockProvider(0), "mock");
  assert.ok(failed);
  assert.equal(failed.assistant.status, "error");
  assert.equal(failed.assistant.error, "provider");
  assert.match(failed.assistant.content, /Mock/u);
  let request: Request | undefined;
  class Success extends MockProvider {
    async *stream(input: Request): AsyncGenerator<StreamEvent> {
      request = input;
      yield { type: "complete" };
    }
  }
  controller.setDraft("preserved draft");
  const retry = await controller.send(new Success(), "mock", failed);
  assert.deepEqual(request?.messages, [{ role: "user", content: "/error" }]);
  assert.equal(controller.root.draft, "preserved draft");
  assert.equal(controller.root.turns.length, 2);
  assert.notEqual(retry?.assistant.requestId, failed.assistant.requestId);
  assert.equal(failed.assistant.status, "error");
  assert.equal(retry?.assistant.status, "complete");
});

for (const action of ["cancel", "dispose", "timeout"] as const) {
  test(action + " ends generation and ignores late chunks from a slow provider", async () => {
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    let returned!: () => void;
    const cleaned = new Promise<void>(resolve => { returned = resolve; });
    class Slow extends MockProvider {
      async *stream(): AsyncGenerator<StreamEvent> {
        try {
          yield { type: "delta", text: "first" };
          await late;
          yield { type: "delta", text: "late" };
        } finally {
          returned();
        }
      }
    }
    const chat = newChat();
    const controller = new ChatController(chat, { save: async () => {} }, 40);
    controller.setDraft("question");
    const first = new Promise<void>(resolve => {
      controller.subscribe(() => {
        if (controller.root.turns[0]?.assistant.content === "first") resolve();
      });
    });
    const generation = controller.send(new Slow(), "mock");
    await first;
    if (action !== "timeout") controller[action]();
    const turn = await generation;
    assert.equal(turn?.assistant.status, { cancel: "cancelled", dispose: "interrupted", timeout: "error" }[action]);
    if (action === "timeout") assert.equal(turn?.assistant.error, "timeout");
    assert.equal(controller.busy, false);
    release();
    await cleaned;
    await setImmediate();
    assert.equal(turn?.assistant.content, "first");
  });
}

test("a failed initial save stops inference and the next save is still possible", async () => {
  let saves = 0;
  const controller = new ChatController(newChat(), { save: async () => {
    if (++saves === 1) throw new Error("write failed");
  } });
  const provider = new MockProvider();
  provider.stream = () => assert.fail("provider must wait for the first save");
  controller.setDraft("draft");
  const turn = await controller.send(provider, "mock");
  assert.equal(turn?.assistant.error, "storageWrite");
  assert.equal(await controller.flush(), true);
});

test("rejects schema and duplicate IDs, preserves corrupt history, and recovers interrupted streams", async t => {
  const vault = await mkdtemp(join(tmpdir(), "dendrite-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const store = new ChatStore(vault, "Dendrite");
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  controller.setDraft("prompt");
  const turn = await controller.send(new MockProvider(0), "mock");
  assert.ok(turn);
  turn.assistant.status = "streaming";
  await store.save(chat);
  const restored = await store.load();
  assert.equal(restored.branches[0].turns[0].assistant.status, "interrupted");
  assert.equal((await store.load()).branches[0].turns[0].assistant.status, "interrupted");
  assert.throws(() => parseChat(JSON.stringify({ ...chat, schemaVersion: 99 })), /schema/u);
  turn.assistant.id = turn.user.id;
  assert.throws(() => parseChat(JSON.stringify(chat)), /schema/u);
  const path = join(vault, "Dendrite", "chat.json");
  await writeFile(path, "{bad JSON");
  await assert.rejects(store.load(), SyntaxError);
  assert.equal(await readFile(path, "utf8"), "{bad JSON");
});

test("validates folder paths and refuses a linked history directory", async t => {
  for (const invalid of ["../other", "/absolute", "A/../B", "C:\\Vault", ".obsidian/plug", "NUL", "A//B"]) {
    assert.throws(() => folderParts(invalid, ".obsidian"), /folder/u);
  }
  const vault = await mkdtemp(join(tmpdir(), "dendrite-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const other = join(vault, "other");
  await mkdir(other);
  await symlink(other, join(vault, "linked"), "junction");
  assert.throws(() => new ChatStore(vault, "Settings/Profile/History", "settings/profile"), /folder/u);
  assert.throws(() => new ChatStore(vault, ".obsidian/History", "settings/profile"), /folder/u);
  const store = new ChatStore(vault, "linked");
  await assert.rejects(store.load(), /Unsafe/u);
  await assert.rejects(store.save(newChat()), /Unsafe/u);
});

test("protects Markdown rendering from embedded resources, HTML and custom code processors", () => {
  const text = safeMarkdown([
    "<img src=https://example.test>", "![remote](https://example.test/img)", "![[private]]",
    "```dataviewjs", "app.vault", "```", "> ````custom",
    "```js", 'const x = "<view>";', "```", "$x^2$",
  ].join("\n"));
  assert.match(text, /&lt;img/u);
  assert.match(text, /&#33;\[remote\]/u);
  assert.match(text, /&#33;\[\[private\]\]/u);
  assert.doesNotMatch(text, /\x60{3,}(?:dataviewjs|custom)/u);
  assert.match(text, /\x60{3}js\nconst x = "<view>";/u);
  assert.match(text, /\$x\^2\$/u);
});

test("Windows and legacy Markdown line endings preserve fenced code and escape HTML outside it", () => {
  const lines = ["```js", 'const less = "<";', "```", "<img src=fixture>", "![[fixture]]"];
  for (const ending of ["\n", "\r\n", "\r"]) {
    assert.equal(safeMarkdown(lines.join(ending)), [
      "```js", 'const less = "<";', "```", "&lt;img src=fixture>", "&#33;[[fixture]]",
    ].join("\n"));
  }
});

test("shutdown waits for the final snapshot of an interrupted request", async () => {
  let releaseWrite!: () => void;
  const slowWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  let finalSnapshot!: () => void;
  const finalizing = new Promise<void>(resolve => { finalSnapshot = resolve; });
  const controller = new ChatController(newChat(), { save: async (chat) => {
    if (chat.branches[0].turns[0]?.assistant.status !== "interrupted") return;
    finalSnapshot();
    await slowWrite;
  } });
  let enterProvider!: () => void;
  const entered = new Promise<void>(resolve => { enterProvider = resolve; });
  class Slow extends MockProvider {
    async *stream(_request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
      enterProvider();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      yield { type: "delta", text: "late" };
    }
  }
  controller.setDraft("in flight");
  const attempt = controller.send(new Slow(), "mock");
  await entered;
  let shutDown = false;
  const shutdown = controller.dispose().then(() => { shutDown = true; });
  await finalizing;
  assert.equal(shutDown, false);
  releaseWrite();
  await shutdown;
  const turn = await attempt;
  assert.equal(turn?.assistant.status, "interrupted");
  assert.equal(turn?.assistant.content, "");
  assert.equal(controller.busy, false);
});

test("cleans up a persisted in-flight auxiliary attempt after restart", async t => {
  const vault = await mkdtemp(join(tmpdir(), "dendrite-aux-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const store = new ChatStore(vault, "Dendrite");
  const chat = newChat();
  chat.auxiliaryUsage = [{ requestId: randomUUID(), branchId: chat.conversation.rootBranchId,
    purpose: "rewrite", timestamp: Date.now(), model: "mock", provider: "mock", status: "streaming" }];
  await store.save(chat);
  const reopened = await new ChatStore(vault, "Dendrite").load();
  assert.equal(reopened.auxiliaryUsage?.[0].status, "interrupted");
  assert.equal((await store.load()).auxiliaryUsage?.[0].status, "interrupted");
  assert.equal(reopened.branches[0].turns.length, 0);
});

test("project memory is handed to the host only after a complete, persisted, writable Codex reply", async () => {
  for (const [provider, permission, complete, expected] of [
    ["codex", "workspace-write", true, true],
    ["codex", "project-write", true, true],
    ["codex", "workspace-write", false, false],
    ["codex", "read-only", true, false],
    ["mock", "workspace-write", true, false],
  ] as const) {
    let stored = "";
    const controller = new ChatController(newChat(), { save: async chat => { stored = JSON.stringify(chat); } });
    controller.setDraft("Decide the release color.");
    const request: Request = { requestId: randomUUID(), mode: "chat", model: "test", permission,
      autoProjectMemory: true, messages: [{ role: "user", content: controller.root.draft }] };
    const fixture = { id: provider, getModels: async () => [], dispose() {},
      capabilities: () => ({ effort: false, modelSelection: false, quota: false }),
      async *stream(): AsyncGenerator<StreamEvent> {
        yield { type: "delta", text: "The decision is confirmed." };
        yield { type: "project-memory", suggestion: { title: "Release color", body: "The release color is amber.", tags: [] } };
        if (complete) yield { type: "complete" };
      },
    };
    const captured: string[] = [];
    await controller.send(fixture, request.model, undefined, controller.root, request, text => {
      assert.equal(parseChat(stored).branches[0].turns[0].assistant.status, "complete");
      captured.push(text.body);
    });
    assert.deepEqual(captured, expected ? ["The release color is amber."] : []);
  }
});

test("unlimited chat generation continues beyond the old deadline and still supports Stop", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started!: () => void;
  const dispatched = new Promise<void>(resolve => { started = resolve; });
  class Slow extends MockProvider {
    async *stream(_request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
      const stopped = new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      started();
      yield { type: "delta", text: "working" };
      await stopped;
    }
  }
  const controller = new ChatController(newChat(), { save: async () => {} }, 0);
  controller.setDraft("question");
  const generation = controller.send(new Slow(), "mock");
  await dispatched;
  t.mock.timers.tick(3_600_001);
  assert.equal(controller.root.turns[0].assistant.status, "streaming");
  controller.cancel();
  const turn = await generation;
  assert.equal(turn?.assistant.status, "cancelled");
});
