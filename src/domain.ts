import { randomUUID } from "node:crypto";
import { contextDocumentPath, contextLimits, maxDocuments, modes, scopedPath } from "./context-types.ts";
import type { ContextSettings, Summary } from "./context-types.ts";
import { usagePurposes } from "./usage.ts";
import type { TokenEstimate, UsageAttempt, UsageEvent } from "./usage.ts";

export type ReplyStatus = "streaming" | "complete" | "cancelled" | "error" | "interrupted";
export const providerIds = ["mock", "chatgpt", "codex", "external"] as const;
export type ProviderId = typeof providerIds[number];
export const isProviderId = (value: unknown): value is ProviderId => providerIds.some(id => id === value);
export type ErrorCode = "provider" | "timeout" | "auth" | "consent" | "quota" | "storageWrite";
export type Usage = { input: number; output: number; source: "mock" | "reported"; cached?: number; reasoning?: number };
export type Turn = {
  user: { id: string; role: "user"; content: string; createdAt: number; revisionOf?: string };
  assistant: {
    id: string;
    role: "assistant";
    content: string;
    createdAt: number;
    status: ReplyStatus;
    requestId: string;
    provider: ProviderId;
    model: string;
    error?: ErrorCode;
    usage?: Usage;
    usageAttempt?: UsageAttempt;
  };
};

export type Message = Turn["user"] | Turn["assistant"];
export type Anchor = { messageId: string; revision: 1; start: number; end: number; quote: string };
export type Merge = {
  id: string; sourceBranchId: string; sourceTitle: string; anchor: Anchor; snapshot: string; afterTurns: number; detached?: boolean; mode?: "path"; nextTurn?: boolean;
};
export type Branch = {
  id: string;
  title: string;
  parentId?: string;
  detachedParent?: boolean;
  forkKind?: "fork" | "revision";
  anchor?: Anchor;
  turns: Turn[];
  merges: Merge[];
  draft: string;
  archived: boolean;
  context?: ContextSettings;
  summary?: Summary;
  learning?: { conceptId: string };
  documents?: string[];
};
export type Scroll = { messageId?: string; offset: number; top: number };
export type Point = { x: number; y: number };
export type ContextDocument = Point & { id: string; path: string; vaultNote?: true; summaryOf?: string };
export type NodeLayout = Point & { group?: string };
export type Camera = Point & { scale: number };
export type Chat = {
  schemaVersion: 2;
  conversation: { id: string; rootBranchId: string; createdAt: number; projectId?: string };
  branches: Branch[];
  auxiliaryUsage?: UsageEvent[];
  ui: {
    activation: string[];
    scroll: Record<string, Scroll>;
    nodes: Record<string, NodeLayout>;
    messageNodes?: Record<string, Point>;
    memoryNodes?: Record<string, Point>;
    hideRootOnGraph?: boolean;
    documents?: ContextDocument[];
    camera?: Camera;
  };
};

export function newChat(): Chat {
  const id = randomUUID();
  const rootBranchId = randomUUID();
  return {
    schemaVersion: 2,
    conversation: { id, rootBranchId, createdAt: Date.now() },
    branches: [{ id: rootBranchId, title: "Dendrite", turns: [], draft: "", merges: [], archived: false }],
    ui: { activation: [rootBranchId], scroll: {}, nodes: {} },
  };
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const statuses = new Set(["streaming", "complete", "cancelled", "error", "interrupted"]);
const errors = new Set(["provider", "timeout", "auth", "consent", "quota", "storageWrite"]);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const coordinate = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e9;
const object = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);

export function validUsage(value: unknown): value is Usage {
  const { input, output, source, cached, reasoning } = record(value);
  return count(input) && count(output) && (source === "mock" || source === "reported")
    && (cached === undefined || (count(cached) && cached <= input))
    && (reasoning === undefined || (count(reasoning) && reasoning <= output));
}

function validEstimate(value: unknown): value is TokenEstimate {
  const { input, output } = record(value);
  return count(input) && (output === undefined || count(output));
}

function validUsageAttempt(value: unknown): value is UsageAttempt {
  const { dispatched, estimate } = record(value);
  return typeof dispatched === "boolean" && (estimate === undefined || validEstimate(estimate));
}

