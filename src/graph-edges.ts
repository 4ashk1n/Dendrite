import type { Point } from "./domain.ts";
import type { ConversationEdge, ConversationNode } from "./graph.ts";

export type EdgeBounds = { left: number; top: number; right: number; bottom: number };
type Entry = EdgeBounds & { edge: ConversationEdge };
type Group = EdgeBounds & { entries: Entry[] } | EdgeBounds & { children: [Group, Group] };

const intersects = (a: EdgeBounds, b: EdgeBounds) =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;

function group(entries: Entry[]): Group {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const entry of entries) {
    bounds.left = Math.min(bounds.left, entry.left);
    bounds.top = Math.min(bounds.top, entry.top);
    bounds.right = Math.max(bounds.right, entry.right);
    bounds.bottom = Math.max(bounds.bottom, entry.bottom);
  }
  if (entries.length <= 24) return { ...bounds, entries };
  const horizontal = bounds.right - bounds.left >= bounds.bottom - bounds.top;
  const center = (entry: Entry) => horizontal ? entry.left + entry.right : entry.top + entry.bottom;
  entries.sort((a, b) => center(a) - center(b));
  const middle = entries.length >> 1;
  return { ...bounds, children: [group(entries.slice(0, middle)), group(entries.slice(middle))] };
}

export class GraphEdgeViewport {
  private readonly root: Group;

  constructor(edges: ConversationEdge[], nodes: ReadonlyMap<string, ConversationNode>) {
    this.root = group(edges.flatMap(edge => {
      const from = nodes.get(edge.from), to = nodes.get(edge.to);
      if (!from || !to) return [];
      return [{
        edge, left: Math.min(from.x, to.x), top: Math.min(from.y, to.y),
        right: Math.max(from.x + from.width, to.x + to.width), bottom: Math.max(from.y + from.height, to.y + to.height),
      }];
    }));
  }

  query(bounds: EdgeBounds) {
    const result: ConversationEdge[] = [];
    const visit = (current: Group) => {
      if (!intersects(current, bounds)) return;
      if ("children" in current) {
        for (const child of current.children) visit(child);
      } else {
        for (const entry of current.entries) if (intersects(entry, bounds)) result.push(entry.edge);
      }
    };
    visit(this.root);
    return result;
  }
}

export function curveOnScreen(points: readonly Point[], width: number, height: number) {
  return !points.every(p => p.x < -8) && !points.every(p => p.y < -8)
    && !points.every(p => p.x > width + 8) && !points.every(p => p.y > height + 8);
}

export function edgeOpacity(from: Point, to: Point, viewport: EdgeBounds, scale: number, emphasis: number) {
  const outside = (point: Point) => Math.max(0, viewport.left - point.x, viewport.top - point.y,
    point.x - viewport.right, point.y - viewport.bottom);
  const distance = Math.max(outside(from), outside(to));
  const edgeFade = 1 - 0.75 * Math.min(1, distance / 160);
  const zoomFade = 0.45 + 0.55 * Math.min(1, scale / 0.45);
  // Small opacity bands let nearby lines with the same style share a single stroke.
  return Math.max(0.04, Math.round(emphasis * edgeFade * zoomFade * 25) / 25);
}
