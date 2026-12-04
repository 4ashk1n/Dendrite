import type { Branch, Chat, ContextDocument, Message, Point } from "./domain.ts";
import { markdownLabel, safeMarkdown } from "./markdown.ts";

export const nodeWidth = 200;
export const nodeHeight = 86;
export const headerWidth = 242;
export const headerHeight = 106;

export const documentTitle = (path: string) => path.split("/").at(-1) ?? path;
export type TitleMeasure = (text: string) => number;

export function graphTitleHeight(title: string, measure: TitleMeasure = text => Array.from(text).length * 12,
  branch = false, subtitle = false) {
  // Both title card styles provide at least 206 px between their inline borders.
  const limit = 200;
  let lines = 1, used = 0;
  const space = measure(" ");
  for (const word of title.split(/\s+/u)) {
    const width = measure(word);
    if (used && used + space + width > limit) { lines++; used = 0; }
    if (used) used += space;
    if (width > limit) {
      for (const char of word) {
        const charWidth = measure(char);
        if (used + charWidth > limit) { lines++; used = 0; }
        used += charWidth;
      }
    } else used += width;
  }
  return Math.max(branch ? headerHeight : nodeHeight, 52 + 24 * lines + (subtitle ? 40 : 0));
}

export type GraphNode = Point & {
  branch: Branch; width: number; height: number; group?: string;
};
export type GraphEdge = { id: string; from: string; to: string; kind: "branch" | "revision" | "merge" };
export type GraphGroup = Point & { id: string; label: string; width: number; height: number };

export function graphProjection(chat: Chat) {
  const branches = new Map(chat.branches.map(branch => [branch.id, branch]));
  const levels = new Map([[chat.conversation.rootBranchId, 0]]);
  const rows = new Map<number, number>();
  const groupsByLabel = new Map<string, GraphGroup>();
  const edges: GraphEdge[] = [];
  const nodes = chat.branches.map(branch => {
    const path: Branch[] = [];
    const visited = new Set<string>();
    let cursor: Branch | undefined = branch;
    while (cursor && !levels.has(cursor.id)) {
      if (visited.has(cursor.id)) throw new Error("Branch cycle");
      visited.add(cursor.id);
      path.push(cursor);
      cursor = branches.get(cursor.parentId ?? "");
    }
    let depth = cursor ? levels.get(cursor.id)! : 0;
    for (const child of path.reverse()) levels.set(child.id, ++depth);
    const row = rows.get(depth) ?? 0;
    rows.set(depth, row + 1);
    const layout = chat.ui.nodes[branch.id];
    const node: GraphNode = {
      branch, x: layout?.x ?? depth * 250, y: layout?.y ?? row * 116,
      width: nodeWidth, height: nodeHeight, group: layout?.group,
    };
    if (branch.parentId && branch.forkKind) {
      edges.push({ id: "fork-" + branch.id, from: branch.parentId, to: branch.id,
        kind: branch.forkKind === "fork" ? "branch" : "revision" });
    }
    for (const merge of branch.merges) edges.push({
      id: merge.id, from: merge.sourceBranchId, to: branch.id, kind: "merge",
    });
    if (node.group) {
      const group = groupsByLabel.get(node.group);
      const left = node.x - 20;
      const top = node.y - 38;
      const right = node.x + node.width + 20;
      const bottom = node.y + node.height + 20;
      if (group) {
        const groupRight = Math.max(group.x + group.width, right);
        const groupBottom = Math.max(group.y + group.height, bottom);
        group.x = Math.min(group.x, left);
        group.y = Math.min(group.y, top);
        group.width = groupRight - group.x;
        group.height = groupBottom - group.y;
      } else {
        groupsByLabel.set(node.group, {
          id: "group-" + groupsByLabel.size, label: node.group, x: left, y: top,
          width: right - left, height: bottom - top,
        });
      }
    }
    return node;
  });
  return { nodes, edges, groups: [...groupsByLabel.values()] };
}

import type { MemoryRecord } from "./memory.ts";

export type ConversationChatNode = GraphNode & { id: string; message?: Message; mateId?: string; draft?: boolean; document?: undefined; memory?: undefined };
export type ConversationNode = ConversationChatNode | (Point & {
  id: string; width: number; height: number; document: ContextDocument; memory?: MemoryRecord; branch?: undefined; message?: undefined; mateId?: undefined; draft?: undefined; group?: undefined;
});
export const branchPalette = [
  ["--color-purple", "#8658c8"], ["--color-cyan", "#0395a5"],
  ["--color-green", "#3b9f5e"], ["--color-orange", "#cc7620"],
] as const;
export function graphNodeHue(node: ConversationNode, branchIndex = 0): readonly [string, string] {
  if (node.memory) return ["--color-pink", "#bd619e"];
  if (node.document) return ["--color-yellow", "#a97825"];
  return branchPalette[branchIndex % branchPalette.length];
}