export function anchoredMessage(branch: Branch, messageId: string): Message | undefined {
  for (const { user, assistant } of branch.turns) {
    if (user.id === messageId) return user;
    if (assistant.id === messageId) return assistant;
  }
}

export function makeAnchor(message: Message, start = 0, end = message.content.length): Anchor {
  if (!count(start) || !count(end) || start > end || end > message.content.length
    || (message.role === "assistant" && message.status === "streaming")) throw new Error("Invalid message anchor");
  return { messageId: message.id, revision: 1, start, end, quote: message.content.slice(start, end) };
}

export function validContext(value: unknown): value is ContextSettings {
  const { mode, budget, reserve, folders, pins, excluded } = record(value);
  return modes.some(item => item === mode) && count(budget) && budget <= contextLimits.budget
    && count(reserve) && reserve <= contextLimits.budget && (budget === 0 || reserve < budget)
    && Array.isArray(folders) && folders.length <= contextLimits.folders
    && folders.every(path => typeof path === "string" && scopedPath(path))
    && Array.isArray(pins) && pins.length <= contextLimits.pins && pins.every(candidate => {
      const { path, memoryId } = record(candidate);
      return typeof path === "string" && scopedPath(path) && path.toLowerCase().endsWith(".md")
        && (memoryId === undefined || isId(memoryId));
    })
    && Array.isArray(excluded) && excluded.every(id => typeof id === "string" && id.length <= 1200);
}

function validSummary(value: unknown): value is Summary {
  const { text, ids, digest } = record(value);
  return typeof text === "string" && !!text.trim() && Buffer.byteLength(text) <= contextLimits.noteBytes
    && Array.isArray(ids) && ids.length > 0 && ids.every(isId) && new Set(ids).size === ids.length
    && typeof digest === "string" && /^[0-9a-f]{64}$/u.test(digest);
}

