import { randomUUID } from "node:crypto";

export type ReplyStatus = "streaming" | "complete" | "cancelled" | "error" | "interrupted";
export type ErrorCode = "provider" | "timeout" | "auth" | "consent" | "quota" | "storageWrite";
export type Usage = { input: number; output: number; source: "mock" | "reported" };
export type Turn = {
  user: { id: string; role: "user"; content: string; createdAt: number };
  assistant: {
    id: string;
    role: "assistant";
    content: string;
    createdAt: number;
    status: ReplyStatus;
    requestId: string;
    provider: "mock" | "chatgpt";
    model: string;
    error?: ErrorCode;
    usage?: Usage;
  };
};

export type Chat = {
  schemaVersion: 1;
  conversation: { id: string; rootBranchId: string; createdAt: number };
  branch: { id: string; conversationId: string; title: string; turns: Turn[] };
  draft: string;
};

export function newChat(): Chat {
  const id = randomUUID();
  const rootBranchId = randomUUID();
  return {
    schemaVersion: 1,
    conversation: { id, rootBranchId, createdAt: Date.now() },
    branch: { id: rootBranchId, conversationId: id, title: "Dendrite", turns: [] },
    draft: "",
  };
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const statuses = new Set(["streaming", "complete", "cancelled", "error", "interrupted"]);
const errors = new Set(["provider", "timeout", "auth", "consent", "quota", "storageWrite"]);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function validUsage(value: unknown): value is Usage {
  const { input, output, source } = record(value);
  return count(input) && count(output) && (source === "mock" || source === "reported");
}

export function parseChat(raw: string): Chat {
  const chat = record(JSON.parse(raw));
  const conversation = record(chat.conversation);
  const branch = record(chat.branch);
  const ids = new Set<string>();
  function addId(value: unknown): boolean {
    if (typeof value !== "string" || !uuid.test(value) || ids.has(value.toLowerCase())) return false;
    ids.add(value.toLowerCase());
    return true;
  }
  function message(value: Record<string, unknown>, role: string): boolean {
    return addId(value.id) && value.role === role && typeof value.content === "string" && count(value.createdAt);
  }
  if (chat.schemaVersion !== 1 || typeof chat.draft !== "string"
    || !addId(conversation.id) || !count(conversation.createdAt) || !addId(branch.id)
    || conversation.rootBranchId !== branch.id || branch.conversationId !== conversation.id
    || typeof branch.title !== "string" || !Array.isArray(branch.turns)) {
    throw new Error("Invalid conversation schema");
  }
  for (const turn of branch.turns) {
    const { user, assistant } = record(turn);
    const reply = record(assistant);
    if (!message(record(user), "user") || !message(reply, "assistant") || !addId(reply.requestId)
      || typeof reply.status !== "string" || !statuses.has(reply.status)
      || (reply.provider !== "mock" && reply.provider !== "chatgpt")
      || typeof reply.model !== "string" || !reply.model
      || (reply.error !== undefined && (typeof reply.error !== "string" || !errors.has(reply.error)))
      || (reply.usage !== undefined && !validUsage(reply.usage))) {
      throw new Error("Invalid message schema");
    }
  }
  return chat as Chat;
}
