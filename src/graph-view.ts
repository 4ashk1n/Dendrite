import { ItemView } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton, TextDialog } from "./branch-dialogs.ts";
import type { Camera, Point } from "./domain.ts";
import { graphProjection } from "./graph.ts";
import type { GraphEdge, GraphNode } from "./graph.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { iconButton, labelAction, menuButton, showActions, workspaceHeader } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

export const graphViewType = "dendrite-graph";
type Drag = { id?: string; pointer: number; start: Point; origin: Point; point: Point; moved: boolean };

export class GraphView extends ItemView {
  private stage!: HTMLElement;
  private scene!: HTMLElement;
  private zoomLabel!: HTMLElement;
  private nodeTools!: HTMLButtonElement;
  private unsubscribe?: () => void;
  private listeners?: AbortController;
  private observer?: ResizeObserver;
  private version = -1;
  private selectedId?: string;
  private camera?: Camera;
  private drag?: Drag;
  private ignoreClick = 0;
  private projection?: ReturnType<typeof graphProjection>;
  private readonly nodeEls = new Map<string, HTMLButtonElement>();
  private readonly edgeEls = new Map<string, HTMLElement>();
  private detachUsage?: () => void;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }

  getViewType() { return graphViewType; }
  getDisplayText() { return t("graph"); }
  getIcon() { return "git-fork"; }

  async onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("dendrite", "dendrite-graph-view");
    workspaceHeader(contentEl, this.plugin, "graph");
    this.listeners = new AbortController();
    const signal = this.listeners.signal;
    const shell = contentEl.createDiv("dendrite-graph-shell");
    this.stage = shell.createDiv("dendrite-graph-stage");
    this.stage.setAttribute("aria-label", t("graphViewport"));
    this.stage.tabIndex = 0;
    this.scene = this.stage.createDiv("dendrite-graph-scene");
    const zoom = shell.createDiv("dendrite-graph-floating dendrite-graph-zoom");
    iconButton(zoom, "minus", t("graphZoomOut"), () => this.zoom(0.8, this.center()));
    this.zoomLabel = zoom.createSpan({ cls: "dendrite-zoom-label", text: "100%" });
    iconButton(zoom, "plus", t("graphZoomIn"), () => this.zoom(1.25, this.center()));
    iconButton(zoom, "maximize", t("graphFit"), () => this.fit());
    const tools = shell.createDiv("dendrite-graph-floating dendrite-graph-tools");
    this.nodeTools = menuButton(tools, "scan", t("graphNodeActions"), () => this.nodeActions(), { signal });
    const legend = shell.createDiv("dendrite-legend");
    legend.hidden = true;
    legend.createEl("strong", { text: t("graphLegend") });
    const items = legend.createDiv();
    for (const [kind, name] of [["branch", "branch"], ["revision", "revisionEdge"], ["merge", "mergeEdge"]] as const) {
      items.createSpan({ cls: "dendrite-edge-key edge-" + kind, text: t(name) });
    }
    menuButton(tools, "ellipsis", t("graphTools"), () => [
      { icon: "list", label: t("graphLegend"), description: t("graphLegendHint"),
        checked: !legend.hidden, run: () => { legend.hidden = !legend.hidden; } },
      { icon: "download", label: t("canvasExport"), description: t("canvasExportHint"),
        run: () => { void this.plugin.exportCanvas(); } },
    ], { signal });
    this.detachUsage = this.plugin.attachUsage(this.leaf, shell.createDiv("dendrite-usage-slot dendrite-graph-usage"));
    this.version = -1;
    this.camera = this.plugin.controller?.chat.ui.camera;
    this.stage.addEventListener("pointerdown", event => this.beginDrag(event), { signal });
    this.stage.addEventListener("pointermove", event => this.moveDrag(event), { signal });
    this.stage.addEventListener("pointerup", event => this.finishDrag(event, true), { signal });
    this.stage.addEventListener("pointercancel", event => this.finishDrag(event, false), { signal });
    this.stage.addEventListener("lostpointercapture", event => this.finishDrag(event, false), { signal });
    this.stage.addEventListener("wheel", event => {
      event.preventDefault();
      const rect = this.stage.getBoundingClientRect();
      this.zoom(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) / 300),
        { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false, signal });
    this.stage.addEventListener("keydown", event => {
      if (event.target !== this.stage || !this.camera) return;
      const delta: Record<string, Point> = {
        ArrowLeft: { x: 36, y: 0 }, ArrowRight: { x: -36, y: 0 },
        ArrowUp: { x: 0, y: 36 }, ArrowDown: { x: 0, y: -36 },
      };
      if (Object.hasOwn(delta, event.key)) {
        event.preventDefault();
        const { x, y } = delta[event.key];
        this.setCamera({ ...this.camera, x: this.camera.x + x, y: this.camera.y + y });
      }
    }, { signal });
    this.observer = new ResizeObserver(() => { if (!this.camera) this.fit(); });
    this.observer.observe(this.stage);
    this.unsubscribe = this.plugin.subscribe(() => this.update());
    this.update();
  }

  async onClose() {
    this.unsubscribe?.();
    this.detachUsage?.();
    this.listeners?.abort();
    this.observer?.disconnect();
    this.nodeEls.clear();
    this.edgeEls.clear();
    this.drag = undefined;
    const controller = this.plugin.controller;
    if (controller && !controller.isDisposed) await controller.flush();
  }

  private update() {
    const controller = this.plugin.controller;
    if (!controller) {
      this.nodeTools.disabled = true;
      return;
    }
    if (!this.selectedId) this.selectedId = controller.selected.id;
    if (this.version === controller.graphVersion) {
      this.updateNodeDetails();
      return;
    }
    this.version = controller.graphVersion;
    const focus = this.scene.contains(this.scene.doc.activeElement)
      ? (this.scene.doc.activeElement as HTMLElement).dataset.graphBranch : undefined;
    this.projection = graphProjection(controller.chat);
    this.scene.empty();
    this.nodeEls.clear();
    this.edgeEls.clear();
    for (const group of this.projection.groups) {
      const el = this.scene.createDiv({ cls: "dendrite-graph-group", text: group.label });
      this.place(el, group);
      el.style.width = group.width + "px";
      el.style.height = group.height + "px";
    }
    for (const edge of this.projection.edges) {
      this.edgeEls.set(edge.id, this.scene.createDiv({ cls: "dendrite-edge edge-" + edge.kind }));
    }
    for (const node of this.projection.nodes) {
      const { branch } = node;
      const el = actionButton(this.scene, "", () => {
        if (Date.now() < this.ignoreClick) return;
        this.select(branch.id);
      });
      el.className = "dendrite-graph-node";
      el.dataset.graphBranch = branch.id;
      el.style.width = node.width + "px";
      el.style.height = node.height + "px";
      el.createEl("strong", { text: branch.title });
      const metadata = el.createDiv("dendrite-node-meta");
      metadata.createEl("small", { cls: "dendrite-node-state" });
      metadata.createEl("small", { cls: "dendrite-node-count" });
      el.addEventListener("dblclick", () => this.navigate(branch.id));
      const openMenu = (at?: MouseEvent) => {
        this.select(branch.id);
        showActions(el, this.nodeActions(), this.listeners?.signal, at);
      };
      el.addEventListener("contextmenu", event => { event.preventDefault(); openMenu(event); });
      el.addEventListener("keydown", event => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          openMenu();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        this.navigate(branch.id);
      });
      this.nodeEls.set(branch.id, el);
    }
    this.updateNodeDetails();
    this.select(this.selectedId);
    this.paintPositions();
    if (!this.camera) this.fit();
    else this.paintCamera();
    if (focus) this.nodeEls.get(focus)?.focus({ preventScroll: true });
  }

  private select(id: string) {
    this.selectedId = id;
    for (const [key, node] of this.nodeEls) node.setAttribute("aria-pressed", String(id === key));
    this.nodeTools.disabled = !this.nodeEls.has(id);
  }

  private updateNodeDetails() {
    const controller = this.plugin.controller;
    for (const { branch } of this.projection?.nodes ?? []) {
      const node = this.nodeEls.get(branch.id)!;
      const status = t(branch.archived ? "archived" : controller?.isBusy(branch) ? "streaming"
        : branch === controller?.selected ? "graphActive" : "graphAvailable");
      const count = branch.turns.length * 2;
      const label = branch.title + " · " + status + " · " + t("messagesCount") + " " + count;
      if (node.getAttribute("aria-label") === label) continue;
      labelAction(node, label);
      node.querySelector(".dendrite-node-state")?.setText(status);
      node.querySelector(".dendrite-node-count")?.setText(String(count));
      node.classList.toggle("is-current", branch === controller?.selected);
    }
  }

  private nodeActions(): MenuAction[] {
    return [
      { icon: "arrow-up-right", label: t("graphOpen"), description: t("graphOpenHint"), run: () => this.navigate() },
      { icon: "group", label: t("graphGroup"), description: t("graphGroupHint"), run: () => this.editGroup() },
    ];
  }

  private navigate(id = this.selectedId) {
    const branch = id && this.plugin.controller?.branch(id);
    if (branch) void this.plugin.openChat(branch);
  }

  private editGroup() {
    const controller = this.plugin.controller;
    const node = this.projection?.nodes.find(item => item.branch.id === this.selectedId);
    if (!node || !controller) return;
    this.plugin.showModal(new TextDialog(this.app, t("graphGroup"), node.group ?? "", value => {
      const current = this.projection?.nodes.find(item => item.branch === node.branch) ?? node;
      controller.setNode(current.branch, { x: current.x, y: current.y, group: value.trim() || undefined });
    }));
  }

  private place(el: HTMLElement, point: Point) {
    el.style.left = point.x + "px";
    el.style.top = point.y + "px";
  }

  private paintPositions() {
    if (!this.projection) return;
    const nodes = new Map<string, GraphNode>();
    for (const node of this.projection.nodes) {
      const drawn = this.drag?.id === node.branch.id && this.drag.moved ? { ...node, ...this.drag.point } : node;
      nodes.set(node.branch.id, drawn);
      this.place(this.nodeEls.get(node.branch.id)!, drawn);
    }
    for (const edge of this.projection.edges) {
      this.paintEdge(edge, nodes.get(edge.from)!, nodes.get(edge.to)!);
    }
  }

  private paintEdge(edge: GraphEdge, from: GraphNode, to: GraphNode) {
    const el = this.edgeEls.get(edge.id)!;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    const size = Math.min(from.width / 2 / Math.abs(dx), from.height / 2 / Math.abs(dy));
    const shift = edge.kind === "merge" ? 7 : 0;
    const perpendicularX = distance ? -dy / distance * shift : 0;
    const perpendicularY = distance ? dx / distance * shift : 0;
    el.hidden = !distance || size * 2 >= 1;
    if (el.hidden) return;
    this.place(el, { x: from.x + from.width / 2 + dx * size + perpendicularX,
      y: from.y + from.height / 2 + dy * size + perpendicularY });
    el.style.width = (distance * (1 - 2 * size)) + "px";
    el.style.transform = "rotate(" + Math.atan2(dy, dx) + "rad)";
  }

  private center() { return { x: this.stage.clientWidth / 2, y: this.stage.clientHeight / 2 }; }

  private fit() {
    const all = this.projection && [...this.projection.nodes, ...this.projection.groups];
    const center = this.center();
    if (!all?.length || !center.x || !center.y) return;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const rect of all) {
      left = Math.min(left, rect.x);
      top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width);
      bottom = Math.max(bottom, rect.y + rect.height);
    }
    const scale = Math.max(0.01, Math.min(1, center.x * 1.8 / (right - left), center.y * 1.8 / (bottom - top)));
    this.setCamera({ scale, x: center.x - (left + right) / 2 * scale, y: center.y - (top + bottom) / 2 * scale });
  }

  private zoom(factor: number, point: Point) {
    const camera = this.camera;
    if (!camera) return;
    const scale = Math.min(3, Math.max(0.01, camera.scale * factor));
    const fraction = scale / camera.scale;
    this.setCamera({ scale, x: point.x - (point.x - camera.x) * fraction,
      y: point.y - (point.y - camera.y) * fraction });
  }

  private setCamera(camera: Camera, save = true) {
    const limit = (number: number) => Math.max(-1e9, Math.min(1e9, number));
    this.camera = { ...camera, x: limit(camera.x), y: limit(camera.y) };
    this.paintCamera();
    if (save) this.plugin.controller?.setCamera(this.camera);
  }

  private paintCamera() {
    const camera = this.camera;
    if (!camera) return;
    this.scene.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
    const step = Math.max(10, 24 * camera.scale);
    this.stage.style.backgroundSize = step + "px " + step + "px";
    this.stage.style.backgroundPosition = camera.x + "px " + camera.y + "px";
    this.zoomLabel.setText(Math.round(camera.scale * 100) + "%");
  }

  private beginDrag(event: PointerEvent) {
    if (event.button !== 0 || this.drag || !this.camera) return;
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-graph-branch]")?.dataset.graphBranch;
    const node = this.projection?.nodes.find(item => item.branch.id === id);
    const origin = node ?? this.camera;
    this.drag = { id, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin, point: origin, moved: false };
  }

  private moveDrag(event: PointerEvent) {
    const { drag, camera } = this;
    if (!drag || drag.pointer !== event.pointerId || !camera) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      this.stage.setPointerCapture(event.pointerId);
      this.stage.classList.add("is-dragging");
    }
    const scale = drag.id ? camera.scale : 1;
    drag.point = { x: drag.origin.x + dx / scale, y: drag.origin.y + dy / scale };
    if (drag.id) this.paintPositions();
    else this.setCamera({ ...camera, ...drag.point }, false);
  }

  private finishDrag(event: PointerEvent, save: boolean) {
    const { drag, camera } = this;
    if (!drag || drag.pointer !== event.pointerId || !camera) return;
    this.drag = undefined;
    if (!drag.moved) return;
    this.ignoreClick = Date.now() + 150;
    this.stage.classList.remove("is-dragging");
    if (drag.id) {
      const node = this.projection?.nodes.find(item => item.branch.id === drag.id);
      if (save && node) {
        const clamp = (n: number) => Math.max(-1e9, Math.min(1e9, Math.round(n)));
        this.select(drag.id);
        this.plugin.controller?.setNode(node.branch, { x: clamp(drag.point.x), y: clamp(drag.point.y), group: node.group });
      } else this.paintPositions();
    } else {
      this.setCamera({ ...(save ? drag.point : drag.origin), scale: camera.scale });
    }
  }
}
