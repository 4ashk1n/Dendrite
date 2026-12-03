import type { Camera, Point } from "./domain.ts";
import { graphBounds } from "./graph.ts";
import type { ConversationNode } from "./graph.ts";
import { t } from "./i18n.ts";
import { labelAction } from "./ui.ts";

const miniWidth = 148, miniHeight = 96, padding = 7;

export class GraphMinimap {
  private readonly surface: HTMLCanvasElement;
  private readonly viewport: HTMLSpanElement;
  private scale = 1;
  private offset: Point = { x: 0, y: 0 };
  private available = false;
  private viewportKey = "";

  constructor(private readonly root: HTMLButtonElement, pan: (point: Point) => void, signal: AbortSignal) {
    labelAction(root, t("graphMinimap"), false);
    this.surface = root.createEl("canvas", { attr: { width: miniWidth, height: miniHeight, "aria-hidden": "true" } });
    this.viewport = root.createSpan("dendrite-minimap-viewport");
    const recenter = (event: MouseEvent) => {
      const rect = root.getBoundingClientRect();
      if (!this.available || !rect.width || !rect.height) return;
      pan({
        x: ((event.clientX - rect.left) * miniWidth / rect.width - this.offset.x) / this.scale,
        y: ((event.clientY - rect.top) * miniHeight / rect.height - this.offset.y) / this.scale,
      });
    };
    let pointer: number | undefined;
    root.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      pointer = event.pointerId;
      root.setPointerCapture(event.pointerId);
      recenter(event);
    }, { signal });
    root.doc.addEventListener("pointermove", event => {
      if (pointer === event.pointerId) recenter(event);
    }, { signal, capture: true });
    const stop = (event: PointerEvent) => { if (pointer === event.pointerId) pointer = undefined; };
    root.doc.addEventListener("pointerup", stop, { signal, capture: true });
    root.doc.addEventListener("pointercancel", stop, { signal, capture: true });
    root.addEventListener("click", event => {
      if (event.detail || !this.available) return;
      pan({ x: (miniWidth / 2 - this.offset.x) / this.scale, y: (miniHeight / 2 - this.offset.y) / this.scale });
    }, { signal });
  }

  update(nodes: ConversationNode[]) {
    this.viewportKey = "";
    const ctx = this.surface.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, miniWidth, miniHeight);
    const bounds = graphBounds(nodes);
    this.available = !!bounds;
    this.root.hidden = !bounds;
    if (!bounds) return;
    const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
    this.scale = Math.min((miniWidth - 2 * padding) / width, (miniHeight - 2 * padding) / height);
    this.offset = { x: (miniWidth - width * this.scale) / 2 - bounds.left * this.scale,
      y: (miniHeight - height * this.scale) / 2 - bounds.top * this.scale };
    const style = this.root.doc.defaultView?.getComputedStyle(this.root);
    const colors = ["--color-purple", "--color-cyan", "--color-green", "--color-yellow"].map(key => style?.getPropertyValue(key).trim() || "#888");
    // Merge markers that resolve to the same two-pixel cell. No card text or edges.
    const cells = new Map<number, number>();
    for (const node of nodes) {
      const x = Math.round((this.offset.x + (node.x + node.width / 2) * this.scale) / 2);
      const y = Math.round((this.offset.y + (node.y + node.height / 2) * this.scale) / 2);
      const key = y * miniWidth + x;
      const kind = node.document ? 3 : node.message ? node.message.role === "user" ? 1 : 2 : 0;
      if (!cells.has(key) || kind === 0) cells.set(key, kind);
    }
    for (const [key, kind] of cells) {
      ctx.fillStyle = colors[kind];
      ctx.fillRect((key % miniWidth) * 2, Math.floor(key / miniWidth) * 2, 2, 2);
    }
  }

  move(camera: Camera, width: number, height: number) {
    const key = [camera.x, camera.y, camera.scale, width, height].join(":");
    if (key === this.viewportKey) return;
    this.viewportKey = key;
    const left = this.offset.x - camera.x / camera.scale * this.scale;
    const top = this.offset.y - camera.y / camera.scale * this.scale;
    const right = left + width / camera.scale * this.scale;
    const bottom = top + height / camera.scale * this.scale;
    this.viewport.hidden = right <= 0 || bottom <= 0 || left >= miniWidth || top >= miniHeight;
    this.viewport.style.left = Math.max(0, left) / miniWidth * 100 + "%";
    this.viewport.style.top = Math.max(0, top) / miniHeight * 100 + "%";
    this.viewport.style.width = Math.max(0, Math.min(miniWidth, right) - Math.max(0, left)) / miniWidth * 100 + "%";
    this.viewport.style.height = Math.max(0, Math.min(miniHeight, bottom) - Math.max(0, top)) / miniHeight * 100 + "%";
  }
}
