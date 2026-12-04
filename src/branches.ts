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

export function canLinkPath(chat: Chat, target: Branch, source: Branch) {
  const byId = new Map(chat.branches.map(branch => [branch.id, branch]));
  const queue = [source.id];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.pop()!;
    if (id === target.id) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    const branch = byId.get(id);
    if (!branch) continue;
    if (branch.parentId) queue.push(branch.parentId);
    for (const merge of branch.merges) if (merge.mode === "path") queue.push(merge.sourceBranchId);
  }
  return true;
}

export function mergeSnapshot(chat: Chat, target: Branch, source: Branch, messageId: string,
  snapshot: string, mode?: "path", nextTurn = false): Merge {
  const message = anchoredMessage(source, messageId);
  if (!chat.branches.includes(target) || !chat.branches.includes(source) || source === target || target.archived
    || !message || !snapshot.trim() || (mode === "path" && !canLinkPath(chat, target, source))
    || target.merges.some(merge => merge.anchor.messageId === messageId)) {
    throw new Error("Invalid or duplicate merge");
  }
  const merge: Merge = {
    id: randomUUID(), sourceBranchId: source.id, sourceTitle: source.title,
    anchor: makeAnchor(message), snapshot: snapshot.trim(), afterTurns: target.turns.length, mode, ...(nextTurn ? { nextTurn } : {}),
  };
  target.merges.push(merge);
  return merge;
}

export type HistoryItem = {
  id: string; branchId: string; kind: "history" | "merge";
  messages: (Request["messages"][number] & { id: string })[];
};

export function messagesAfterFork(chat: Chat, branch: Branch, prospectiveAnchor?: string) {
  const ids = new Set<string>();
  const path = lineage(chat, branch);
  for (let index = path.length - 1; index >= 0; index--) {
    const owner = path[index];
    const child = path[index + 1];
    if (child?.detachedParent) break;
    const cutoff = child?.anchor?.messageId ?? (owner === branch ? prospectiveAnchor : undefined);
    if (!cutoff) continue;
    let after = false;
    for (const turn of owner.turns) for (const message of [turn.user, turn.assistant]) {
      if (after) ids.add(message.id);
      else if (message.id === cutoff) after = true;
    }
  }
  return ids;
}

type HistoryPath = { branch: Branch; anchor?: string };
type HistoryTask = HistoryItem | HistoryPath;

function historyPath(chat: Chat, target: HistoryPath, branches: Map<string, Branch>, includeIncomplete: boolean): HistoryTask[] {
  const { branch } = target;
  const lineagePath = lineage(chat, branch);
  let boundary = lineagePath.length - 1;
  while (boundary > 0 && !lineagePath[boundary].detachedParent) boundary--;
  const path = lineagePath.slice(Math.max(0, boundary));
  const history: HistoryTask[] = [];
  for (const [index, ancestor] of path.entries()) {
    const cutoff = path[index + 1]?.anchor?.messageId ?? (ancestor === branch ? target.anchor : undefined);
    const replacement = path[index + 1]?.forkKind === "revision";
    let mergeIndex = 0;
    for (let turnIndex = 0; turnIndex <= ancestor.turns.length; turnIndex++) {
      while (ancestor.merges[mergeIndex]?.afterTurns === turnIndex) {
        const merge = ancestor.merges[mergeIndex++];
        if (merge.detached) continue;
        const source = branches.get(merge.sourceBranchId);
        if (merge.mode === "path" && source) {
          history.push({ branch: source, anchor: merge.anchor.messageId });
        } else {
          history.push({
            id: merge.id, branchId: ancestor.id, kind: "merge",
            messages: [{
              id: merge.id, role: "user", content: JSON.stringify({
                kind: "merged_context", sourceBranch: merge.sourceTitle, sourceMessageId: merge.anchor.messageId,
                excerpt: merge.snapshot,
              }),
            }],
          });
        }
      }
      const turn = ancestor.turns[turnIndex];
      if (!turn) break;
      if (turn.user.id === cutoff) {
        if (!replacement) history.push({ id: turn.user.id, branchId: ancestor.id, kind: "history",
          messages: [{ id: turn.user.id, role: "user", content: turn.user.content }] });
        break;
      }
      const complete = turn.assistant.status === "complete";
      const stopped = includeIncomplete && turn.assistant.status !== "streaming";
      if (turn.assistant.id === cutoff || complete || stopped) {
        const messages: HistoryItem["messages"] = [{ id: turn.user.id, role: "user", content: turn.user.content }];
        if (complete || (!includeIncomplete && turn.assistant.id === cutoff) || turn.assistant.content.trim()) messages.push({
          id: turn.assistant.id, role: "assistant",
          content: turn.assistant.content + (!complete && includeIncomplete ? "\n\n[Incomplete assistant reply]" : ""),
        });
        history.push({ id: turn.assistant.id, branchId: ancestor.id, kind: "history", messages });
      }
      if (turn.assistant.id === cutoff) break;
    }
  }
  return history;
}

export function resolveHistory(chat: Chat, branch: Branch, anchor?: string, includeIncomplete = false): HistoryItem[] {
  const branches = new Map(chat.branches.map(item => [item.id, item]));
  const tasks: HistoryTask[] = [{ branch, anchor }];
  const visited = new Set<string>();
  const messages = new Set<string>();
  const snapshots = new Set<string>();
  const result: HistoryItem[] = [];
  while (tasks.length) {
    const item = tasks.pop()!;
    if ("branch" in item) {
      const key = item.branch.id + ":" + (item.anchor ?? "");
      if (visited.has(key)) continue;
      visited.add(key);
      const next = historyPath(chat, item, branches, includeIncomplete);
      for (let index = next.length - 1; index >= 0; index--) tasks.push(next[index]);
    } else if (item.kind === "merge") {
      const merge = branches.get(item.branchId)?.merges.find(candidate => candidate.id === item.id);
      if (merge && !snapshots.has(merge.anchor.messageId)) {
        snapshots.add(merge.anchor.messageId);
        result.push(item);
      }
    } else {
      const unique = item.messages.filter(message => {
        if (messages.has(message.id)) return false;
        messages.add(message.id);
        return true;
      });
      if (unique.length) result.push({ ...item, messages: unique });
    }
  }
  return result;
}

export function resolveMessages(chat: Chat, branch: Branch): Request["messages"] {
  return resolveHistory(chat, branch).flatMap(item => item.messages.map(({ role, content }) => ({ role, content })));
}
