import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { forkBranch, lineage, mergeSnapshot, resolveMessages, visiblePages, resolveHistory, messagesAfterFork } from "../src/branches.ts";
import { curveOnScreen, edgeOpacity, GraphEdgeViewport } from "../src/graph-edges.ts";
import { ChatController } from "../src/controller.ts";
import { makeAnchor, newChat, parseChat } from "../src/domain.ts";
import type { Branch, Turn } from "../src/domain.ts";
import { canvasProjection, conversationGraph, draftNodeId, edgeCurve, graphProjection, GraphViewport, headerHeight, headerWidth, pairGap, isContextEdge, nextMessagePlacement, nodeHeight } from "../src/graph.ts";
import { MockProvider } from "../src/provider.ts";
import type { Request, StreamEvent } from "../src/provider.ts";
import { ChatStore } from "../src/storage.ts";

function addTurn(branch: Branch, prompt: string, reply: string, status: Turn["assistant"]["status"] = "complete") {
  const turn: Turn = {
    user: { id: randomUUID(), role: "user", createdAt: 1, content: prompt },
    assistant: {
      id: randomUUID(), requestId: randomUUID(), role: "assistant", createdAt: 2, content: reply,
      status, model: "mock", provider: "mock",
    },
  };
  branch.turns.push(turn);
  return turn;
}

test("forks from a middle message or an exact repeated quote and excludes later and sibling turns", () => {
  const chat = newChat();
  const root = chat.branches[0];
  addTurn(root, "early", "early answer");
  const cut = addTurn(root, "middle", "quote 🙂 quote");
  addTurn(root, "late", "late answer");
  const sibling = forkBranch(chat, root, cut.user.id);
  addTurn(sibling, "sibling secret", "sibling answer");
  const child = forkBranch(chat, root, cut.assistant.id, { start: 9, end: 14 });
  assert.deepEqual(child.anchor, { messageId: cut.assistant.id, revision: 1, start: 9, end: 14, quote: "quote" });
  assert.equal(child.title, "quote");
  addTurn(child, "child", "child answer");
  assert.deepEqual(resolveMessages(chat, child).map(message => message.content),
    ["early", "early answer", "middle", "quote 🙂 quote", "child", "child answer"]);
  assert.deepEqual(resolveMessages(chat, sibling).map(message => message.content),
    ["early", "early answer", "middle", "sibling secret", "sibling answer"]);
  assert.throws(() => makeAnchor(cut.assistant, 13, 99), /anchor/u);
});

test("creates a revision with inherited prefix, a new source ID and original answers intact", async () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  const root = controller.root;
  addTurn(root, "earlier", "earlier answer");
  const original = addTurn(root, "old prompt", "old answer");
  addTurn(root, "newer turn", "newer answer");
  const revision = controller.fork(root, original.user.id, { revision: true });
  assert.equal(revision.draft, original.user.content);
  controller.setDraft("edited", revision);
  let request: Request | undefined;
  class Echo extends MockProvider {
    async *stream(input: Request): AsyncGenerator<StreamEvent> {
      request = input;
      yield { type: "delta", text: "new answer" };
      yield { type: "complete" };
    }
  }
  const alternative = await controller.send(new Echo(), "mock", undefined, revision);
  assert.deepEqual(request?.messages.map(message => message.content), ["earlier", "earlier answer", "edited"]);
  assert.equal(alternative?.user.revisionOf, original.user.id);
  assert.notEqual(alternative?.user.id, original.user.id);
  assert.equal(root.turns[1].assistant.content, "old answer");
  assert.equal(graphProjection(chat).edges[0]?.kind, "revision");
  assert.doesNotThrow(() => parseChat(JSON.stringify(chat)));
});

