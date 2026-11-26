import { ItemView } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton, MergeDialog, TextDialog } from "./branch-dialogs.ts";
import { makeAnchor } from "./domain.ts";
import type { Camera, Point } from "./domain.ts";
import { conversationGraph, GraphViewport } from "./graph.ts";
import type { ConversationEdge, ConversationNode } from "./graph.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { iconButton, labelAction, menuButton, showActions, workspaceHeader } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

export const graphViewType = "dendrite-graph";
type Drag = { id?: string; pointer: number; start: Point; origin: Point; point: Point; moved: boolean };

export class GraphView extends ItemView {
  private stage!: HTMLElement;
  private scene!: HTMLElement;
  private ink!: HTMLCanvasElement;
  private frame?: number;
  private nodes = new Map<string, ConversationNode>();
  private index?: GraphViewport;
  private links = new Map<string, ConversationEdge[]>();
  private visible: ConversationNode[] = [];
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
  private projection?: ReturnType<typeof conversationGraph>;
  private readonly nodeEls = new Map<string, HTMLButtonElement>();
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
    this.ink = this.stage.createEl("canvas", { cls: "dendrite-graph-ink", attr: { "aria-hidden": "true" } });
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
    this.observer = new ResizeObserver(() => { if (!this.camera) this.fit(); else this.schedulePaint(); });
    this.registerEvent(this.app.workspace.on("css-change", () => this.schedulePaint()));
    this.stage.addEventListener("click", event => {
      if (event.target !== this.ink || Date.now() < this.ignoreClick) return;
      const node = this.hit(event);
      if (node) this.select(node.id);
    }, { signal });
    this.stage.addEventListener("dblclick", event => {
      if (event.target !== this.ink) return;
      const node = this.hit(event);
      if (node) this.navigate(node.id);
    }, { signal });
    this.stage.addEventListener("contextmenu", event => {
      if (event.target !== this.ink) return;
      const node = this.hit(event);
      if (!node) return;
      event.preventDefault();
      this.select(node.id);
      showActions(this.nodeTools, this.nodeActions(), signal, event);
    }, { signal });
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
    if (this.frame !== undefined) this.stage.doc.defaultView?.cancelAnimationFrame(this.frame);
    this.nodes.clear();
    this.links.clear();
    this.visible = [];
    this.frame = undefined;
    this.projection = undefined;
    this.index = undefined;
    this.ink.width = this.ink.height = 0;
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
    if (this.version === controller.graphVersion) return;
    this.version = controller.graphVersion;
    this.projection = conversationGraph(controller.chat);
    this.index = new GraphViewport(this.projection.nodes);
    this.nodes = new Map(this.projection.nodes.map(node => [node.id, node]));
    this.links.clear();
    for (const edge of this.projection.edges) {
      for (const id of [edge.from, edge.to]) {
        const links = this.links.get(id);
        if (links) links.push(edge);
        else this.links.set(id, [edge]);
      }
    }
    this.scene.empty();
    this.nodeEls.clear();
    if (!this.camera) this.fit();
    this.schedulePaint();
  }

  private select(id: string) {
    this.selectedId = id;
    this.nodeTools.disabled = !this.nodes.has(id);
    this.schedulePaint();
  }

  private makeCard(node: ConversationNode) {
    const { branch, id, message } = node;
    const title = message ? t(message.role === "user" ? "you" : "assistant") : branch.title;
    const body = message ? message.content.slice(0, 160).replace(/\s+/gu, " ") : node.group;
    const el = actionButton(this.scene, "", () => {
      if (Date.now() >= this.ignoreClick) this.select(id);
    });
    el.className = "dendrite-graph-node is-" + (message?.role ?? "chat");
    el.dataset.graphBranch = id;
    el.style.width = node.width + "px";
    el.style.height = node.height + "px";
    el.createEl("strong", { text: title });
    el.createEl("small", { cls: "dendrite-graph-preview", text: body || "" });
    labelAction(el, body ? title + " · " + body : title);
    el.addEventListener("dblclick", () => this.navigate(id));
    const openMenu = (at?: MouseEvent) => {
      this.select(id);
      showActions(el, this.nodeActions(), this.listeners?.signal, at);
    };
    el.addEventListener("contextmenu", event => { event.preventDefault(); openMenu(event); });
    el.addEventListener("keydown", event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        openMenu();
      } else if (event.key === "Enter") {
        event.preventDefault();
        this.navigate(id);
      }
    });
    this.nodeEls.set(id, el);
    return el;
  }

  private nodeActions(): MenuAction[] {
    const node = this.selectedId && this.nodes.get(this.selectedId);
    const controller = this.plugin.controller;
    if (!node || !controller) return [];
    const { branch, message } = node;
    const actions: MenuAction[] = [
      { icon: "arrow-up-right", label: t("graphOpen"), description: t("graphOpenHint"), run: () => this.navigate() },
    ];
    if (message && message.content.trim() && !(message.role === "assistant" && message.status === "streaming")) {
      actions.push({ icon: "git-merge", label: t("mergeInto"), description: t("mergeMode"),
        run: () => this.plugin.showModal(new MergeDialog(this.app, controller, branch, message, message.content)) });
    }
    if (message && !(message.role === "assistant" && message.status === "streaming")) {
      actions.push({ icon: "git-fork", label: t("fork"), description: t("graphForkHint"),
        disabled: branch.archived, run: () => { void this.plugin.openChat(controller.fork(branch, message.id)); } });
    }
    if (!message) {
      actions.push({ icon: "group", label: t("graphGroup"), description: t("graphGroupHint"), run: () => this.editGroup(node) });
      for (const edge of this.links.get(node.id) ?? []) {
        if (edge.to !== node.id || edge.kind === "message") continue;
        const source = this.nodes.get(edge.from);
        actions.push({
          icon: edge.detached ? "link" : "unlink",
          label: t(edge.detached ? "attachContext" : "detachContext") + " · " + (source?.branch.title ?? ""),
          description: t(edge.path ? "mergeContextPath" : edge.kind === "merge" ? "mergeSnapshot" : "branch"),
          disabled: branch.archived,
          run: () => controller.setContextLink(branch, edge.kind === "merge" ? edge.id : "parent", !!edge.detached),
        });
      }
    }
    return actions;
  }

  private navigate(id = this.selectedId) {
    const node = id && this.nodes.get(id);
    if (!node) return;
    const { branch, message } = node;
    const anchor = message && !(message.role === "assistant" && message.status === "streaming") ? makeAnchor(message) : undefined;
    void this.plugin.openChat(branch, anchor);
  }

  private editGroup(node: ConversationNode) {
    this.plugin.showModal(new TextDialog(this.app, t("graphGroup"), node.group ?? "", value => {
      const current = this.nodes.get(node.id) ?? node;
      this.plugin.controller?.setNode(current.branch, { x: current.x, y: current.y, group: value.trim() || undefined });
    }));
  }

  private hit(event: MouseEvent) {
    if (!this.camera) return;
    const rect = this.stage.getBoundingClientRect();
    const pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const { scale, x, y } = this.camera;
    return this.visible.find(node => Math.hypot(pointer.x - (x + (node.x + node.width / 2) * scale),
      pointer.y - (y + (node.y + node.height / 2) * scale)) <= 9);
  }

  private schedulePaint() {
    const win = this.stage.doc.defaultView;
    if (this.frame !== undefined || !win || !this.camera) return;
    this.frame = win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.paint();
    });
  }

  private paint() {
    const camera = this.camera;
    if (!camera || !this.projection) return;
    this.paintCamera();
    const { x, y, scale } = camera;
    const width = this.stage.clientWidth, height = this.stage.clientHeight;
    const margin = 64;
    const cardLimit = 72;
    this.visible = this.index?.query((-margin - x) / scale, (-margin - y) / scale,
      (width + margin - x) / scale, (height + margin - y) / scale) ?? [];
    const drag = this.drag;
    const dragged = drag?.id && this.nodes.get(drag.id);
    if (drag?.moved && dragged) {
      const index = this.visible.indexOf(dragged);
      if (index >= 0) this.visible.splice(index, 1);
      this.visible.push({ ...dragged, ...drag.point });
    }
    const detailed = scale >= 0.45 ? new Set(this.visible.slice(0, cardLimit).map(node => node.id)) : new Set<string>();
    for (const [id, el] of this.nodeEls) {
      if (!detailed.has(id)) {
        if (el === this.stage.doc.activeElement) this.stage.focus({ preventScroll: true });
        el.remove();
        this.nodeEls.delete(id);
      }
    }
    const visible = new Map(this.visible.map(node => [node.id, node]));
    for (const id of detailed) {
      const node = visible.get(id)!;
      const el = this.nodeEls.get(id) ?? this.makeCard(node);
      el.style.left = node.x + "px";
      el.style.top = node.y + "px";
      el.setAttribute("aria-pressed", String(node.id === this.selectedId));
    }
    this.nodeTools.disabled = !this.selectedId || !this.nodes.has(this.selectedId);
    this.paintInk(width, height, visible, detailed);
  }

  private paintInk(width: number, height: number, visible: Map<string, ConversationNode>, detailed: Set<string>) {
    const context = this.ink.getContext("2d");
    if (!context || !width || !height || !this.camera) return;
    const ratio = Math.min(1.5, this.stage.doc.defaultView?.devicePixelRatio ?? 1);
    const pixels = [Math.ceil(width * ratio), Math.ceil(height * ratio)];
    if (this.ink.width !== pixels[0]) this.ink.width = pixels[0];
    if (this.ink.height !== pixels[1]) this.ink.height = pixels[1];
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const { x, y, scale } = this.camera;
    const style = this.stage.doc.defaultView!.getComputedStyle(this.stage);
    const themed = (color: string, fallback: string) => style.getPropertyValue(color).trim() || fallback;
    const muted = themed("--text-muted", "#777");
    const colors = { branch: themed("--color-cyan", "#0395a5"), revision: themed("--color-purple", "#8658c8"),
      merge: themed("--color-orange", "#cc7620"), message: muted };
    const point = (node: ConversationNode, side = 0) => ({ x: x + (node.x + node.width * (0.5 + side / 2)) * scale,
      y: y + (node.y + node.height / 2) * scale });
    if (scale >= 0.45) {
      context.strokeStyle = themed("--background-modifier-border", "#555");
      context.fillStyle = muted;
      context.font = "12px sans-serif";
      for (const group of this.projection?.groups ?? []) {
        const gx = x + group.x * scale, gy = y + group.y * scale;
        const gw = group.width * scale, gh = group.height * scale;
        if (gx > width || gy > height || gx + gw < 0 || gy + gh < 0) continue;
        context.beginPath();
        context.roundRect(gx, gy, gw, gh, 12);
        context.stroke();
        context.fillText(group.label, gx + 10, gy + 16, Math.max(1, gw - 20));
      }
    }
    const green = themed("--color-green", "#3b9f5e");
    const drawn = new Set<string>();
    for (const [id] of visible) {
      for (const edge of this.links.get(id) ?? []) {
        if (drawn.has(edge.id)) continue;
        drawn.add(edge.id);
        const from = visible.get(edge.from) ?? this.nodes.get(edge.from);
        const to = visible.get(edge.to) ?? this.nodes.get(edge.to);
        if (!from || !to) continue;
        const direction = to.x >= from.x ? 1 : -1;
        const first = point(from, detailed.has(from.id) ? direction : 0);
        const last = point(to, detailed.has(to.id) ? -direction : 0);
        const bend = direction * Math.min(140, Math.abs(last.x - first.x) / 2);
        context.strokeStyle = edge.detached ? muted : colors[edge.kind];
        context.globalAlpha = edge.detached ? 0.34 : 0.82;
        context.setLineDash(edge.detached ? [2, 5] : edge.kind === "merge" && !edge.path ? [6, 4] : []);
        context.beginPath();
        context.moveTo(first.x, first.y);
        context.bezierCurveTo(first.x + bend, first.y, last.x - bend, last.y, last.x, last.y);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
    context.setLineDash([]);
    for (const [id, node] of visible) {
      if (detailed.has(id)) continue;
      const center = point(node);
      const size = id === this.selectedId ? 7 : 4;
      context.fillStyle = !node.message ? colors.revision : node.message.role === "user" ? colors.branch
        : green;
      context.beginPath();
      if (!node.message) context.rect(center.x - size, center.y - size, 2 * size, 2 * size);
      else if (node.message.role === "user") {
        context.moveTo(center.x, center.y - size);
        context.lineTo(center.x + size, center.y);
        context.lineTo(center.x, center.y + size);
        context.lineTo(center.x - size, center.y);
      } else context.arc(center.x, center.y, size, 0, Math.PI * 2);
      context.fill();
    }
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
    this.schedulePaint();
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
    const targetId = (event.target as HTMLElement).closest<HTMLElement>("[data-graph-branch]")?.dataset.graphBranch;
    const target = targetId ? this.nodes.get(targetId) : this.hit(event);
    const node = target && !target.message ? target : undefined;
    const id = node?.id;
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
    if (drag.id) this.schedulePaint();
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
      const node = this.nodes.get(drag.id);
      if (save && node) {
        const clamp = (n: number) => Math.max(-1e9, Math.min(1e9, Math.round(n)));
        this.select(drag.id);
        this.plugin.controller?.setNode(node.branch, { x: clamp(drag.point.x), y: clamp(drag.point.y), group: node.group });
      } else this.schedulePaint();
    } else {
      this.setCamera({ ...(save ? drag.point : drag.origin), scale: camera.scale });
    }
  }
}