export type ConversationEdge = Omit<GraphEdge, "kind"> & {
  kind: GraphEdge["kind"] | "message" | "reply" | "document" | "memory-origin" | "memory-link" | "memory-context" | "document-summary"; detached?: boolean; path?: boolean;
};

export function isContextEdge(edge: ConversationEdge, sources: Pick<ReadonlySet<string>, "has">) {
  return !edge.detached && sources.has(edge.from) && sources.has(edge.to);
}

/** Sorted card rows bound the work done when panning or zooming. */
export class GraphViewport {
  private readonly rows: [number, ConversationNode[]][];
  private maxHeight = 0;

  constructor(nodes: ConversationNode[]) {
    const rows = new Map<number, ConversationNode[]>();
    for (const node of nodes) {
      this.maxHeight = Math.max(this.maxHeight, node.height);
      let row = rows.get(node.y);
      if (!row) rows.set(node.y, row = []);
      row.push(node);
    }
    this.rows = [...rows].sort(([a], [b]) => a - b);
    for (const [, row] of this.rows) row.sort((a, b) => a.x - b.x);
  }

  query(left: number, top: number, right: number, bottom: number) {
    const visible: ConversationNode[] = [];
    for (let i = this.lowerBound(this.rows, top - this.maxHeight, row => row[0]); i < this.rows.length; i++) {
      const [y, row] = this.rows[i];
      if (y > bottom) break;
      for (let j = this.lowerBound(row, left - headerWidth, node => node.x); j < row.length && row[j].x <= right; j++) {
        const node = row[j];
        if (node.x + node.width >= left && node.y + node.height >= top) visible.push(node);
      }
    }
    return visible;
  }

  private lowerBound<T>(items: T[], coordinate: number, value: (item: T) => number) {
    let start = 0, end = items.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (value(items[middle]) < coordinate) start = middle + 1;
      else end = middle;
    }
    return start;
  }
}

export const draftNodeId = (branchId: string) => "draft-" + branchId;
export const pairGap = 100;

export function nextMessagePlacement(section: ConversationChatNode[] | undefined, index: GraphViewport) {
  const tail = section?.at(-1);
  const source = tail?.draft ? section?.at(-2) : tail;
  if (!source) return;
  const { x } = source;
  const gap = source.message ? 46 : 24;
  let y = source.y + source.height + gap;
  const limit = 1e9 - pairGap;
  while (y <= limit) {
    const obstacles = index.query(x - 12, y - 12, x + nodeWidth + 12, y + pairGap + nodeHeight + 12)
      .filter(node => !node.draft);
    if (!obstacles.length) return { source, position: { x, y } };
    y = obstacles.reduce((bottom, node) => Math.max(bottom, node.y + node.height + 13), y);
  }
  return { source, position: { x, y: limit } };
}

