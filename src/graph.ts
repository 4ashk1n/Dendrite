import type { Branch, Chat, Point } from "./domain.ts";
import { safeMarkdown } from "./markdown.ts";

export const nodeWidth = 200;
export const nodeHeight = 86;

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

function canvasText(text: string): string {
  // Exported cards are inert previews, including when opened in native Canvas.
  return safeMarkdown(text.replace(/\s+/gu, " ").replace(/[[\]`]/gu, "\\$&"));
}

export function canvasProjection(chat: Chat, labels: Record<GraphEdge["kind"], string>) {
  const { nodes, groups, edges } = graphProjection(chat);
  const bounds = ({ x, y, width, height }: GraphNode | GraphGroup) =>
    ({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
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