test("merges only explicit snapshots with provenance, preserves earlier forks and rejects duplicates", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const original = addTurn(root, "root prompt", "root answer");
  const source = forkBranch(chat, root, original.assistant.id);
  const result = addTurn(source, "private source prompt", "private full source answer");
  const firstFork = forkBranch(chat, root, original.assistant.id);
  const merge = mergeSnapshot(chat, root, source, result.assistant.id, "only selected finding");
  assert.equal(merge.anchor.messageId, result.assistant.id);
  assert.equal(merge.sourceBranchId, source.id);
  assert.throws(() => mergeSnapshot(chat, root, source, result.assistant.id, "other"), /duplicate/u);
  assert.throws(() => mergeSnapshot(chat, root, root, original.user.id, "self"), /merge/u);
  const followUp = addTurn(root, "after merge", "root follow-up");
  const laterFork = forkBranch(chat, root, followUp.assistant.id);
  const merged = resolveMessages(chat, laterFork).map(message => message.content);
  assert.equal(merged.length, 5);
  assert.match(merged[2], /only selected finding/u);
  assert.doesNotMatch(merged.join(" "), /private full|private source/u);
  assert.deepEqual(resolveMessages(chat, firstFork).map(message => message.content), ["root prompt", "root answer"]);
  assert.equal(graphProjection(chat).edges.some(edge => edge.kind === "merge" && edge.from === source.id && edge.to === root.id), true);
  assert.doesNotThrow(() => parseChat(JSON.stringify(chat)));
  root.merges.push({ ...merge, id: randomUUID() });
  assert.throws(() => parseChat(JSON.stringify(chat)), /Duplicate merge/u);
});

test("resolves and reloads a 100-level iterative path and rejects cycles", () => {
  const chat = newChat();
  let branch = chat.branches[0];
  for (let index = 0; index < 100; index++) {
    const turn = addTurn(branch, "prompt " + index, "answer " + index);
    branch = forkBranch(chat, branch, turn.assistant.id);
  }
  const restored = parseChat(JSON.stringify(chat));
  const deepest = restored.branches.at(-1)!;
  assert.equal(lineage(restored, deepest).length, 101);
  assert.equal(resolveMessages(restored, deepest).length, 200);
  assert.equal(graphProjection(restored).nodes.at(-1)?.x, 25_000);
  const first = restored.branches[1];
  const second = restored.branches[2];
  first.parentId = second.id;
  first.anchor = makeAnchor(second.turns[0].assistant);
  assert.throws(() => lineage(restored, deepest), /cycle/u);
  assert.throws(() => parseChat(JSON.stringify(restored)), /cycle/u);
});

test("retains only the two most recent pages, supports narrow mode and preserves archive ancestry", () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  const a = controller.root;
  const b = controller.fork(a, addTurn(a, "a", "A").assistant.id);
  const c = controller.fork(b, addTurn(b, "b", "B").assistant.id);
  const d = controller.fork(c, addTurn(c, "c", "C").assistant.id);
  assert.deepEqual(visiblePages(chat.ui.activation, false), [c.id, d.id]);
  controller.activate(a);
  controller.activate(a);
  assert.deepEqual(visiblePages(chat.ui.activation, false), [d.id, a.id]);
  assert.deepEqual(visiblePages(chat.ui.activation, true), [a.id]);
  assert.deepEqual(chat.ui.activation, [b.id, c.id, d.id, a.id]);
  controller.archive(c, true);
  assert.equal(chat.ui.activation.includes(c.id), false);
  assert.equal(lineage(chat, d)[2], c);
  controller.activate(c);
  assert.equal(controller.canStart(c), false);
  controller.archive(c, false);
  assert.equal(controller.selected, c);
  assert.equal(controller.canStart(c), true);
  controller.dispose();
});