export function conversationGraph(chat: Chat, showArchived = false, memory: MemoryRecord[] = [], measure?: TitleMeasure) {
  const base = graphProjection(chat);
  const nodes: ConversationNode[] = [];
  const edges: ConversationEdge[] = [];
  const points = new Map<string, Point>();
  const sections = new Map<string, ConversationChatNode[]>();

  const children = new Map<string | undefined, GraphNode[]>();
  for (const node of base.nodes) {
    const siblings = children.get(node.branch.parentId) ?? [];
    siblings.push(node);
    children.set(node.branch.parentId, siblings);
  }
  const queue = [...children.get(undefined) ?? []];
  const columns = new Map<string, number>();
  let nextLane = 0;
  for (let column = 0; column < queue.length; column++) {
    const node = queue[column];
    const { branch } = node;
    for (const child of children.get(branch.id) ?? []) queue.push(child);
    const anchor = branch.anchor && points.get(branch.anchor.messageId);
    const saved = chat.ui.nodes[branch.id];
    const lane = Math.max(nextLane, branch.parentId ? (columns.get(branch.parentId) ?? 0) + 320 : 0);
    nextLane = lane + 320;
    const defaultY = anchor?.y ?? 0;
    const height = graphTitleHeight(markdownLabel(branch.title), measure, true, !!node.group);
    const header = { ...node, id: branch.id, x: saved?.x ?? lane, y: saved?.y ?? defaultY, width: headerWidth, height };
    const firstTurn = height + 24;
    const turnY = (index: number) => firstTurn + index * 232;
    columns.set(branch.id, lane);
    const section: ConversationChatNode[] = [header];
    let previous = branch.id;
    for (const [turnIndex, turn] of branch.turns.entries()) {
      const savedUser = chat.ui.messageNodes?.[turn.user.id];
      const savedReply = chat.ui.messageNodes?.[turn.assistant.id];
      const top = savedUser ?? (savedReply && { x: savedReply.x, y: savedReply.y - pairGap })
        ?? { x: header.x, y: header.y + turnY(turnIndex) };
      for (const message of [turn.user, turn.assistant]) {
        const reply = message.role === "assistant";
        const point = { x: top.x, y: top.y + (reply ? pairGap : 0) };
        section.push({ ...header, ...point, id: message.id, width: nodeWidth, height: nodeHeight, message, mateId: reply ? turn.user.id : turn.assistant.id });
        points.set(message.id, { x: lane, y: defaultY + turnY(turnIndex) + (reply ? pairGap : 0) });
        edges.push({ id: "next-" + message.id, from: previous, to: message.id, kind: message.role === "assistant" ? "reply" : "message" });
        previous = message.id;
      }
    }
    const next = { x: header.x, y: header.y + turnY(branch.turns.length) };
    if (!showArchived && (branch.archived || (branch.id === chat.conversation.rootBranchId && chat.ui.hideRootOnGraph))) continue;
    if (branch.merges.some(merge => merge.nextTurn && merge.afterTurns === branch.turns.length)) {
      const id = draftNodeId(branch.id);
      section.push({ ...header, ...next, id, width: nodeWidth, height: nodeHeight, draft: true });
      edges.push({ id: "next-" + id, from: previous, to: id, kind: "message" });
    }
    sections.set(branch.id, section);
    for (const item of section) nodes.push(item);
    if (branch.parentId && branch.anchor) edges.push({
      id: "fork-" + branch.id, from: branch.anchor.messageId, to: branch.id,
      kind: branch.forkKind === "revision" ? "revision" : "branch", detached: branch.detachedParent,
    });
    for (const merge of branch.merges) edges.push({
      id: merge.id, from: merge.anchor.messageId,
      to: merge.nextTurn ? branch.turns[merge.afterTurns]?.user.id ?? draftNodeId(branch.id) : branch.id, kind: "merge", detached: merge.detached, path: merge.mode === "path",
    });
  }
  const documents = chat.ui.documents ?? [];
  for (const document of documents) nodes.push({ ...document, document, width: headerWidth,
    height: graphTitleHeight(documentTitle(document.path), measure) });
  for (const { id, summaryOf } of documents) {
    if (summaryOf) edges.push({ id: "summary-" + id, from: summaryOf, to: id, kind: "document-summary" });
  }
  for (const branch of chat.branches) {
    for (const id of branch.documents ?? []) {
      edges.push({ id: "document-" + id + "-" + branch.id, from: id, to: branch.id, kind: "document" });
    }
  }
  const chatNodes = new Map(nodes.map(node => [node.id, node]));
  const pinned = new Set(chat.branches.filter(branch => chatNodes.has(branch.id))
    .flatMap(branch => branch.context?.pins.flatMap(pin => pin.memoryId ? [pin.memoryId] : []) ?? []));
  const selected = memory.filter(note => pinned.has(note.id) || note.id === chat.conversation.projectId
    || note.projectId !== undefined && note.projectId === chat.conversation.projectId
    || note.sources.some(source => chatNodes.has(source.branchId)));
  const originIds = new Map(selected.map(note => [note.id, note.sources.flatMap(source => {
    if (!chatNodes.get(source.branchId)) return [];
    return [source.messageId && chatNodes.has(source.messageId) ? source.messageId : source.branchId];
  })]));
  const left = nodes.reduce((value, node) => Math.min(value, node.x), 0) - headerWidth - 64;
  const notesByOrigin = selected.map(note => ({ note, y: chatNodes.get(originIds.get(note.id)?.[0] ?? "")?.y ?? 0 }))
    .sort((a, b) => a.y - b.y);
  let nextNoteY = -Infinity;
  for (const { note, y } of notesByOrigin) {
    const id = "memory-" + note.id;
    const height = graphTitleHeight(note.title, measure);
    const saved = chat.ui.memoryNodes?.[note.id];
    const position = saved ?? { x: left, y: Math.max(Math.round(y / 110) * 110, nextNoteY) };
    if (!saved) nextNoteY = position.y + height + 24;
    nodes.push({ id, ...position, width: headerWidth, height,
      document: { id, path: note.path, ...position }, memory: note });
    for (const from of new Set(originIds.get(note.id))) edges.push({ id: "origin-" + from + "-" + id, from, to: id, kind: "memory-origin" });
    const related = new Set([...note.links, ...(note.projectId ? [note.projectId] : [])]);
    for (const linked of related) edges.push({ id: "wiki-" + id + "-" + linked, from: id, to: "memory-" + linked, kind: "memory-link" });
  }
  for (const branch of chat.branches) {
    for (const pin of branch.context?.pins ?? []) {
      if (!pin.memoryId) continue;
      const from = "memory-" + pin.memoryId;
      const detached = branch.context?.excluded.includes("memory:" + pin.memoryId) ||
        branch.context?.mode === "minimal" || branch.context?.mode === "isolated";
      edges.push({ id: "memory-context-" + from + "-" + branch.id, from, to: branch.id, kind: "memory-context", detached });
    }
  }
  const pending = nodes.filter(node => node.draft);
  if (pending.length) {
    const index = new GraphViewport(nodes);
    for (const node of pending) {
      const placement = node.branch && nextMessagePlacement(sections.get(node.branch.id), index);
      if (placement) Object.assign(node, placement.position);
    }
  }
  const ids = new Set(nodes.map(node => node.id));
  const groups = new Set(nodes.flatMap(node => node.group ? [node.group] : []));
  return { nodes, edges: edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)),
    groups: base.groups.filter(group => groups.has(group.label)), sections };
}