export function parseChat(raw: string): Chat {
  const source = record(JSON.parse(raw));
  const conversation = record(source.conversation);
  const legacy = source.schemaVersion === 1;
  const oldBranch = record(source.branch);
  if (legacy && oldBranch.conversationId !== conversation.id) throw new Error("Invalid conversation schema");
  const branches = legacy ? [{
    ...oldBranch, title: oldBranch.title === "" || (typeof oldBranch.title === "string" && !oldBranch.title.trim())
      ? "Dendrite" : oldBranch.title, merges: [], draft: source.draft, archived: false,
  }] : source.branches;
  const ui = legacy ? { activation: [conversation.rootBranchId], scroll: {}, nodes: {} } : record(source.ui);
  const ids = new Set<string>();
  function addId(value: unknown): boolean {
    if (typeof value !== "string" || !uuid.test(value) || ids.has(value.toLowerCase())) return false;
    ids.add(value.toLowerCase());
    return true;
  }
  function message(value: Record<string, unknown>, role: string): boolean {
    return addId(value.id) && value.role === role && typeof value.content === "string" && count(value.createdAt);
  }
  if ((!legacy && source.schemaVersion !== 2) || !addId(conversation.id) || !count(conversation.createdAt)
    || (conversation.projectId !== undefined && !isId(conversation.projectId))
    || !Array.isArray(branches) || !Array.isArray(ui.activation) || !object(ui.scroll) || !object(ui.nodes)) {
    throw new Error("Invalid conversation schema");
  }
  for (const candidate of branches) {
    const branch = record(candidate);
    if (!addId(branch.id) || typeof branch.title !== "string" || !branch.title.trim()
      || typeof branch.draft !== "string" || typeof branch.archived !== "boolean"
      || !Array.isArray(branch.turns) || !Array.isArray(branch.merges)) throw new Error("Invalid branch schema");
    if (branch.detachedParent !== undefined && typeof branch.detachedParent !== "boolean") throw new Error("Invalid parent link");
    if ((branch.context !== undefined && !validContext(branch.context))
      || (branch.summary !== undefined && !validSummary(branch.summary))
      || (branch.learning !== undefined && !isId(record(branch.learning).conceptId))) throw new Error("Invalid branch context");
    for (const turn of branch.turns) {
      const { user, assistant } = record(turn);
      const prompt = record(user);
      const reply = record(assistant);
      if (!message(prompt, "user") || !message(reply, "assistant") || !addId(reply.requestId)
        || (prompt.revisionOf !== undefined && (typeof prompt.revisionOf !== "string" || !uuid.test(prompt.revisionOf)))
        || typeof reply.status !== "string" || !statuses.has(reply.status)
        || !isProviderId(reply.provider)
        || typeof reply.model !== "string" || !reply.model
        || (reply.error !== undefined && (typeof reply.error !== "string" || !errors.has(reply.error)))
        || (reply.usage !== undefined && !validUsage(reply.usage))
        || (reply.usageAttempt !== undefined && !validUsageAttempt(reply.usageAttempt))) throw new Error("Invalid message schema");
    }
  }
  const result = { schemaVersion: 2, conversation, branches: branches as Branch[], ui } as Chat;
  if (legacy) {
    const { id, title, turns, draft, merges, archived } = result.branches[0];
    result.branches[0] = { id, title, turns, draft, merges, archived };
  }
  const byId = new Map(result.branches.map(branch => [branch.id, branch]));
  if (source.auxiliaryUsage !== undefined) {
    if (!Array.isArray(source.auxiliaryUsage)) throw new Error("Invalid usage schema");
    for (const entry of source.auxiliaryUsage) {
      const data = record(entry);
      if (!addId(data.requestId) || typeof data.branchId !== "string" || !byId.has(data.branchId)
        || !count(data.timestamp) || data.timestamp > 8.64e15 || typeof data.model !== "string" || !data.model
        || !isProviderId(data.provider)
        || !usagePurposes.some(purpose => purpose !== "chat" && purpose === data.purpose)
        || typeof data.status !== "string" || !statuses.has(data.status)
        || (data.usage !== undefined && !validUsage(data.usage))
        || (data.estimate !== undefined && !validEstimate(data.estimate))) throw new Error("Invalid usage event");
    }
    result.auxiliaryUsage = source.auxiliaryUsage as UsageEvent[];
  }
  const root = byId.get(result.conversation.rootBranchId);
  if (!root || root.parentId !== undefined || root.forkKind !== undefined || root.anchor !== undefined || root.archived) {
    throw new Error("Invalid root branch");
  }
  function checkAnchor(branch: Branch, value: unknown): Message {
    const anchor = record(value);
    const selected = typeof anchor.messageId === "string" ? anchoredMessage(branch, anchor.messageId) : undefined;
    if (!selected || anchor.revision !== 1 || !count(anchor.start) || !count(anchor.end)
      || anchor.start > anchor.end || anchor.end > selected.content.length
      || anchor.quote !== selected.content.slice(anchor.start, anchor.end)
      || (selected.role === "assistant" && selected.status === "streaming")) throw new Error("Invalid anchor");
    return selected;
  }
  for (const branch of result.branches) {
    if (branch !== root) {
      const parent = byId.get(branch.parentId ?? "");
      if (!parent || (branch.forkKind !== "fork" && branch.forkKind !== "revision")) throw new Error("Invalid parent");
      const selected = checkAnchor(parent, branch.anchor);
      if (branch.forkKind === "revision" && selected.role !== "user") throw new Error("Invalid revision");
    }
    for (const [index, turn] of branch.turns.entries()) {
      if (turn.user.revisionOf !== undefined && (index !== 0 || branch.forkKind !== "revision"
        || turn.user.revisionOf !== branch.anchor?.messageId)) throw new Error("Invalid revision");
    }
    let checkpoint = 0;
    const merged = new Set<string>();
    for (const candidate of branch.merges) {
      const merge = record(candidate);
      const from = typeof merge.sourceBranchId === "string" ? byId.get(merge.sourceBranchId) : undefined;
      if (!addId(merge.id) || !from || from === branch || typeof merge.sourceTitle !== "string"
        || (merge.nextTurn !== undefined && typeof merge.nextTurn !== "boolean")
        || (merge.mode !== undefined && merge.mode !== "path")
        || (merge.detached !== undefined && typeof merge.detached !== "boolean")
        || typeof merge.snapshot !== "string" || !merge.snapshot.trim()
        || !count(merge.afterTurns) || merge.afterTurns < checkpoint || merge.afterTurns > branch.turns.length) {
        throw new Error("Invalid merge");
      }
      const selected = checkAnchor(from, merge.anchor);
      if (merged.has(selected.id)) throw new Error("Duplicate merge");
      merged.add(selected.id);
      checkpoint = merge.afterTurns;
    }
  }
  const resolved = new Set([root.id]);
  for (const branch of result.branches) {
    const path = new Set<string>();
    let cursor = branch;
    while (!resolved.has(cursor.id)) {
      const parent = byId.get(cursor.parentId ?? "");
      if (!parent || path.has(cursor.id)) throw new Error("Branch cycle");
      path.add(cursor.id);
      cursor = parent;
    }
    for (const id of path) resolved.add(id);
  }

  const { activation, scroll, nodes, messageNodes, memoryNodes, hideRootOnGraph, documents, camera } = result.ui;
  if (!activation.length || new Set(activation).size !== activation.length
    || activation.some(id => !byId.has(id))) throw new Error("Invalid activation");
  for (const [id, value] of Object.entries(scroll)) {
    const branch = byId.get(id);
    const { messageId, offset, top } = record(value);
    if (!branch || !coordinate(offset) || !coordinate(top) || top < 0
      || (messageId !== undefined && (typeof messageId !== "string" || !anchoredMessage(branch, messageId)))) {
      throw new Error("Invalid scroll");
    }
  }
  for (const [id, value] of Object.entries(nodes)) {
    const { x, y, group } = record(value);
    if (!byId.has(id) || !coordinate(x) || !coordinate(y) || (group !== undefined && typeof group !== "string")) {
      throw new Error("Invalid node layout");
    }
  }
  const documentIds = new Set<string>(), documentPaths = new Set<string>();
  const summaries = new Map<string, string>();
  if (documents !== undefined) {
    if (!Array.isArray(documents) || documents.length > maxDocuments) throw new Error("Invalid document nodes");
    for (const entry of documents) {
      const { id, path, x, y, vaultNote, summaryOf } = record(entry);
      if (!isId(id) || !addId(id) || typeof path !== "string" || !contextDocumentPath(path)
        || documentPaths.has(path) || !coordinate(x) || !coordinate(y)
        || (vaultNote !== undefined && (vaultNote !== true || !/\.md$/iu.test(path)))) throw new Error("Invalid document node");
      if (summaryOf !== undefined) {
        if (!isId(summaryOf) || !/\.md$/iu.test(path) || summaries.has(summaryOf)) throw new Error("Invalid document summary");
        summaries.set(summaryOf, id);
      }
      documentIds.add(id);
      documentPaths.add(path);
    }
  }
  const summaryIds = new Set(summaries.values());
  for (const source of summaries.keys()) {
    if (!documentIds.has(source) || summaryIds.has(source)) throw new Error("Invalid document summary source");
  }
  for (const branch of result.branches) {
    const links = branch.documents;
    if (links !== undefined && (!Array.isArray(links) || links.length > contextLimits.pins
      || new Set(links).size !== links.length || links.some(id => !documentIds.has(id)))) throw new Error("Invalid document links");
  }
  if (hideRootOnGraph !== undefined && typeof hideRootOnGraph !== "boolean") throw new Error("Invalid visibility");
  for (const layout of [messageNodes, memoryNodes]) {
    if (layout === undefined) continue;
    if (!object(layout) || Object.entries(layout).some(([id, point]) =>
      !isId(id) || !coordinate(point?.x) || !coordinate(point?.y))) throw new Error("Invalid node positions");
  }
  if (messageNodes) {
    // Older builds saved note positions alongside message positions. Note IDs come from Markdown and may be absent here.
    const messageIds = new Set(result.branches.flatMap(branch => branch.turns.flatMap(turn => [turn.user.id, turn.assistant.id])));
    for (const [id, point] of Object.entries(messageNodes)) {
      if (messageIds.has(id)) continue;
      (result.ui.memoryNodes ??= {})[id] ??= point;
      delete messageNodes[id];
    }
  }
  if (camera !== undefined && (!coordinate(camera?.x) || !coordinate(camera?.y)
    || !Number.isFinite(camera?.scale) || camera.scale < 0.01 || camera.scale > 3)) throw new Error("Invalid camera");
  return result;
}