test("persists scoped drafts, anchored scroll, graph layout and stream state while pages are collapsed", async t => {
  const vault = await mkdtemp(join(tmpdir(), "dendrite-m2-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const store = new ChatStore(vault, "Dendrite");
  const chat = await store.load();
  const controller = new ChatController(chat, store);
  const a = controller.root;
  const prompt = addTurn(a, "ancestor", "source");
  const b = controller.fork(a, prompt.user.id);
  const c = controller.fork(a, prompt.user.id);
  const d = controller.fork(a, prompt.user.id);
  const gates = new Map<string, () => void>();
  const requests = new Map<string, Request>();
  class Controlled extends MockProvider {
    async *stream(request: Request): AsyncGenerator<StreamEvent> {
      const prompt = request.messages.at(-1)!.content;
      requests.set(prompt, request);
      yield { type: "delta", text: prompt + " partial" };
      await new Promise<void>(resolve => { gates.set(prompt, resolve); });
      yield { type: "delta", text: " done" };
      yield { type: "complete" };
    }
  }
  const provider = new Controlled();
  controller.setDraft("stream A", a);
  const runningA = controller.send(provider, "mock", undefined, a);
  controller.setDraft("stream B", b);
  const runningB = controller.send(provider, "mock", undefined, b);
  controller.setDraft("draft C", c);
  assert.equal(controller.canStart(c), false);
  assert.equal(await controller.send(provider, "mock", undefined, c), undefined);
  assert.deepEqual(visiblePages(chat.ui.activation, false), [c.id, d.id]);
  controller.setScroll(a, { messageId: prompt.user.id, offset: -6, top: 120 });
  controller.setNode(d, { x: 250, y: 1230, group: "Tests" });
  controller.setCamera({ x: 33, y: -20, scale: 0.8 });
  const deadline = Date.now() + 1800;
  while (gates.size < 2 && Date.now() < deadline) await setImmediate();
  assert.equal(gates.size, 2);
  assert.equal(a.turns.at(-1)?.assistant.content, "stream A partial");
  assert.deepEqual(requests.get("stream B")?.messages.map(message => message.content), ["ancestor", "stream B"]);
  assert.equal(await controller.send(provider, "mock", undefined, a), undefined);
  controller.cancel(b);
  const cancelled = await runningB;
  assert.equal(cancelled?.assistant.status, "cancelled");
  gates.get("stream B")!();
  gates.get("stream A")!();
  assert.equal((await runningA)?.assistant.content, "stream A partial done");
  assert.equal(controller.busy, false);
  controller.activate(a);
  await controller.flush();
  assert.deepEqual(await store.load(), chat);
  assert.equal(c.draft, "draft C");
  assert.deepEqual(visiblePages(chat.ui.activation, false), [d.id, a.id]);
  const data = canvasProjection(chat, { branch: "Branch", merge: "Merge", revision: "Revision" });
  const path = await store.exportCanvas(data);
  assert.match(path, /^Dendrite\/.*\.canvas$/u);
  assert.deepEqual(JSON.parse(await readFile(join(vault, path), "utf8")), data);
  const nodeIds = new Set(data.nodes.map(node => node.id));
  assert.equal(nodeIds.size, data.nodes.length);
  assert.equal(data.edges.every(edge => nodeIds.has(edge.fromNode) && nodeIds.has(edge.toNode)), true);
  assert.equal(data.nodes.some(node => node.type === "group"), true);
});

test("backs up and migrates v1 with stable IDs, draft and interrupted generation", async t => {
  const vault = await mkdtemp(join(tmpdir(), "dendrite-v1-"));
  t.after(() => rm(vault, { recursive: true, force: true }));
  const oldChat = newChat();
  const root = oldChat.branches[0];
  const turn = addTurn(root, "long ago", "unfinished", "streaming");
  const raw = JSON.stringify({ schemaVersion: 1, conversation: oldChat.conversation,
    branch: { id: root.id, conversationId: oldChat.conversation.id, title: root.title, turns: root.turns },
    draft: "recovered draft" });
  await mkdir(join(vault, "Dendrite"));
  await writeFile(join(vault, "Dendrite", "chat.json"), raw);
  const store = new ChatStore(vault, "Dendrite");
  const migrated = await store.load();
  assert.equal(await readFile(join(vault, "Dendrite", "chat.v1.json.bak"), "utf8"), raw);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.branches[0].turns[0].assistant.id, turn.assistant.id);
  assert.equal(migrated.branches[0].turns[0].assistant.status, "interrupted");
  assert.equal(migrated.branches[0].draft, "recovered draft");
  assert.deepEqual(await store.load(), migrated);
});

test("message canvas uses stable nodes, bounded viewport queries, and explicit context anchors", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const first = addTurn(root, "Question", "Answer");
  const child = forkBranch(chat, root, first.assistant.id);
  addTurn(child, "Follow up", "More");
  for (let i = 0; i < 3000; i++) addTurn(root, "Later", "More");
  const { nodes, edges } = conversationGraph(chat);
  assert.equal(nodes.length, 6006);
  assert.equal(new Set(nodes.map(node => node.id)).size, nodes.length);
  assert.ok(edges.some(edge => edge.from === first.assistant.id && edge.to === child.id));
  const viewport = new GraphViewport(nodes);
  const visible = viewport.query(0, 0, 500, 500);
  assert.equal(visible.length, 8);
  assert.deepEqual(new Set(visible.map(node => node.id)),
    new Set(nodes.filter(node => node.x <= 500 && node.y <= 500).map(node => node.id)));
  assert.equal(nodes[1].x, nodes[0].x);
  assert.ok(nodes[1].y > nodes[0].y);
  assert.ok(nodes[2].y - nodes[1].y < nodes[3].y - nodes[2].y);
  assert.equal(edges.find(edge => edge.to === first.assistant.id)?.kind, "reply");
  assert.ok(nodes.at(-3)!.x > nodes[0].x);
  assert.equal(nodes.at(-3)!.y, nodes[2].y);
  assert.equal(viewport.query(-2000, -1000, -100, -50).length, 0);
});

