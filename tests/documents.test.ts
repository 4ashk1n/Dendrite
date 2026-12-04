import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChatController } from "../src/controller.ts";
import { defaultContext, documentSourceId, contextLimits } from "../src/context-types.ts";
import { buildContext } from "../src/context.ts";
import { ContextDocuments } from "../src/documents.ts";
import { newChat, parseChat } from "../src/domain.ts";
import { conversationGraph } from "../src/graph.ts";
import { ChatStore } from "../src/storage.ts";

test("import copies existing text, never overwrites it, and bounds the context excerpt", async () => {
  const folder = await mkdtemp(join(tmpdir(), "dendrite-documents-"));
  try {
    const store = new ChatStore(folder, "Dendrite");
    const documents = new ContextDocuments(folder, "Dendrite", store, "OtherConfig");
    await documents.ensure();
    await writeFile(join(folder, "Evidence.txt"), "Learn from these results");
    const path = await documents.addFromVault("Evidence.txt");
    assert.equal(path, "Dendrite/Sources/Evidence.txt");
    assert.equal(await documents.addFromVault(path), path);
    assert.equal(await documents.import("Evidence.txt", Buffer.from("Useful evidence")), "Dendrite/Sources/Evidence (2).txt");
    await assert.rejects(documents.import("report.pdf", Buffer.from("unsupported")));
    await assert.rejects(documents.import("binary.txt", Buffer.from([0, 2, 7])));
    const largePath = await documents.import("large.md", Buffer.from("x".repeat(contextLimits.noteBytes + 100)));
    const entry = { id: "doc-1", path: largePath, x: 0, y: 0 };
    assert.match((await documents.sources([entry], defaultContext))[0].text!, /Document excerpt truncated/u);
    assert.equal((await documents.sources([entry], { ...defaultContext, mode: "minimal" }))[0].text, undefined);
    assert.equal((await documents.sources([entry], { ...defaultContext, excluded: [documentSourceId(entry.id)] }))[0].text, undefined);
    await writeFile(join(folder, "Native.md"), "Initial Markdown");
    const native = await documents.linkVaultNote("Native.md");
    assert.equal(native, "Native.md");
    const linked = { ...entry, path: native, vaultNote: true as const };
    assert.equal((await documents.sources([linked], defaultContext))[0].text, "Initial Markdown");
    await writeFile(join(folder, native), "Edited Markdown");
    assert.equal((await documents.sources([linked], defaultContext))[0].text, "Edited Markdown");
    await assert.rejects(documents.linkVaultNote("Evidence.txt"));
    await mkdir(join(folder, "OtherConfig"));
    await writeFile(join(folder, "OtherConfig", "Settings.md"), "Private configuration note");
    await assert.rejects(documents.linkVaultNote("OtherConfig/Settings.md"));
    await assert.rejects(documents.addFromVault("OtherConfig/Settings.md"));
    const settings = { ...entry, path: "OtherConfig/Settings.md", vaultNote: true as const };
    assert.equal((await documents.sources([settings], defaultContext))[0].text, undefined);
    const refused = await documents.sources([{ ...entry, path: "Evidence.txt" }], defaultContext);
    assert.equal(refused[0].text, undefined);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("document edges survive reload, are visible in context, and detach without deleting the node", async () => {
  const controller = new ChatController(newChat(), { save: async () => {} });
  const path = "Dendrite/Sources/setup.md";
  const doc = controller.addDocument(path, { x: 80, y: -10 });
  controller.setDocumentLink(controller.root, doc.id, true);
  const saved = parseChat(JSON.stringify(controller.chat));
  assert.deepEqual(saved.branches[0].documents, [doc.id]);
  assert.ok(conversationGraph(saved).edges.some(edge => edge.from === doc.id && edge.kind === "document"));
  const sources = [{ kind: "document" as const, id: documentSourceId(doc.id), label: path, text: "Context evidence" }];
  const plan = (settings = defaultContext) => buildContext({ settings, prompt: "Question", history: [], sources });
  assert.match(plan().messages[0].content, /Context evidence/u);
  assert.equal(plan({ ...defaultContext, mode: "minimal" }).messages.length, 1);
  assert.equal(plan({ ...defaultContext, excluded: [sources[0].id] }).parts.find(item => item.kind === "document")?.reason, "disabled");
  controller.setDocumentLink(controller.root, doc.id, false);
  assert.equal(conversationGraph(controller.chat).edges.length, 0);
  assert.ok(conversationGraph(controller.chat).nodes.some(node => node.id === doc.id));
  controller.documentRenamed(path, "Dendrite/Sources/new.md", "Dendrite/Sources");
  assert.equal(doc.path, "Dendrite/Sources/new.md");
  controller.setDocumentLink(controller.root, doc.id, true);
  controller.removeDocument(doc);
  assert.equal(conversationGraph(controller.chat).nodes.length, 1);
  assert.deepEqual(controller.root.documents, []);
  await controller.dispose();
});

test("a large attached document contributes a budgeted excerpt while retaining recent conversation", () => {
  const sources = [
    { kind: "document" as const, id: "document:a", label: "spec.pdf", text: 'Краткое описание. ' + 'Текст «деталь» 😀 ". '.repeat(2000) },
    { kind: "document" as const, id: "document:b", label: "notes.txt", text: "Second file stays visible." },
  ];
  const history = [{ id: "recent", branchId: "branch", kind: "history" as const,
    messages: [{ id: "r", role: "assistant" as const, content: "Recent reply" }] }];
  const plan = buildContext({ prompt: "What is in my attached files?", settings: defaultContext, history, sources });
  const excerpt = plan.parts.find(item => item.id === "document:a")!;
  assert.equal(excerpt.reason, "included");
  assert.equal(excerpt.excerpted, true);
  assert.match(excerpt.messages[0].content, /limited by the context budget/u);
  assert.ok(plan.messages.some(message => message.content.includes("Краткое описание")));
  assert.ok(plan.messages.some(message => message.content.includes("Second file stays visible")));
  assert.ok(plan.messages.some(message => message.content === "Recent reply"));
  assert.ok(plan.tokens <= defaultContext.budget - defaultContext.reserve);
  assert.ok(!excerpt.messages[0].content.includes("\uFFFD"));
  const excluded = buildContext({ prompt: "What is in my attached files?", history, sources,
    settings: { ...defaultContext, excluded: ["document:a"] } });
  assert.equal(excluded.parts.find(item => item.id === "document:a")?.reason, "disabled");
  assert.ok(!excluded.messages.some(message => message.content.includes("spec.pdf")));
});

test("file summary nodes retain provenance and replace inputs only in the chosen branch", async () => {
  const controller = new ChatController(newChat(), { save: async () => {} });
  const original = controller.addDocument("Dendrite/Sources/report.docx", { x: 0, y: 0 });
  const note = controller.addDocument("Dendrite/Sources/summary.md", { x: 0, y: 110 }, undefined, original.id);
  controller.setDocumentLink(controller.root, original.id, true);
  const reload = () => parseChat(JSON.stringify(controller.chat));
  assert.deepEqual(reload().branches[0].documents, [original.id]);
  assert.ok(conversationGraph(reload()).edges.some(edge => edge.kind === "document-summary" && edge.from === original.id && edge.to === note.id));
  controller.useDocumentSummary(controller.root, original, note);
  assert.deepEqual(reload().branches[0].documents, [note.id]);
  const edges = conversationGraph(reload()).edges;
  assert.ok(edges.some(edge => edge.kind === "document" && edge.from === note.id && edge.to === controller.root.id));
  assert.ok(!edges.some(edge => edge.kind === "document" && edge.from === original.id));
  controller.removeDocument(original);
  assert.equal(reload().ui.documents?.[0].summaryOf, undefined);
  assert.deepEqual(reload().branches[0].documents, [note.id]);
  await controller.dispose();
});