export function graphBounds(nodes: Iterable<Pick<GraphNode, "x" | "y" | "width" | "height">>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    left = Math.min(left, node.x);
    top = Math.min(top, node.y);
    right = Math.max(right, node.x + node.width);
    bottom = Math.max(bottom, node.y + node.height);
  }
  return Number.isFinite(left) ? { left, top, right, bottom } : undefined;
}

function canvasText(text: string): string {
  // Exported cards are inert previews, including when opened in native Canvas.
  return safeMarkdown(text.replace(/\s+/gu, " ").replace(/[[\]`]/gu, "\\$&"));
}

export function canvasProjection(chat: Chat, labels: Record<GraphEdge["kind"], string>, messages?: { user: string; assistant: string }) {
  const bounds = ({ x, y, width, height }: Pick<GraphNode, "x" | "y" | "width" | "height">) =>
    ({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
  if (messages) {
    const graph = conversationGraph(chat);
    return {
      nodes: [...graph.groups.map(group => ({ id: group.id, type: "group", ...bounds(group), label: group.label })),
        ...graph.nodes.map(node => ({
        id: node.id, type: "text", ...bounds(node),
        text: node.document ? canvasText(node.document.path) : node.message ? messages[node.message.role] + "\n\n" + canvasText(node.message.content.slice(0, 160))
          : canvasText(node.branch.title),
        }))],
      edges: graph.edges.filter(edge => !edge.detached).map(edge => ({
        id: edge.id, fromNode: edge.from, toNode: edge.to, toEnd: "arrow",
        ...(edge.kind === "document" ? { color: "3" } : edge.kind === "branch" || edge.kind === "revision" || edge.kind === "merge"
          ? { label: labels[edge.kind], color: { branch: "5", revision: "6", merge: "2" }[edge.kind] } : {}),
      })),
    };
  }
  const { nodes, groups, edges } = graphProjection(chat);
  return {
    nodes: [
      ...groups.map(group => ({ id: group.id, type: "group", ...bounds(group), label: group.label })),
      ...nodes.map(node => ({
        id: node.branch.id, type: "text", ...bounds(node),
        text: canvasText(node.branch.title) + (node.branch.anchor?.quote
          ? "\n\n" + canvasText(node.branch.anchor.quote.slice(0, 140)) : ""),
      })),
    ],
    edges: edges.map(edge => ({
      id: edge.id, fromNode: edge.from, toNode: edge.to, toEnd: "arrow",
      label: labels[edge.kind], color: { branch: "5", revision: "6", merge: "2" }[edge.kind],
    })),
  };
}

type Bounds = Pick<GraphNode, "x" | "y" | "width" | "height">;

export function edgeCurve(from: Bounds, to: Bounds, fromCard: boolean, toCard: boolean, scale: number) {
  const cx = from.x + from.width / 2, cy = from.y + from.height / 2;
  const tx = to.x + to.width / 2, ty = to.y + to.height / 2;
  const dx = tx - cx, dy = ty - cy;
  const horizontal = Math.abs(dx) > Math.abs(dy) * 0.8;
  const normal = horizontal ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
  const first = { x: cx + (fromCard ? from.width / 2 * normal.x : 0), y: cy + (fromCard ? from.height / 2 * normal.y : 0) };
  const last = { x: tx - (toCard ? to.width / 2 * normal.x : 0), y: ty - (toCard ? to.height / 2 * normal.y : 0) };
  const bend = Math.min(108 / scale, Math.hypot(last.x - first.x, last.y - first.y) * 0.44);
  return { first, last, normal,
    controlA: { x: first.x + bend * normal.x, y: first.y + bend * normal.y },
    controlB: { x: last.x - bend * normal.x, y: last.y - bend * normal.y } };
}