test("context wires detach without deleting data and structural merges stop at the selected anchor", async () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  const root = controller.root;
  const origin = addTurn(root, "shared prompt", "shared answer");
  const left = forkBranch(chat, root, origin.assistant.id);
  const right = forkBranch(chat, root, origin.assistant.id);
  const chosen = addTurn(left, "relevant prompt", "selected answer");
  addTurn(left, "detour", "excluded answer");
  const connection = controller.merge(right, left, chosen.assistant.id, chosen.assistant.content, "path");
  assert.throws(() => controller.merge(root, right, addTurn(right, "next", "reply").assistant.id, "cycle", "path"), /Invalid/u);
  const content = () => resolveMessages(chat, right).map(item => item.content);
  assert.deepEqual(content(), ["shared prompt", "shared answer", "relevant prompt", "selected answer", "next", "reply"]);
  controller.setContextLink(right, connection.id, false);
  assert.deepEqual(content(), ["shared prompt", "shared answer", "next", "reply"]);
  controller.setContextLink(right, "parent", false);
  assert.deepEqual(content(), ["next", "reply"]);
  const restored = parseChat(JSON.stringify(chat));
  assert.equal(restored.branches[2].detachedParent, true);
  assert.equal(restored.branches[2].merges[0].detached, true);
  assert.equal(conversationGraph(restored).edges.filter(edge => edge.detached).length, 2);
  controller.setContextLink(right, connection.id, true);
  assert.ok(content().includes("selected answer"));
  assert.equal(left.turns.length, 2);
  await controller.dispose();
});

test("moving either message node and removing a section persist without changing its context", async () => {
  const chat = newChat();
  const controller = new ChatController(chat, { save: async () => {} });
  const first = addTurn(controller.root, "prompt", "response");
  const branch = controller.fork(controller.root, first.assistant.id);
  const reply = addTurn(branch, "follow up", "answer");
  controller.setMessageNode(first.user.id, { x: -60, y: 80 });
  controller.setMessageNode(reply.assistant.id, { x: 730, y: -20 });
  controller.hideRootOnGraph(true);
  const saved = parseChat(JSON.stringify(chat));
  const visible = conversationGraph(saved);
  assert.equal(visible.sections.has(controller.root.id), false);
  assert.deepEqual(visible.nodes.find(node => node.id === reply.assistant.id)?.x, 730);
  assert.equal(visible.edges.some(edge => edge.from === first.assistant.id), false);
  assert.equal(conversationGraph(saved, true).nodes.find(node => node.id === first.user.id)?.y, 80);
  assert.deepEqual(resolveMessages(chat, branch).map(message => message.content), ["prompt", "response", "follow up", "answer"]);
  controller.archive(branch, true);
  assert.equal(conversationGraph(chat).nodes.length, 0);
  assert.equal(conversationGraph(chat, true).nodes.length, 6);
  await controller.dispose();
});

