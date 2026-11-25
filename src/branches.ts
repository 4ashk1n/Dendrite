import { randomUUID } from "node:crypto";
import { anchoredMessage, makeAnchor } from "./domain.ts";
import type { Branch, Chat, Merge } from "./domain.ts";
import type { Request } from "./provider.ts";

export function visiblePages(activation: readonly string[], narrow: boolean): string[] {
  return activation.slice(narrow ? -1 : -2);
}

export function lineage(chat: Chat, branch: Branch): Branch[] {
  const byId = new Map(chat.branches.map(item => [item.id, item]));
  const path: Branch[] = [];
  const visited = new Set<string>();
  let cursor: Branch | undefined = branch;
  while (cursor) {
    if (visited.has(cursor.id)) throw new Error("Branch cycle");
    visited.add(cursor.id);
    path.push(cursor);
    if (cursor.id === chat.conversation.rootBranchId) return path.reverse();
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  throw new Error("Missing ancestor");
}

export function forkBranch(chat: Chat, parent: Branch, messageId: string,
  options: { start?: number; end?: number; revision?: boolean } = {}): Branch {
  const message = anchoredMessage(parent, messageId);
  if (!chat.branches.includes(parent) || !message || (options.revision && message.role !== "user")) {
    throw new Error("Invalid fork");
  }
  const anchor = makeAnchor(message, options.start, options.end);
  const title = (anchor.quote || message.content).trim().split(/\s+/u).slice(0, 7).join(" ").slice(0, 64);
  const branch: Branch = {
    id: randomUUID(), title: title || "Dendrite", parentId: parent.id, anchor,
    forkKind: options.revision ? "revision" : "fork", turns: [], merges: [],
    draft: options.revision ? message.content : "", archived: false,
  };
  chat.branches.push(branch);
  return branch;
}

export function mergeSnapshot(chat: Chat, target: Branch, source: Branch, messageId: string, snapshot: string): Merge {
  const message = anchoredMessage(source, messageId);
  if (!chat.branches.includes(target) || !chat.branches.includes(source) || source === target || target.archived
    || !message || !snapshot.trim() || target.merges.some(merge => merge.anchor.messageId === messageId)) {
    throw new Error("Invalid or duplicate merge");
  }
  const merge: Merge = {
    id: randomUUID(), sourceBranchId: source.id, sourceTitle: source.title,
    anchor: makeAnchor(message), snapshot: snapshot.trim(), afterTurns: target.turns.length,
  };
  target.merges.push(merge);
  return merge;
}

export function resolveMessages(chat: Chat, branch: Branch): Request["messages"] {
  const path = lineage(chat, branch);
  const messages: Request["messages"] = [];
  const merged = new Set<string>();
  for (const [index, ancestor] of path.entries()) {
    const cutoff = path[index + 1]?.anchor?.messageId;
    const replacement = path[index + 1]?.forkKind === "revision";
    let mergeIndex = 0;
    for (let turnIndex = 0; turnIndex <= ancestor.turns.length; turnIndex++) {
      while (ancestor.merges[mergeIndex]?.afterTurns === turnIndex) {
        const merge = ancestor.merges[mergeIndex++];
        if (!merged.has(merge.anchor.messageId)) {
          merged.add(merge.anchor.messageId);
          messages.push({
            role: "user",
            content: JSON.stringify({
              kind: "merged_context", sourceBranch: merge.sourceTitle, sourceMessageId: merge.anchor.messageId,
              excerpt: merge.snapshot,
            }),
          });
        }
      }
      const turn = ancestor.turns[turnIndex];
      if (!turn) break;
      if (turn.user.id === cutoff) {
        if (!replacement) messages.push({ role: "user", content: turn.user.content });
        break;
      }
      if (turn.assistant.id === cutoff || turn.assistant.status === "complete") {
        messages.push({ role: "user", content: turn.user.content }, { role: "assistant", content: turn.assistant.content });
      }
      if (turn.assistant.id === cutoff) break;
    }
  }
  return messages;
}