test("a paired turn is normalized and the merge draft becomes the next prompt on send", async () => {
  const controller = new ChatController(newChat(), { save: async () => {} });
  const root = controller.root;
  const base = addTurn(root, "root prompt", "root reply");
  const left = controller.fork(root, base.assistant.id);
  const right = controller.fork(root, base.assistant.id);
  const pair = addTurn(left, "details", "useful findings");
  controller.setMessageNode(pair.user.id, { x: 32, y: 70 });
  controller.setMessageNode(pair.assistant.id, { x: 120, y: 50 });
  const merge = controller.merge(right, left, pair.assistant.id, pair.assistant.content, "path", true);
  const first = conversationGraph(parseChat(JSON.stringify(controller.chat)));
  const question = first.nodes.find(node => node.id === pair.user.id)!;
  const answer = first.nodes.find(node => node.id === pair.assistant.id)!;
  assert.equal(question.x, answer.x);
  assert.equal(answer.y - question.y, pairGap);
  assert.equal(first.edges.find(edge => edge.id === merge.id)?.to, draftNodeId(right.id));
  assert.ok(resolveMessages(controller.chat, right).some(message => message.content === "useful findings"));
  const next = addTurn(right, "next prompt", "answer");
  assert.equal(conversationGraph(controller.chat).edges.find(edge => edge.id === merge.id)?.to, next.user.id);
  await controller.dispose();
});

test("edge and viewport geometry use the rendered bounds of larger and moved cards", () => {
  const chat = newChat();
  const root = conversationGraph(chat).nodes[0];
  assert.equal(root.width, headerWidth);
  assert.equal(root.height, headerHeight);
  const region = new GraphViewport([root]);
  assert.deepEqual(region.query(root.x + root.width - 1, root.y + root.height - 1, root.x + root.width + 5, root.y + root.height + 5), [root]);
  const upper = { x: 360, y: 10, width: 200, height: 86 };
  const lower = { x: 50, y: 220, width: 200, height: 86 };
  const card = edgeCurve(upper, lower, true, true, 1);
  assert.deepEqual(card.first, { x: 360, y: 53 });
  assert.deepEqual(card.last, { x: 250, y: 263 });
  assert.ok(card.controlA.x < card.first.x && card.controlB.x > card.last.x);
  assert.deepEqual(edgeCurve(upper, lower, false, false, 0.4).first, { x: 460, y: 53 });
});

test("long card titles expand the layout and stay visible along the bottom edge", () => {
  const chat = newChat();
  const branch = chat.branches[0];
  branch.title = "Длинное название ветки, которое полностью видно даже при переносе слов на несколько строк";
  const turn = addTurn(branch, "Question", "Answer");
  const id = randomUUID();
  chat.ui.documents = [{ id, path: "Documents/" + "Ш".repeat(80) + ".docx", x: -400, y: 0 }];
  const { nodes } = conversationGraph(chat);
  const header = nodes.find(node => node.id === branch.id)!;
  const document = nodes.find(node => node.id === id)!;
  const question = nodes.find(node => node.id === turn.user.id)!;
  assert.ok(header.height > headerHeight);
  assert.ok(question.y >= header.y + header.height + 24);
  assert.ok(document.height > headerHeight);
  assert.deepEqual(new GraphViewport(nodes).query(document.x, document.y + document.height - 1,
    document.x + 1, document.y + document.height + 1), [document]);
});

test("the graph draft can resolve the same history as a future fork without creating it", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const { assistant } = addTurn(root, "first question", "first reply");
  addTurn(root, "later question", "not part of the draft");
  const before = resolveHistory(chat, root, assistant.id);
  assert.equal(chat.branches.length, 1);
  const fork = forkBranch(chat, root, assistant.id, { start: 0, end: 0 });
  assert.deepEqual(resolveHistory(chat, fork), before);
});

test("full context retains interrupted text with a marker and keeps unanswered prompts", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const stopped = addTurn(root, "question", "partial answer");
  stopped.assistant.status = "error";
  const empty = addTurn(root, "retryable question", "");
  empty.assistant.status = "cancelled";
  assert.deepEqual(resolveHistory(chat, root), []);
  const full = resolveHistory(chat, root, undefined, true);
  assert.deepEqual(full.map(item => item.messages.map(message => message.content)), [
    ["question", "partial answer\n\n[Incomplete assistant reply]"], ["retryable question"],
  ]);
  const untilRetry = resolveHistory(chat, root, empty.user.id, true);
  assert.deepEqual(untilRetry.map(item => item.id), [stopped.assistant.id, empty.user.id]);
});

test("context edges are highlighted only between included nodes and while connected", () => {
  const edge = { id: "link", from: "source", to: "target", kind: "merge" as const };
  assert.equal(isContextEdge(edge, new Set(["source"])), false);
  assert.equal(isContextEdge(edge, new Set(["target"])), false);
  assert.ok(isContextEdge(edge, new Set(["source", "target"])));
  assert.equal(isContextEdge({ ...edge, detached: true }, new Set(["source", "target"])), false);
});

test("the graph can identify parent messages after the exact branching point", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const point = addTurn(root, "anchor question", "anchor reply");
  const later = addTurn(root, "later question", "later reply");
  const child = forkBranch(chat, root, point.user.id);
  assert.deepEqual([...messagesAfterFork(chat, child)], [point.assistant.id, later.user.id, later.assistant.id]);
  assert.deepEqual([...messagesAfterFork(chat, root, point.assistant.id)], [later.user.id, later.assistant.id]);
});

test("the next-message outline uses the future turn coordinates without creating a graph node", () => {
  const chat = newChat();
  const root = chat.branches[0];
  chat.ui.nodes[root.id] = { x: 250, y: 90 };
  addTurn(root, "First", "Reply");
  const before = conversationGraph(chat);
  const point = nextMessagePlacement(before.sections.get(root.id), new GraphViewport(before.nodes))!.position;
  assert.equal(before.nodes.some(node => node.x === point.x && node.y === point.y), false);
  const turn = addTurn(root, "Next", "Reply");
  const actual = conversationGraph(chat).nodes.find(node => node.id === turn.user.id);
  assert.deepEqual({ x: actual?.x, y: actual?.y }, point);
});

test("continuations follow a moved reply and leave room for the whole next pair", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const earlier = addTurn(root, "First", "Earlier reply");
  const latest = addTurn(root, "Second", "Moved reply");
  chat.ui.messageNodes = { [earlier.user.id]: { x: 510, y: 400 }, [latest.user.id]: { x: 510, y: 40 } };
  const graph = conversationGraph(chat);
  const placement = nextMessagePlacement(graph.sections.get(root.id), new GraphViewport(graph.nodes))!;
  assert.equal(placement.source.id, latest.assistant.id);
  assert.equal(placement.position.x, 510);
  assert.ok(placement.position.y >= 500 + nodeHeight + 12);
});

test("an edge that crosses the viewport remains discoverable with both endpoints outside", () => {
  const chat = newChat();
  const root = chat.branches[0];
  const turn = addTurn(root, "Question", "Answer");
  const graph = conversationGraph(chat);
  const edge = graph.edges.find(item => item.to === turn.user.id)!;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  nodes.get(root.id)!.x = -900;
  nodes.get(turn.user.id)!.x = 900;
  const view = { left: -50, right: 50, top: -50, bottom: 150 };
  assert.ok(new GraphEdgeViewport(graph.edges, nodes).query(view).includes(edge));
  const first = { x: -100, y: 40 }, last = { x: 200, y: 40 };
  assert.ok(curveOnScreen([first, last], 100, 80));
  assert.equal(curveOnScreen([first, { x: -40, y: 40 }], 100, 80), false);
  const near = edgeOpacity({ x: 0, y: 50 }, { x: 10, y: 70 }, view, 1, 0.82);
  const far = edgeOpacity(first, last, view, 1, 0.82);
  assert.ok(near > far);
  assert.ok(edgeOpacity(first, last, view, 0.05, 0.82) > 0);
});
