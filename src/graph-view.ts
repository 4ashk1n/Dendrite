import { posix } from "node:path";
import { Component, ItemView, MarkdownRenderer, Notice, setIcon } from "obsidian";
import type { HoverParent, HoverPopover, WorkspaceLeaf } from "obsidian";
import { actionButton, MergeDialog, TextDialog } from "./branch-dialogs.ts";
import { DocumentPicker, DocumentPreview } from "./document-picker.ts";
import { SummaryDialog } from "./context-view.ts";
import { DocumentSummaryDialog } from "./document-summary.ts";
import { contextLimits, maxDocuments } from "./context-types.ts";
import { DraftToolError } from "./draft-tools.ts";
import { ProviderError } from "./provider.ts";
import { makeAnchor } from "./domain.ts";
import type { Branch, Camera, ContextDocument, Message, Point } from "./domain.ts";
import { runningBadge, updateRunTime } from "./generation-ui.ts";
import { curveOnScreen, edgeOpacity, GraphEdgeViewport } from "./graph-edges.ts";
import { GraphDetail } from "./graph-detail.ts";
import { GraphComposer } from "./graph-composer.ts";
import { GraphMinimap } from "./graph-minimap.ts";
import { conversationGraph, documentTitle, draftNodeId, edgeCurve, graphBounds, graphNodeHue, graphTitleHeight, GraphViewport, headerWidth, isContextEdge, nextMessagePlacement, nodeHeight, nodeWidth } from "./graph.ts";
import type { ConversationEdge, ConversationNode } from "./graph.ts";
import { renderMessageTokens } from "./message-tokens.ts";
import { markdownLabel, safeMarkdown } from "./markdown.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import type { ContextOmission, DraftPreview } from "./main.ts";
import { iconButton, labelAction, menuButton, showActions, workspaceHeader } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

export const graphViewType = "dendrite-graph";
const panMargin = 112;

type Drag = { id?: string; pointer: number; start: Point; origin: Point; point: Point; moved: boolean; wire?: boolean; members?: Set<string> };

export class GraphView extends ItemView {
  private stage!: HTMLElement;
  private scene!: HTMLElement;
  private world!: HTMLElement;
  private grid!: HTMLElement;
  private raster?: Camera & { width: number; height: number };
  private panTranslated = false;
  private ink!: HTMLCanvasElement;
  private minimap!: GraphMinimap;
  private composer?: GraphComposer;
  private detail?: GraphDetail;
  private detailObserver?: ResizeObserver;
  private runTimer?: number;
  private contextTimer?: number;
  private contextGeneration = 0;
  private contextEpoch = 0;
  private contextKey = "";
  private contextReady = false;
  private contextSources = new Map<string, string>();
  private contextExcluded = new Map<string, string>();
  private contextOmitted = new Map<string, ContextOmission>();
  private budgetNote!: HTMLElement;
  private futureNode!: HTMLElement;
  private futureBranchId?: string;
  private noteHover!: HoverParent;
  private budgetBoundary?: { nodeId: string; partId: string; branch: Branch; draft: DraftPreview };
  private intersection?: IntersectionObserver;
  private inViewport = true;
  private theme?: CSSStyleDeclaration;
  private paintedCamera?: Camera;
  private readonly cardKeys = new Map<string, string>();
  private editing?: { id: string; value: string };
  private composerObserver?: ResizeObserver;
  private undoBar!: HTMLElement;
  private undoRemove?: () => void;
  private summaryNotice?: Notice;
  private showArchive = false;
  private showMemory = true;
  private unsubscribeMemory?: () => void;
  private sectionColors = new Map<string, number>();
  private connection?: { source: string; pointer?: Point; target?: string };
  private wireHint!: HTMLElement;
  private draggedVaultPath?: string;
  private frame?: number;
  private nodes = new Map<string, ConversationNode>();
  private index?: GraphViewport;
  private edgeIndex?: GraphEdgeViewport;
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
  private readonly cardRenderers = new Map<string, Component>();
  private readonly nodeEls = new Map<string, HTMLElement>();

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }

  getViewType() { return graphViewType; }
  getDisplayText() { return t("graph"); }
  getIcon() { return "git-fork"; }

  async onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    this.paintedCamera = undefined;
    this.futureBranchId = undefined;
    contentEl.addClass("dendrite", "dendrite-graph-view");
    workspaceHeader(contentEl, this.plugin, "graph");
    this.listeners = new AbortController();
    const signal = this.listeners.signal;
    const shell = contentEl.createDiv("dendrite-graph-shell");
    this.stage = shell.createDiv("dendrite-graph-stage");
    this.stage.setAttribute("aria-label", t("graphViewport"));
    this.stage.tabIndex = 0;
    this.world = this.stage.createDiv("dendrite-graph-world");
    this.world.style.setProperty("--dendrite-pan-margin", panMargin + "px");
    this.grid = this.world.createDiv({ cls: "dendrite-graph-grid", attr: { "aria-hidden": "true" } });
    this.ink = this.world.createEl("canvas", { cls: "dendrite-graph-ink", attr: { "aria-hidden": "true" } });
    this.scene = this.world.createDiv("dendrite-graph-scene");
    this.futureNode = this.scene.createDiv({ cls: "dendrite-future-node", attr: { "aria-hidden": "true" } });
    this.futureNode.style.width = nodeWidth + "px";
    this.futureNode.style.height = nodeHeight + "px";
    this.futureNode.hidden = true;
    let popover: HoverPopover | null = null;
    this.noteHover = {
      get hoverPopover() { return popover; },
      set hoverPopover(value) {
        popover = value;
        value?.hoverEl.addClass("dendrite-note-preview");
      },
    };
    this.budgetNote = this.stage.createDiv("dendrite-context-budget-note");
    this.budgetNote.hidden = true;
    this.budgetNote.createDiv({ text: t("contextBudgetBoundary") });
    const summarize = iconButton(this.budgetNote, "file-text", t("summaryEdit"), () => this.openBudgetSummary(), { text: true });
    summarize.addEventListener("mousedown", event => { if (event.button === 0) event.preventDefault(); });
    const map = shell.createEl("button", { cls: "dendrite-graph-minimap", attr: { type: "button" } });
    this.minimap = new GraphMinimap(map, point => {
      if (!this.camera) return;
      const center = this.center();
      this.setCamera({ ...this.camera, x: center.x - point.x * this.camera.scale, y: center.y - point.y * this.camera.scale });
    }, signal);
    this.undoBar = shell.createDiv("dendrite-graph-undo");
    this.undoBar.hidden = true;
    this.wireHint = shell.createDiv("dendrite-wire-hint");
    this.wireHint.hidden = true;
    this.wireHint.createSpan({ text: t("graphWireHelp"), attr: { role: "status" } });
    iconButton(this.wireHint, "x", t("cancel"), () => this.cancelLink());
    const zoom = shell.createDiv("dendrite-graph-floating dendrite-graph-zoom");
    iconButton(zoom, "minus", t("graphZoomOut"), () => this.zoom(0.8, this.center()));
    this.zoomLabel = zoom.createSpan({ cls: "dendrite-zoom-label", text: "100%" });
    iconButton(zoom, "plus", t("graphZoomIn"), () => this.zoom(1.25, this.center()));
    iconButton(zoom, "maximize", t("graphFit"), () => this.fit());
    const tools = shell.createDiv("dendrite-graph-floating dendrite-graph-tools");
    const upload = tools.createEl("input", { attr: { type: "file", multiple: "",
      accept: ".md,.txt,.csv,.tsv,.json,.yaml,.yml,.xml,.log,.pdf,.docx" } });
    upload.hidden = true;
    upload.addEventListener("change", () => {
      void this.importFiles(Array.from(upload.files ?? []), this.worldCenter());
      upload.value = "";
    }, { signal });
    menuButton(tools, "file-plus-2", t("documents"), () => [
      { icon: "link", label: t("graphMarkdownPick"), disabled: !this.plugin.documents, run: () => this.pickDocument(true) },
      { icon: "folder-open", label: t("documentPick"), description: this.plugin.documents?.folder ?? "",
        disabled: !this.plugin.documents, run: () => this.pickDocument() },
      { icon: "upload", label: t("documentImport"), description: t("documentImportHint"),
        disabled: !this.plugin.documents, run: () => upload.click() },
    ], { signal });
    this.installDocumentDrop(signal);
    this.nodeTools = menuButton(tools, "scan", t("graphNodeActions"), () => this.nodeActions(), { signal });
    const legend = shell.createDiv("dendrite-legend");
    legend.hidden = true;
    legend.createEl("strong", { text: t("graphLegend") });
    const items = legend.createDiv();
    for (const [kind, name] of [["branch", "branch"], ["revision", "revisionEdge"], ["merge", "mergeEdge"], ["document", "document"], ["memory-origin", "graphSavedFrom"],
      ["memory-link", "graphWikiLink"], ["memory-context", "graphMemoryContext"], ["document-summary", "fileSummaryEdge"]] as const) {
      items.createSpan({ cls: "dendrite-edge-key edge-" + kind, text: t(name) });
    }
    menuButton(tools, "ellipsis", t("graphTools"), () => [
      { icon: "list", label: t("graphLegend"), description: t("graphLegendHint"),
        checked: !legend.hidden, run: () => { legend.hidden = !legend.hidden; } },
      { icon: "notebook-tabs", label: t("graphMemoryNotes"), description: t("graphMemoryHint"),
        checked: this.showMemory, run: () => { this.showMemory = !this.showMemory; this.version = -1; this.update(); } },
      { icon: "link", label: t("graphMemorySync"), disabled: !this.plugin.memory, run: () => {
        void this.plugin.memory?.syncProjectLinks().then(() => new Notice(t("graphMemorySynced")))
          .catch(() => new Notice(t("memoryFailed")));
      } },
      { icon: "archive", label: t("graphShowArchived"), description: t("graphShowArchivedHint"),
        checked: this.showArchive, run: () => { this.showArchive = !this.showArchive; this.version = -1; this.update(); } },
      { icon: "download", label: t("canvasExport"), description: t("canvasExportHint"),
        run: () => { void this.plugin.exportCanvas(); } },
    ], { signal });
    this.version = -1;
    this.camera = this.plugin.controller?.chat.ui.camera;
    this.stage.addEventListener("pointerdown", event => this.beginDrag(event), { signal });
    const pointer = { signal, capture: true };
    this.stage.doc.addEventListener("pointermove", event => this.moveDrag(event), pointer);
    this.stage.doc.addEventListener("pointerup", event => this.finishDrag(event, true), pointer);
    this.stage.doc.addEventListener("pointercancel", event => this.finishDrag(event, false), pointer);
    this.stage.addEventListener("wheel", event => {
      if ((event.target as HTMLElement).closest(".dendrite-node-composer,.dendrite-node-detail")) return;
      event.preventDefault();
      const rect = this.stage.getBoundingClientRect();
      this.zoom(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) / 300),
        { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false, signal });
    this.stage.addEventListener("keydown", event => {
      if (event.key === "Escape" && this.connection) this.cancelLink();
      else if (event.key === "Escape" && this.detail) this.closeDetail();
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
    this.registerEvent(this.app.workspace.on("css-change", () => {
      this.theme = undefined;
      this.version = -1;
      this.update();
    }));
    this.intersection = new IntersectionObserver(([entry]) => {
      this.inViewport = entry.isIntersecting;
      if (this.inViewport) { this.update(); this.schedulePaint(); }
      else { this.stage.win.clearInterval(this.runTimer); this.runTimer = undefined; }
    });
    this.intersection.observe(this.stage);
    this.stage.doc.addEventListener("visibilitychange", () => {
      if (this.stage.doc.hidden) { this.stage.win.clearInterval(this.runTimer); this.runTimer = undefined; }
      else { this.update(); this.schedulePaint(); }
    }, { signal });
    this.stage.addEventListener("click", event => {
      if (event.target !== this.ink || Date.now() < this.ignoreClick) return;
      const node = this.hit(event);
      if (this.connection) this.completeLink(node, this.worldPoint(event));
      else if (node) { this.select(node.id); this.showDetail(node.id); }
      else { this.closeComposer(false); this.closeDetail(); }
    }, { signal });
    this.stage.addEventListener("dblclick", event => {
      if (event.target !== this.ink) return;
      const node = this.hit(event);
      if (node && !this.connection) this.openComposer(node.id);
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
    this.unsubscribeMemory?.();
    this.unsubscribeMemory = undefined;
    this.listeners?.abort();
    this.observer?.disconnect();
    this.intersection?.disconnect();
    this.clearContextHighlight();
    this.cardKeys.clear();
    for (const renderer of this.cardRenderers.values()) this.removeChild(renderer);
    this.cardRenderers.clear();
    this.nodeEls.clear();
    this.closeComposer(false);
    this.closeDetail();
    this.stage.win.clearInterval(this.runTimer);
    this.runTimer = undefined;
    this.editing = undefined;
    this.connection = undefined;
    this.undoRemove = undefined;
    this.summaryNotice?.hide();
    this.summaryNotice = undefined;
    if (this.frame !== undefined) this.stage.doc.defaultView?.cancelAnimationFrame(this.frame);
    this.nodes.clear();
    this.edgeIndex = undefined;
    this.links.clear();
    this.visible = [];
    this.frame = undefined;
    this.projection = undefined;
    this.index = undefined;
    this.noteHover.hoverPopover?.unload();
    this.ink.width = this.ink.height = 0;
    this.raster = undefined;
    this.panTranslated = false;
    this.drag = undefined;
    const controller = this.plugin.controller;
    if (controller && !controller.isDisposed) await controller.flush();
  }

  private update() {
    if (!this.inViewport || this.stage.doc.hidden) return;
    const controller = this.plugin.controller;
    if (!controller) {
      this.nodeTools.disabled = true;
      return;
    }
    this.unsubscribeMemory ??= this.plugin.memory?.subscribe(() => {
      this.contextEpoch++;
      if (this.showMemory) this.version = -1;
      this.update();
    });
    this.composer?.update();
    this.detail?.update();
    this.refreshContextHighlight();
    if (!this.selectedId) this.selectedId = controller.selected.id;
    if (this.version === controller.graphVersion) return;
    this.version = controller.graphVersion;
    this.raster = undefined;
    this.projection = conversationGraph(controller.chat, this.showArchive, this.showMemory ? this.plugin.memory?.graphRecords() : [],
      this.titleMeasure());
    this.minimap.update(this.projection.nodes);
    this.sectionColors = new Map(controller.chat.branches.map((branch, index) => [branch.id, index]));
    this.index = new GraphViewport(this.projection.nodes);
    this.nodes = new Map(this.projection.nodes.map(node => [node.id, node]));
    this.edgeIndex = new GraphEdgeViewport(this.projection.edges, this.nodes);
    this.links.clear();
    for (const edge of this.projection.edges) {
      for (const id of [edge.from, edge.to]) {
        const links = this.links.get(id);
        if (links) links.push(edge);
        else this.links.set(id, [edge]);
      }
    }
    if (this.detail && !this.nodes.has(this.detail.node.id)) this.closeDetail();
    for (const [id, element] of this.nodeEls) {
      const node = this.nodes.get(id);
      if (!node || this.cardKeys.get(id) !== this.cardKey(node)) this.removeCard(id, element);
    }
    if (this.composer && ((!this.nodes.has(this.composer.node.id) && !this.composer.node.draft) || this.composer.branch.archived)) this.closeComposer(false);
    if (!this.camera) this.fit();
    this.schedulePaint();
  }

  private select(id: string) {
    this.selectedId = id;
    this.nodeTools.disabled = !this.nodes.has(id);
    this.schedulePaint();
  }

  private worldCenter() {
    const camera = this.camera ?? { x: 0, y: 0, scale: 1 };
    const center = this.center();
    return { x: (center.x - camera.x) / camera.scale - 100, y: (center.y - camera.y) / camera.scale - 43 };
  }

  private pickDocument(allMarkdown = false) {
    const documents = this.plugin.documents;
    if (!documents) return;
    this.plugin.showModal(new DocumentPicker(this.app, documents, file => {
      void this.addVaultDocument(file.path, this.worldCenter(), undefined, allMarkdown);
    }, allMarkdown));
  }

  private installDocumentDrop(signal: AbortSignal) {
    const doc = this.stage.doc;
    doc.addEventListener("dragstart", event => {
      const path = (event.target as HTMLElement).closest<HTMLElement>(".nav-file-title[data-path]")?.dataset.path;
      this.draggedVaultPath = path && this.app.vault.getFileByPath(path) ? path : undefined;
    }, { signal, capture: true });
    doc.addEventListener("dragend", () => {
      this.draggedVaultPath = undefined;
      this.stage.classList.remove("is-document-drop");
    }, { signal });
    this.stage.addEventListener("dragover", event => {
      const types = event.dataTransfer?.types ?? [];
      if (!this.draggedVaultPath && !types.some(type => ["Files", "text/uri-list", "text/plain"].includes(type))) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      this.stage.classList.add("is-document-drop");
    }, { signal });
    this.stage.addEventListener("dragleave", event => {
      const related = event.relatedTarget as Node | null;
      if (!related?.instanceOf?.(Node) || !this.stage.contains(related)) {
        this.stage.classList.remove("is-document-drop");
      }
    }, { signal });
    this.stage.addEventListener("drop", event => {
      this.stage.classList.remove("is-document-drop");
      if (!event.dataTransfer || !this.camera) return;
      const file = this.draggedVaultPath ?? this.vaultDropPath(event.dataTransfer);
      this.draggedVaultPath = undefined;
      const files = Array.from(event.dataTransfer.files);
      if (!file && !files.length) return;
      event.preventDefault();
      event.stopPropagation();
      const position = this.worldPoint(event);
      const branch = this.targetAt(event)?.branch;
      if (file) void this.addVaultDocument(file, position, branch, /\.md$/iu.test(file));
      else void this.importFiles(files, position, branch);
    }, { signal });
  }

  private vaultDropPath(data: DataTransfer) {
    const plain = (data.getData("text/uri-list") || data.getData("text/plain")).trim();
    if (!plain || plain.length > 2_048) return;
    if (this.app.vault.getFileByPath(plain)) return plain;
    if (plain.startsWith("obsidian://open?")) {
      const uri = new URL(plain);
      const name = uri.searchParams.get("vault");
      const file = uri.searchParams.get("file");
      if ((!name || name === this.app.vault.getName()) && file) return this.app.vault.getFileByPath(file)?.path;
    }
    const link = /^!?\[\[([^|\]#]+)(?:[^\]]*)\]\]$/u.exec(plain)?.[1];
    if (link) return this.app.metadataCache.getFirstLinkpathDest(link, "")?.path;
  }

  private async addVaultDocument(path: string, position: Point, branch?: Branch, vaultNote = false) {
    try {
      const documents = this.plugin.documents;
      if (!documents) return;
      const imported = vaultNote ? await documents.linkVaultNote(path) : await documents.addFromVault(path);
      if (this.plugin.documents === documents) {
        const exists = this.plugin.controller?.chat.ui.documents?.some(node => node.path === imported);
        const document = this.addDocumentCard(imported, position, branch, vaultNote ? true : undefined);
        if (document && !exists) this.offerDocumentSummary(document, branch);
      }
    } catch {
      new Notice(t("documentFailed"));
    }
  }

  private async importFiles(files: File[], position: Point, branch?: Branch) {
    const documents = this.plugin.documents;
    if (!documents) return;
    let offset = 0;
    for (const file of files.slice(0, 20)) {
      try {
        const path = await documents.importFile(file);
        const document = this.addDocumentCard(path, { x: position.x + offset, y: position.y + offset }, branch);
        if (document && files.length === 1) this.offerDocumentSummary(document, branch);
        offset += 26;
      } catch {
        new Notice(t("documentFailed") + " · " + file.name);
      }
    }
  }

  private titleMeasure() {
    const canvas = this.ink.getContext("2d");
    if (!canvas) return;
    const font = this.stage.win.getComputedStyle(this.stage).getPropertyValue("--font-interface").trim();
    canvas.font = "700 16px " + (font || "sans-serif");
    return (text: string) => canvas.measureText(text).width;
  }

  private addDocumentCard(path: string, position: Point, branch?: Branch, vaultNote?: true, summaryOf?: string) {
    const controller = this.plugin.controller;
    if (!controller || this.listeners?.signal.aborted) return;
    const target = branch && this.nodes.get(branch.id);
    const height = graphTitleHeight(documentTitle(path), this.titleMeasure());
    const x = this.coordinate(target ? target.x - headerWidth - 42 : position.x - 16);
    let y = this.coordinate(target?.y ?? position.y - 16);
    for (let attempt = 0; this.index && attempt < 100; attempt++) {
      if (!this.index.query(x - 12, y - 12, x + headerWidth + 12, y + height + 12).length) break;
      y = this.coordinate(y + height + 24);
    }
    const node = controller.addDocument(path, { x, y }, vaultNote, summaryOf);
    if (branch) controller.setDocumentLink(branch, node.id, true);
    this.select(node.id);
    return node;
  }

  private offerDocumentSummary(document: ContextDocument, branch?: Branch) {
    this.summaryNotice?.hide();
    const content = this.stage.doc.createDocumentFragment();
    const row = content.createDiv("dendrite-summary-offer");
    row.createSpan({ text: t("fileSummaryOffer") });
    iconButton(row, "file-text", t("fileSummary"), () => {
      this.summaryNotice?.hide();
      this.openDocumentSummary(document, branch);
    }, { text: true });
    this.summaryNotice = new Notice(content, 12_000);
  }

  private openDocumentSummary(document: ContextDocument, branch = this.plugin.controller?.selected) {
    const controller = this.plugin.controller;
    const documents = this.plugin.documents;
    if (!branch || !controller || !documents || document.summaryOf || !controller.chat.ui.documents?.includes(document)) return;
    if (controller.chat.ui.documents.some(node => node.summaryOf === document.id)) return;
    this.plugin.showModal(new DocumentSummaryDialog(this.plugin, document, branch, async (text, excerpt, use) => {
      if (controller !== this.plugin.controller || this.listeners?.signal.aborted || !controller.chat.ui.documents?.includes(document)
        || controller.chat.ui.documents.length >= maxDocuments || controller.chat.ui.documents.some(node => node.summaryOf === document.id)) {
        throw new DraftToolError("documentFailed");
      }
      if (use && !branch.documents?.includes(document.id) && (branch.documents?.length ?? 0) >= contextLimits.pins) {
        throw new DraftToolError("documentFailed");
      }
      if (!text || Buffer.byteLength(text) > 8_192) throw new DraftToolError("draftFailed");
      const original = document.path;
      const link = ["[", "]", "#", "^", "|"].some(char => original.includes(char))
        ? "[" + t("fileSummarySource") + "](<" + posix.relative(documents.folder, original).split("/").map(encodeURIComponent).join("/") + ">)"
        : "[[" + original + "|" + t("fileSummarySource") + "]]";
      const body = link + "\n\n" + (excerpt ? "> " + t("fileSummaryExcerpt") + "\n\n" : "") + safeMarkdown(text) + "\n";
      const filename = t("fileSummaryEdge") + " — " + documentTitle(original).replace(/\.[^.]+$/u, "") + ".md";
      const path = await documents.import(filename, Buffer.from(body));
      if (controller !== this.plugin.controller || this.listeners?.signal.aborted) return;
      const size = this.nodes.get(document.id)?.height ?? 100;
      const summary = this.addDocumentCard(path, { x: document.x + 16, y: document.y + size + 40 }, undefined, undefined, document.id);
      if (!summary) throw new DraftToolError("documentFailed");
      if (use) controller.useDocumentSummary(branch, document, summary);
      if (!await controller.flush()) throw new ProviderError("storageWrite");
      new Notice(t("fileSummarySaved"));
    }));
  }

  private openDocument(path: string, memory = false) {
    if (memory) { void this.app.workspace.openLinkText(path, "", "tab"); return; }
    const documents = this.plugin.documents;
    const document = this.plugin.controller?.chat.ui.documents?.find(item => item.path === path);
    if (!document || !documents?.acceptsDocument(document)) { new Notice(t("documentUnavailable")); return; }
    const file = this.app.vault.getFileByPath(path);
    if (file?.extension === "md") void this.app.workspace.getLeaf("tab").openFile(file);
    else this.plugin.showModal(new DocumentPreview(this.app, documents, document));
  }

  private makeCard(node: ConversationNode) {
    const { branch, id, message, document, memory } = node;
    const title = node.draft ? t("nextTurn") : document ? memory?.title ?? documentTitle(document.path) : message ? t(message.role === "user" ? "you" : "assistant") : branch.title;
    const body = message ? message.content.slice(0, 900) : node.group;
    const headingText = document ? title : markdownLabel(title);
    const card = this.scene.createDiv("dendrite-graph-card");
    card.dataset.graphBranch = id;
    const [hue] = graphNodeHue(node, branch ? this.sectionColors.get(branch.id) ?? 0 : 0);
    card.style.setProperty("--dendrite-card-hue", "var(" + hue + ")");
    card.style.width = node.width + "px";
    card.style.height = node.height + "px";
    const button = actionButton(card, "", () => {
      if (Date.now() < this.ignoreClick) return;
      if (this.connection) this.completeLink(node);
      else { this.select(id); this.showDetail(id); }
    });
    button.className = "dendrite-graph-node is-" + (node.draft ? "draft" : document ? "document" : message?.role ?? "chat");
    const head = button.createDiv("dendrite-graph-card-heading");
    const heading = head.createEl("strong", { text: message ? "" : headingText });
    if (message) {
      setIcon(heading.createSpan({ cls: "dendrite-icon", attr: { "aria-hidden": "true" } }),
        message.role === "user" ? "user-round" : "sparkles");
      if (message.role === "assistant") heading.createEl("small", { cls: "dendrite-card-model", text: message.model });
      const mate = node.mateId ? this.nodes.get(node.mateId)?.message : undefined;
      const answer = message.role === "assistant" ? message : mate;
      if (answer?.role === "assistant") {
        const tokens = heading.createSpan({ cls: "dendrite-message-tokens" });
        renderMessageTokens(tokens, answer, message.role);
      }
    }
    const preview = button.createDiv({ cls: "dendrite-graph-preview", text: body || "" });
    const markdown = message && body && !(message.role === "assistant" && message.status === "streaming")
      ? { parent: preview, text: body } : branch && !message && !node.draft && markdownLabel(title) !== title
        ? { parent: heading, text: title } : undefined;
    if (markdown) {
      const renderer = this.addChild(new Component());
      this.cardRenderers.set(id, renderer);
      markdown.parent.empty();
      const target = markdown.parent.createDiv("markdown-rendered");
      void MarkdownRenderer.render(this.app, safeMarkdown(markdown.text), target, "", renderer).catch(() => target.setText(markdownLabel(markdown.text)));
    }
    if (message?.role === "assistant" && message.status === "streaming") runningBadge(button, message);
    const tooltip = document?.path ?? (body && markdownLabel(body).slice(0, 140));
    labelAction(button, tooltip && tooltip !== headingText ? headingText + " · " + tooltip : headingText);
    card.addEventListener("dblclick", event => {
      if (!(event.target as HTMLElement).closest(".dendrite-graph-card-tools,.dendrite-graph-port,.dendrite-node-rename")) this.openComposer(id);
    });
    if (document && /\.md$/iu.test(document.path)) {
      card.addEventListener("mouseenter", event => {
        if (this.drag?.moved) return;
        this.app.workspace.trigger("hover-link", {
          event, source: "dendrite", hoverParent: this.noteHover, targetEl: card, linktext: document.path, sourcePath: "",
        });
      });
    }
    const actions = card.createDiv("dendrite-graph-card-tools");
    if (document) {
      iconButton(actions, "file-text", t("documentOpen"), () => this.openDocument(document.path, !!memory));
      if (!memory) iconButton(actions, "x", t("documentRemove"), () => this.plugin.controller?.removeDocument(document));
    } else if (message?.role === "assistant" && message.status === "complete" || node.draft || (branch && !branch.turns.length)) {
      iconButton(actions, "message-square-plus", t("graphReply"), () => this.openComposer(id));
    }
    if (branch && !message && !node.draft) {
      iconButton(actions, "pencil", t("renameBranch"), () => this.renameBranch(branch));
      const controller = this.plugin.controller;
      const hidden = branch.archived || (controller?.root === branch && controller.chat.ui.hideRootOnGraph);
      iconButton(actions, hidden ? "archive-restore" : "x", t(hidden ? "restoreBranch" : "graphRemove"), () => this.removeOrRestore(branch, !!hidden));
    }
    if (document || (!branch.archived && this.sourceMessage(node))) {
      iconButton(card, "arrow-right", t("graphWire"), () => {
        if (Date.now() >= this.ignoreClick) this.startLink(node);
      }, { cls: "dendrite-graph-port" });
    }
    const openMenu = (at?: MouseEvent) => {
      this.select(id);
      showActions(button, this.nodeActions(), this.listeners?.signal, at);
    };
    card.addEventListener("contextmenu", event => { event.preventDefault(); openMenu(event); });
    button.addEventListener("keydown", event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        openMenu();
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (this.connection) this.completeLink(node);
        else { this.select(id); this.showDetail(id); }
      }
    });
    this.nodeEls.set(id, card);
    if (this.editing?.id === id) this.mountRename(card, this.editing);
    return card;
  }

  private openComposer(id: string) {
    const node = this.nodes.get(id);
    const controller = this.plugin.controller;
    if (!node || !controller) return;
    if (node.document) { this.openDocument(node.document.path, !!node.memory); return; }
    if (!node.draft && !node.message && node.branch.turns.length) {
      const latest = node.branch.turns.at(-1)?.assistant;
      if (latest?.status === "complete") this.openComposer(latest.id);
      else this.navigate(id);
      return;
    }
    if (node.message?.role === "user" && node.mateId) { this.openComposer(node.mateId); return; }
    if (node.message?.role === "assistant" && node.message.status !== "complete") return;
    if (node.branch.archived) { this.navigate(id); return; }
    if (this.composer?.node.id === id) { this.composer.focus(); return; }
    this.closeComposer(false);
    this.closeDetail();
    this.select(id);
    const last = node.branch.turns.at(-1);
    const forks = !!node.message && node.message !== last?.assistant;
    this.composer = new GraphComposer(this.stage, this.plugin, controller, node, forks, text => {
      if (!forks) {
        void this.plugin.send(undefined, node.branch);
        return;
      }
      const message = this.sourceMessage(node);
      if (!message) return;
      const draft = this.composer?.draftPreview;
      const branch = controller.fork(node.branch, message.id, { start: 0, end: 0 });
      if (draft?.settings) controller.setContext(branch, draft.settings);
      if (draft?.summary) controller.setSummary(branch, draft.summary);
      controller.setDraft(text, branch);
      this.openComposer(branch.id);
      void this.plugin.send(undefined, branch);
    }, () => this.closeComposer(), () => this.refreshContextHighlight());
    this.refreshContextHighlight();
    this.composerObserver = new ResizeObserver(() => this.positionComposer());
    this.composerObserver.observe(this.composer.element);
    this.positionComposer();
    this.composer.focus();
  }

  private showDetail(id: string) {
    const node = this.nodes.get(id);
    if (!node || node.document || node.draft || this.detail?.node.id === id) return;
    this.closeComposer(false);
    this.closeDetail();
    this.detail = new GraphDetail(this.stage, this.app, node, () => this.navigate(id), () => this.closeDetail());
    this.detailObserver = new ResizeObserver(() => this.positionDetail());
    this.detailObserver.observe(this.detail.element);
    this.positionDetail();
    this.syncRunTimer();
  }

  private closeDetail() {
    this.detail?.dispose();
    this.detail = undefined;
    this.detailObserver?.disconnect();
    this.detailObserver = undefined;
  }

  private positionDetail() {
    const { detail, camera } = this;
    const node = detail && this.nodes.get(detail.node.id);
    if (!detail || !camera || !node) return;
    const point = this.dragPosition(node);
    detail.place({ x: camera.x + point.x * camera.scale, y: camera.y + point.y * camera.scale },
      { x: node.width * camera.scale, y: node.height * camera.scale }, this.stage.clientWidth, this.stage.clientHeight);
  }

  private syncRunTimer() {
    const clock = this.inViewport && !this.stage.doc.hidden && this.stage.querySelector(".dendrite-run-time");
    if (!clock) {
      this.stage.win.clearInterval(this.runTimer);
      this.runTimer = undefined;
      return;
    }
    this.runTimer ??= this.stage.win.setInterval(() => {
      const elements = this.stage.querySelectorAll<HTMLElement>(".dendrite-run-time");
      if (!elements.length) { this.syncRunTimer(); return; }
      for (const element of elements) updateRunTime(element, Number(element.dataset.started));
    }, 250);
  }

  private closeComposer(focus = true) {
    const composer = this.composer;
    if (!composer) return;
    this.composer = undefined;
    this.clearContextHighlight();
    this.composerObserver?.disconnect();
    this.composerObserver = undefined;
    composer.dispose();
    if (!this.listeners?.signal.aborted) this.refreshContextHighlight();
    if (focus) (this.nodeEls.get(composer.node.id)?.querySelector("button") ?? this.stage).focus({ preventScroll: true });
  }

  private positionComposer() {
    const { composer, camera } = this;
    const node = composer && (this.nodes.get(composer.node.id) ?? (composer.node.draft
      ? this.nodes.get(composer.branch.turns.at(-1)?.user.id ?? composer.branch.id) : undefined));
    if (!composer || !node || !camera) return;
    const position = this.dragPosition(node);
    composer.place({ x: camera.x + position.x * camera.scale, y: camera.y + position.y * camera.scale },
      { x: node.width * camera.scale, y: node.height * camera.scale }, this.stage.clientWidth, this.stage.clientHeight);
  }

  private removeOrRestore(branch: Branch, restore: boolean) {
    const controller = this.plugin.controller;
    if (!controller) return;
    const set = (removed: boolean) => {
      if (branch === controller.root) controller.hideRootOnGraph(removed);
      else controller.archive(branch, removed);
    };
    if (restore) { set(false); this.dismissUndo(); return; }
    if (this.composer?.branch === branch) this.closeComposer(false);
    if (controller.isBusy(branch)) controller.cancel(branch);
    set(true);
    this.undoRemove = () => set(false);
    this.undoBar.empty();
    this.undoBar.createSpan({ text: t("graphRemoved") + " · " + branch.title, attr: { role: "status" } });
    iconButton(this.undoBar, "undo-2", t("graphUndoRemove"), () => { this.undoRemove?.(); this.dismissUndo(); }, { text: true });
    iconButton(this.undoBar, "x", t("cancel"), () => this.dismissUndo());
    this.undoBar.hidden = false;
  }

  private dismissUndo() {
    this.undoRemove = undefined;
    this.undoBar.hidden = true;
  }

  private sourceMessage(node: ConversationNode): Message | undefined {
    const message = node.message;
    return message?.role === "assistant" && message.status === "complete" && message.content.trim() ? message : undefined;
  }

  private startLink(node: ConversationNode) {
    if (this.connection?.source === node.id) { this.cancelLink(); return; }
    this.connection = { source: node.id };
    this.wireHint.querySelector("[role=status]")?.setText(t(node.memory ? "graphLinkMemoryHint" : node.document ? "documentLinkHint" : "graphWireHelp"));
    this.wireHint.hidden = false;
    this.stage.classList.add("is-wiring");
    this.select(node.id);
  }

  private cancelLink() {
    this.connection = undefined;
    this.wireHint.hidden = true;
    this.stage.classList.remove("is-wiring");
    this.schedulePaint();
  }

  private completeLink(target?: ConversationNode, point?: Point) {
    const source = this.connection && this.nodes.get(this.connection.source);
    this.cancelLink();
    const controller = this.plugin.controller;
    if (!controller || !source) return;
    if (source.memory && target?.memory) {
      void this.plugin.memory?.linkNotes(source.memory.id, target.memory.id).catch(() => new Notice(t("memoryFailed")));
      return;
    }
    if (source.document) {
      if (!target?.branch) { new Notice(t("documentLinkHint")); return; }
      try {
        if (target.branch.archived) throw new Error("Archived branch");
        if (source.memory) controller.setMemoryPin(target.branch, source.memory, true);
        else controller.setDocumentLink(target.branch, source.id, true);
        this.select(target.id);
      } catch {
        new Notice(t("documentFailed"));
      }
      return;
    }
    if (target?.document) { new Notice(t("documentLinkHint")); return; }
    const message = this.sourceMessage(source);
    if (!message) return;
    try {
      if (!target) {
        if (!point) return;
        const branch = controller.fork(source.branch, message.id, { start: 0, end: 0 });
        controller.setNode(branch, { x: this.coordinate(point.x), y: this.coordinate(point.y) });
        this.openComposer(branch.id);
      } else if (source.id !== target.id) {
        if (target.branch.parentId === source.branch.id && target.branch.anchor?.messageId === message.id) {
          if (target.branch.detachedParent && !target.branch.archived) controller.setContextLink(target.branch, "parent", true);
          this.select(target.id);
          return;
        }
        const existing = target.branch.merges.find(merge => merge.anchor.messageId === message.id);
        if (existing?.detached && !target.branch.archived) controller.setContextLink(target.branch, existing.id, true);
        else if (!existing) {
          controller.merge(target.branch, source.branch, message.id, message.content, "path", true);
          this.openComposer(draftNodeId(target.branch.id));
          return;
        }
        this.select(target.id);
      }
    } catch {
      new Notice(t("graphLinkRejected"));
    }
  }

  private worldPoint(event: MouseEvent): Point {
    const rect = this.stage.getBoundingClientRect();
    const camera = this.camera!;
    return { x: (event.clientX - rect.left - camera.x) / camera.scale, y: (event.clientY - rect.top - camera.y) / camera.scale };
  }

  private coordinate(value: number) { return Math.max(-1e9, Math.min(1e9, Math.round(value))); }

  private nodeActions(): MenuAction[] {
    const actions = this.selectedNodeActions();
    const id = this.selectedId ?? "";
    const include = this.contextExcluded.get(id);
    const exclude = this.contextSources.get(id);
    const composerContext = this.composer && !this.plugin.contextInspection && !this.plugin.focusedDraft;
    if (composerContext && exclude && exclude !== "quote") actions.unshift({ icon: "eye-off", label: t("contextExcludeNode"),
      run: () => this.composer?.exclude(exclude, true) });
    if (composerContext && include) actions.unshift({ icon: "eye", label: t("contextIncludeNode"),
      run: () => this.composer?.exclude(include, false) });
    const omission = this.contextOmitted.get(id);
    if (this.contextReady && !exclude && !include) {
      const labels = { budget: "contextReasonBudget", mode: "contextReasonMode", covered: "covered", unavailable: "contextReasonUnavailable", "after-fork": "contextAfterFork" } as const;
      actions.unshift({ icon: "info", label: t(omission ? labels[omission] : "contextNotIncluded"), disabled: true, run: () => {} });
    }
    return actions;
  }

  private selectedNodeActions(): MenuAction[] {
    const node = this.selectedId && this.nodes.get(this.selectedId);
    const controller = this.plugin.controller;
    if (!node || !controller) return [];
    const { branch, message, document, memory } = node;
    if (document) {
      const selected = controller.selected;
      if (memory) {
        const attached = selected.context?.pins.some(pin => pin.memoryId === memory.id || pin.path === memory.path);
        return [
          { icon: "file-text", label: t("documentOpen"), run: () => this.openDocument(document.path, true) },
          { icon: attached ? "unlink" : "link", label: t(attached ? "detachContext" : "attachContext") + " · " + selected.title,
            disabled: selected.archived, run: () => {
              try { controller.setMemoryPin(selected, memory, !attached); }
              catch { new Notice(t("memoryFailed")); }
            } },
        ];
      }
      return [
        { icon: "file-text", label: t("documentOpen"), run: () => this.openDocument(document.path) },
        { icon: "link", label: t("documentAttach") + " · " + selected.title, disabled: !!selected.documents?.includes(document.id),
          run: () => { this.startLink(node); this.completeLink(this.nodes.get(selected.id)); } },
        ...(!document.summaryOf && !controller.chat.ui.documents?.some(item => item.summaryOf === document.id) ? [{ icon: "file-text",
          label: t("fileSummary"), description: t("fileSummaryOffer"), run: () => this.openDocumentSummary(document, selected) }] : []),
        { icon: "x", label: t("documentRemove"), description: t("documentRemoveHint"), run: () => controller.removeDocument(document) },
      ];
    }
    const actions: MenuAction[] = [
      { icon: "arrow-up-right", label: t("graphOpen"), description: t("graphOpenHint"), run: () => this.navigate() },
    ];
    if (node.draft || !branch.turns.length || this.sourceMessage(node)) actions.unshift({ icon: "message-square-plus", label: t("graphReply"),
      description: t("graphReplyHint"), run: () => this.openComposer(node.id) });
    if (this.sourceMessage(node) && message) {
      actions.push({ icon: "git-merge", label: t("mergeInto"), description: t("mergeMode"),
        run: () => this.plugin.showModal(new MergeDialog(this.app, controller, branch, message, message.content)) });
    }
    if (this.sourceMessage(node) && message) {
      actions.push({ icon: "git-fork", label: t("fork"), description: t("graphForkHint"),
        disabled: branch.archived, run: () => { void this.plugin.openChat(controller.fork(branch, message.id)); } });
    }
    if (!message && !node.draft) {
      actions.push({ icon: "pencil", label: t("renameBranch"), run: () => this.renameBranch(branch) });
      const hidden = branch.archived || (branch === controller.root && controller.chat.ui.hideRootOnGraph);
      actions.push({ icon: hidden ? "archive-restore" : "x", label: t(hidden ? "restoreBranch" : "graphRemove"),
        description: t("graphShowArchivedHint"), run: () => this.removeOrRestore(branch, !!hidden) });
      actions.push({ icon: "group", label: t("graphGroup"), description: t("graphGroupHint"), run: () => this.editGroup(node) });
    }
    if (!message || message.role === "user") {
      for (const edge of this.links.get(node.id) ?? []) {
        if (edge.to !== node.id || edge.kind === "message" || edge.kind === "reply") continue;
        if (edge.kind === "memory-context") {
          const memory = this.nodes.get(edge.from)?.memory;
          if (memory) actions.push({ icon: "unlink", label: t("detachContext") + " · " + memory.title,
            disabled: branch.archived, run: () => controller.setMemoryPin(branch, memory, false) });
          continue;
        }
        if (edge.kind === "document") {
          const document = this.nodes.get(edge.from)?.document;
          if (document) actions.push({ icon: "unlink", label: t("documentDetach") + " · " + document.path.split("/").at(-1),
            disabled: branch.archived, run: () => controller.setDocumentLink(branch, document.id, false) });
          continue;
        }
        const source = this.nodes.get(edge.from);
        actions.push({
          icon: edge.detached ? "link" : "unlink",
          label: t(edge.detached ? "attachContext" : "detachContext") + " · " + (source?.branch?.title ?? ""),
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
    if (node.document) { this.openDocument(node.document.path, !!node.memory); return; }
    const { branch, message } = node;
    const anchor = message && !(message.role === "assistant" && message.status === "streaming") ? makeAnchor(message) : undefined;
    this.closeDetail();
    void this.plugin.openChatBeside(this.leaf, branch, anchor);
  }

  private renameBranch(branch: Branch) {
    const node = this.nodes.get(branch.id);
    if (!node || !this.camera) return;
    this.closeDetail();
    this.editing = { id: branch.id, value: branch.title };
    const card = this.nodeEls.get(branch.id);
    if (card) this.mountRename(card, this.editing);
    else {
      const center = this.center(), scale = Math.max(0.75, this.camera.scale);
      this.setCamera({ scale, x: center.x - (node.x + node.width / 2) * scale,
        y: center.y - (node.y + node.height / 2) * scale });
    }
  }

  private mountRename(card: HTMLElement, edit: { id: string; value: string }) {
    if (card.querySelector(".dendrite-node-rename")) return;
    const input = card.createEl("input", { cls: "dendrite-node-rename",
      attr: { type: "text", maxlength: 100, "aria-label": t("renameBranch") } });
    input.value = edit.value;
    const finish = (save: boolean) => {
      if (this.editing !== edit || !input.isConnected) return;
      this.editing = undefined;
      input.remove();
      const controller = this.plugin.controller, branch = controller?.branch(edit.id);
      if (save && branch && edit.value.trim()) controller?.rename(branch, edit.value);
    };
    input.addEventListener("input", () => { edit.value = input.value; });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("keydown", event => {
      if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.key === "Enter");
    });
    input.focus({ preventScroll: true });
    input.select();
  }

  private editGroup(node: ConversationNode) {
    if (!node.branch) return;
    const branch = node.branch;
    this.plugin.showModal(new TextDialog(this.app, t("graphGroup"), node.group ?? "", value => {
      const current = this.nodes.get(node.id) ?? node;
      this.plugin.controller?.setNode(branch, { x: current.x, y: current.y, group: value.trim() || undefined });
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

  private openBudgetSummary() {
    const boundary = this.budgetBoundary;
    if (!boundary) return;
    const composer = this.composer;
    this.plugin.showModal(new SummaryDialog(this.plugin, boundary.branch, () => this.refreshContextHighlight(), {
      boundary: boundary.partId, draft: boundary.draft,
      onSave: boundary.draft.fork && composer?.forks ? (summary, smart) => composer.saveSummary(summary, smart) : undefined,
    }));
  }

  private positionBudgetNote(width: number, height: number) {
    const camera = this.camera;
    const boundary = this.budgetBoundary && this.nodes.get(this.budgetBoundary.nodeId);
    if (!camera || !boundary) { this.budgetNote.hidden = true; return; }
    const node = this.dragPosition(boundary);
    const x = camera.x + node.x * camera.scale, y = camera.y + node.y * camera.scale;
    const right = x + node.width * camera.scale, bottom = y + node.height * camera.scale;
    this.budgetNote.hidden = right < 0 || bottom < 0 || x > width || y > height;
    if (this.budgetNote.hidden) return;
    const w = this.budgetNote.offsetWidth, h = this.budgetNote.offsetHeight;
    const left = right + w + 18 <= width ? right + 12 : x - w - 12;
    this.budgetNote.style.left = Math.max(6, Math.min(width - w - 6, left)) + "px";
    this.budgetNote.style.top = Math.max(6, Math.min(height - h - 6, y)) + "px";
  }

  private showFutureNode(branchId?: string) {
    if (this.futureBranchId === branchId) return;
    this.futureBranchId = branchId;
    this.raster = undefined;
    this.schedulePaint();
  }

  nextMessagePosition(branchId: string) {
    if (this.version !== this.plugin.controller?.graphVersion) return;
    return this.nextPlacement(branchId)?.position;
  }

  private nextPlacement(branchId: string) {
    if (!this.index) return;
    return nextMessagePlacement(this.projection?.sections.get(branchId), this.index);
  }

  private placeFutureNode(scale: number) {
    const id = this.futureBranchId;
    const placement = id ? this.nextPlacement(id) : undefined;
    this.futureNode.hidden = !placement;
    if (!placement || !id) return;
    const { source, position } = placement;
    const from = this.dragPosition(source);
    const x = position.x + from.x - source.x;
    const y = position.y + from.y - source.y;
    this.futureNode.style.left = x + "px";
    this.futureNode.style.top = y + "px";
    this.futureNode.dataset.branchId = id;
    this.futureNode.style.borderWidth = Math.max(2.5, Math.min(8, 2 / scale)) + "px";
    return { from, to: { x, y, width: nodeWidth, height: nodeHeight }, draftId: draftNodeId(id) };
  }

  private clearContextHighlight() {
    this.stage.win.clearTimeout(this.contextTimer);
    this.contextGeneration++;
    this.contextKey = "";
    this.budgetBoundary = undefined;
    if (this.budgetNote) this.budgetNote.hidden = true;
    this.contextExcluded.clear();
    this.contextOmitted.clear();
    if (!this.contextReady) return;
    this.contextReady = false;
    this.contextSources.clear();
    this.raster = undefined;
    this.schedulePaint();
  }

  private refreshContextHighlight() {
    if (!this.inViewport || this.stage.doc.hidden) return;
    const composer = this.composer;
    const inspection = this.plugin.contextInspection;
    const focus = this.plugin.focusedDraft;
    const branch = inspection?.branch ?? focus?.branch ?? composer?.branch;
    if (!branch || branch.archived || this.plugin.controller?.isBusy(branch)) {
      this.showFutureNode();
      if (this.contextKey || this.contextSources.size) this.clearContextHighlight();
      return;
    }
    const draft = (inspection || focus ? inspection?.draft?.() : composer?.draftPreview)
      ?? { prompt: branch.draft, settings: branch.context };
    this.showFutureNode(draft.fork ? undefined : branch.id);
    const key = JSON.stringify([branch.id, draft, this.plugin.controller?.graphVersion, this.contextEpoch, this.plugin.provider.id, this.plugin.model,
      this.plugin.effort, this.plugin.codexPermission]);
    if (key === this.contextKey) return;
    this.contextKey = key;
    this.stage.win.clearTimeout(this.contextTimer);
    const generation = ++this.contextGeneration;
    this.contextTimer = this.stage.win.setTimeout(() => {
      if (!this.inViewport || this.stage.doc.hidden) { this.contextKey = ""; return; }
      void this.plugin.preview(branch, undefined, draft).then(({ graphSources, graphExcluded, graphOmitted, budgetBoundary, plan }) => {
        if (generation !== this.contextGeneration) return;
        this.contextReady = true;
        this.contextSources = plan.overflow ? new Map<string, string>() : graphSources;
        this.contextExcluded = graphExcluded;
        this.contextOmitted = graphOmitted;
        this.budgetBoundary = budgetBoundary && { ...budgetBoundary, branch, draft };
        this.raster = undefined;
        this.schedulePaint();
      }).catch(() => { if (generation === this.contextGeneration) this.clearContextHighlight(); });
    }, draft.prompt.trim() ? 300 : 0);
  }

  private cardKey(node: ConversationNode) {
    const { branch, document, memory, message } = node;
    const turn = node.mateId && this.nodes.get(node.mateId)?.message;
    const answer = message?.role === "assistant" ? message : turn;
    return JSON.stringify([node.width, node.height, node.group, branch?.title, branch?.archived, branch?.turns.length,
      branch && this.sectionColors.get(branch.id), document?.path, memory?.title, message?.content.slice(0, 900),
      answer && answer.role === "assistant" ? [answer.status, answer.model, answer.usage, answer.usageAttempt] : undefined]);
  }

  private removeCard(id: string, element: HTMLElement) {
    if (element.contains(this.stage.doc.activeElement)) this.stage.focus({ preventScroll: true });
    element.remove();
    const renderer = this.cardRenderers.get(id);
    if (renderer) this.removeChild(renderer);
    this.cardRenderers.delete(id);
    this.nodeEls.delete(id);
    this.cardKeys.delete(id);
  }

  private schedulePaint() {
    const win = this.stage.doc.defaultView;
    if (this.frame !== undefined || !win || !this.camera || !this.inViewport || this.stage.doc.hidden) return;
    this.frame = win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.paint();
    });
  }

  private paint() {
    const camera = this.camera;
    if (!camera || !this.projection || !this.inViewport || this.stage.doc.hidden) return;
    const width = this.stage.clientWidth, height = this.stage.clientHeight;
    if (!width || !height) return;
    const drag = this.drag;
    const panning = !!drag?.moved && !drag.id && !drag.wire && !this.connection;
    const raster = this.raster;
    if (panning && raster && raster.width === width && raster.height === height && raster.scale === camera.scale) {
      const dx = camera.x - raster.x, dy = camera.y - raster.y;
      if (Math.abs(dx) <= panMargin && Math.abs(dy) <= panMargin) {
        this.world.setCssStyles({ transform: `translate3d(${dx}px, ${dy}px, 0)` });
        this.panTranslated = true;
        this.minimap.move(camera, width, height);
        this.positionComposer();
        this.positionDetail();
        this.positionBudgetNote(width, height);
        return;
      }
    }
    if (this.panTranslated) {
      this.world.setCssStyles({ transform: "" });
      this.panTranslated = false;
    }
    this.paintCamera();
    const { x, y, scale } = camera;
    this.stage.classList.toggle("has-context-selection", this.contextReady);
    const future = this.placeFutureNode(scale);
    const margin = panMargin + 32;
    const cardLimit = 72;
    this.visible = this.index?.query((-margin - x) / scale, (-margin - y) / scale,
      (width + margin - x) / scale, (height + margin - y) / scale) ?? [];
    if (drag?.moved && drag.members?.size && !drag.wire && this.index) {
      const dx = drag.point.x - drag.origin.x, dy = drag.point.y - drag.origin.y;
      this.visible = this.visible.filter(node => !drag.members!.has(node.id));
      const moved = this.index.query((-margin-x)/scale-dx, (-margin-y)/scale-dy, (width+margin-x)/scale-dx, (height+margin-y)/scale-dy);
      this.visible.push(...moved.filter(node => drag.members!.has(node.id)).map(node => this.dragPosition(node)));
    }
    const detailed = new Set<string>();
    if (scale >= 0.45) {
      for (const node of this.visible) {
        if (detailed.size >= cardLimit) break;
        if (x + (node.x + node.width) * scale >= 0 && x + node.x * scale <= width
          && y + (node.y + node.height) * scale >= 0 && y + node.y * scale <= height) detailed.add(node.id);
      }
      for (const node of this.visible) {
        if (detailed.size >= cardLimit) break;
        detailed.add(node.id);
      }
    }
    for (const [id, el] of this.nodeEls) {
      if (!detailed.has(id)) this.removeCard(id, el);
    }
    const visible = new Map(this.visible.map(node => [node.id, node]));
    for (const id of detailed) {
      const node = visible.get(id)!;
      let el = this.nodeEls.get(id);
      if (!el) { el = this.makeCard(node); this.cardKeys.set(id, this.cardKey(node)); }
      el.classList.toggle("is-in-context", this.contextSources.has(id));
      el.classList.toggle("is-future-placeholder", node.draft === true && node.branch.id === this.futureBranchId);
      el.style.left = node.x + "px";
      el.style.top = node.y + "px";
      const button = el.querySelector(".dendrite-graph-node");
      button?.setAttribute("aria-pressed", String(node.id === this.selectedId));
      el.classList.toggle("is-link-target", this.connection?.target === id);
    }
    this.nodeTools.disabled = !this.selectedId || !this.nodes.has(this.selectedId);
    this.paintInk(width + 2 * panMargin, height + 2 * panMargin, visible, detailed, future);
    this.raster = { ...camera, width, height };
    this.minimap.move(camera, width, height);
    this.positionComposer();
    this.positionDetail();
    this.positionBudgetNote(width, height);
    this.syncRunTimer();
  }

  private paintInk(width: number, height: number, visible: Map<string, ConversationNode>, detailed: Set<string>,
    future?: ReturnType<GraphView["placeFutureNode"]>) {
    const context = this.ink.getContext("2d");
    if (!context || !width || !height || !this.camera) return;
    const ratio = Math.min(1.5, this.stage.doc.defaultView?.devicePixelRatio ?? 1);
    const pixels = [Math.ceil(width * ratio), Math.ceil(height * ratio)];
    if (this.ink.width !== pixels[0]) this.ink.width = pixels[0];
    if (this.ink.height !== pixels[1]) this.ink.height = pixels[1];
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const camera = { ...this.camera, x: this.camera.x + panMargin, y: this.camera.y + panMargin };
    const { x, y, scale } = camera;
    const style = this.theme ??= this.stage.win.getComputedStyle(this.stage);
    const themed = (color: string, fallback: string) => style.getPropertyValue(color).trim() || fallback;
    const muted = themed("--text-muted", "#777");
    const palette = new Map<string, string>();
    const nodeColor = (node: ConversationNode) => {
      const [variable, fallback] = graphNodeHue(node, node.branch ? this.sectionColors.get(node.branch.id) ?? 0 : 0);
      let color = palette.get(variable);
      if (!color) { color = themed(variable, fallback); palette.set(variable, color); }
      return color;
    };
    const point = (node: ConversationNode, dx = 0, dy = 0) => ({
      x: x + (node.x + node.width * (1 + dx) / 2) * scale,
      y: y + (node.y + node.height * (1 + dy) / 2) * scale,
    });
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
    const coarse = scale < 0.27 && visible.size > 400;
    const cells = coarse ? new Set<number>() : undefined;
    const overscan = 116;
    const viewport = { left: panMargin, top: panMargin, right: width - panMargin, bottom: height - panMargin };
    const clip = { left: (-overscan - x) / scale, top: (-overscan - y) / scale,
      right: (width + overscan - x) / scale, bottom: (height + overscan - y) / scale };
    const candidates = new Set(this.edgeIndex?.query(clip));
    const drag = this.drag;
    if (drag?.moved && !drag.wire) {
      for (const id of drag.members ?? []) for (const edge of this.links.get(id) ?? []) candidates.add(edge);
    }
    if (future) for (const edge of this.links.get(future.draftId) ?? []) candidates.add(edge);
    const screen = (p: Point) => ({ x: x + p.x * scale, y: y + p.y * scale });
    const batches = new Map<string, { color: string; alpha: number; dash: number[]; lines: Path2D; heads?: Path2D }>();
    for (const edge of candidates) {
      const fromNode = this.nodes.get(edge.from), toNode = this.nodes.get(edge.to);
      const from = visible.get(edge.from) ?? (fromNode && this.dragPosition(fromNode));
      const to = visible.get(edge.to) ?? (toNode && this.dragPosition(toNode));
      if (!from || !to || (future?.draftId === to.id && edge.kind === "message")) continue;
      const target = future?.draftId === to.id ? future.to : to;
      const fromCard = detailed.has(from.id), toCard = target !== to || detailed.has(to.id);
      const curve = edgeCurve(from, target, fromCard, toCard, scale);
      const first = screen(curve.first), last = screen(curve.last), a = screen(curve.controlA), b = screen(curve.controlB);
      const { normal } = curve;
      const markerGap = Math.hypot(last.x - first.x, last.y - first.y) * 0.25;
      const sourceRadius = Math.min(markerGap, this.contextSources.has(from.id) || from.id === this.selectedId ? 8 : 5);
      const targetRadius = Math.min(markerGap, this.contextSources.has(to.id) || to.id === this.selectedId ? 8 : 5);
      if (!fromCard) { first.x += normal.x * sourceRadius; first.y += normal.y * sourceRadius; }
      if (!toCard) { last.x -= normal.x * targetRadius; last.y -= normal.y * targetRadius; }
      if (!curveOnScreen([first, last, a, b], width, height)) continue;
      const color = nodeColor(from);
      const emphasis = this.contextReady && !isContextEdge(edge, this.contextSources) ? 0.19 : edge.detached ? 0.34 : 0.82;
      const alpha = edgeOpacity(first, last, viewport, scale, emphasis);
      const dash = edge.detached ? [2, 5] : edge.kind === "merge" || edge.kind === "document" || edge.kind === "memory-context"
        ? (edge.path ? [9, 3] : [6, 4])
        : edge.kind === "revision" || edge.kind === "memory-link" || edge.kind === "document-summary" ? [2, 3] : [];
      const key = color + ":" + alpha + ":" + dash.join(",");
      let batch = batches.get(key);
      if (!batch) { batch = { color, alpha, dash, lines: new Path2D() }; batches.set(key, batch); }
      batch.lines.moveTo(first.x, first.y);
      if (coarse) batch.lines.lineTo(last.x, last.y);
      else batch.lines.bezierCurveTo(a.x, a.y, b.x, b.y, last.x, last.y);
      if (!curveOnScreen([last], width, height)) continue;
      const size = 1.15 + 2.85 * Math.min(1, scale / 0.45);
      const heads = batch.heads ??= new Path2D();
      heads.moveTo(last.x, last.y);
      heads.lineTo(last.x - normal.x * 2 * size - normal.y * size, last.y - normal.y * 2 * size + normal.x * size);
      heads.lineTo(last.x - normal.x * 2 * size + normal.y * size, last.y - normal.y * 2 * size - normal.x * size);
      heads.closePath();
    }
    for (const batch of batches.values()) {
      context.strokeStyle = batch.color;
      context.globalAlpha = batch.alpha;
      context.setLineDash(batch.dash);
      context.stroke(batch.lines);
      if (batch.heads) {
        context.fillStyle = batch.color;
        context.fill(batch.heads);
      }
    }
    context.globalAlpha = 1;
    context.setLineDash([]);
    for (const [id, node] of visible) {
      if (detailed.has(id) || (node.draft && node.branch.id === this.futureBranchId)) continue;
      const center = point(node);
      const included = this.contextSources.has(id);
      if (cells && !included && id !== this.selectedId) {
        const cell = Math.round(center.y / 8) * (Math.ceil(width / 8) + 32) + Math.round(center.x / 8);
        if (cells.has(cell)) continue;
        cells.add(cell);
      }
      const size = id === this.selectedId || included ? 7 : 4;
      context.globalAlpha = !included && this.contextReady ? 0.3 : 1;
      context.fillStyle = nodeColor(node);
      context.beginPath();
      if (node.document) context.roundRect(center.x - size * 0.75, center.y - size, size * 1.5, size * 2, 1);
      else if (!node.message) context.rect(center.x - size, center.y - size, 2 * size, 2 * size);
      else if (node.message.role === "user") {
        context.moveTo(center.x, center.y - size);
        context.lineTo(center.x + size, center.y);
        context.lineTo(center.x, center.y + size);
        context.lineTo(center.x - size, center.y);
      } else context.arc(center.x, center.y, size, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
    if (future) {
      const { first, last, controlA, controlB, normal } = edgeCurve(future.from, future.to, detailed.has(future.from.id), true, scale);
      const to = { x: x + last.x * scale, y: y + last.y * scale };
      context.strokeStyle = nodeColor(future.from);
      context.fillStyle = context.strokeStyle;
      context.setLineDash([5, 4]);
      context.beginPath();
      context.moveTo(x + first.x * scale, y + first.y * scale);
      context.bezierCurveTo(x + controlA.x * scale, y + controlA.y * scale, x + controlB.x * scale, y + controlB.y * scale, to.x, to.y);
      context.stroke();
      context.setLineDash([]);
      context.beginPath();
      context.moveTo(to.x, to.y);
      context.lineTo(to.x - normal.x * 8 - normal.y * 4, to.y - normal.y * 8 + normal.x * 4);
      context.lineTo(to.x - normal.x * 8 + normal.y * 4, to.y - normal.y * 8 - normal.x * 4);
      context.fill();
    }
    const source = this.connection && this.nodes.get(this.connection.source);
    const end = this.connection?.pointer;
    if (source && end) {
      const first = point(source, 1, 0);
      const last = { x: x + end.x * scale, y: y + end.y * scale };
      const bend = Math.min(106, Math.abs(last.x - first.x) / 2);
      context.strokeStyle = nodeColor(source);
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(first.x, first.y);
      context.bezierCurveTo(first.x + bend, first.y, last.x - bend, last.y, last.x, last.y);
      context.stroke();
      context.lineWidth = 1;
    }
  }

  private center() { return { x: this.stage.clientWidth / 2, y: this.stage.clientHeight / 2 }; }

  private fit() {
    const all = this.projection && [...this.projection.nodes, ...this.projection.groups];
    const center = this.center();
    if (!all?.length || !center.x || !center.y) return;
    const bounds = graphBounds(all);
    if (!bounds) return;
    const { left, top, right, bottom } = bounds;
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
    if (!camera || camera === this.paintedCamera) return;
    this.paintedCamera = camera;
    this.scene.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
    const step = Math.max(16, 24 * camera.scale);
    this.grid.style.backgroundSize = step + "px " + step + "px";
    this.grid.style.backgroundPosition = (camera.x + panMargin) + "px " + (camera.y + panMargin) + "px";
    this.zoomLabel.setText(Math.round(camera.scale * 100) + "%");
  }

  private beginDrag(event: PointerEvent) {
    if (event.button !== 0 || this.drag || !this.camera) return;
    const element = event.target as HTMLElement;
    if (element.closest(".dendrite-graph-card-tools,.dendrite-node-composer,.dendrite-node-detail,.dendrite-node-rename,.dendrite-context-budget-note") || (this.connection && !element.closest(".dendrite-graph-port"))) return;
    const targetId = element.closest<HTMLElement>("[data-graph-branch]")?.dataset.graphBranch;
    const node = targetId ? this.nodes.get(targetId) : this.hit(event);
    if (node?.draft && !element.closest(".dendrite-graph-port")) return;
    const origin = node ?? this.camera;
    const members = node ? new Set(node.mateId ? [node.id, node.mateId]
      : node.branch && !node.message ? (this.projection?.sections.get(node.branch.id) ?? []).map(item => item.id) : [node.id])
      : undefined;
    this.drag = { id: node?.id, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin, point: origin, members, moved: false, wire: !!element.closest(".dendrite-graph-port") };
  }

  private targetAt(event: MouseEvent) {
    const target = this.stage.doc.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-graph-branch]");
    if (target && this.stage.contains(target)) return this.nodes.get(target.dataset.graphBranch ?? "");
    return this.hit(event);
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
      if (!drag.id && !drag.wire) this.stage.classList.add("is-panning");
      const node = drag.id && this.nodes.get(drag.id);
      if (drag.wire && node) this.startLink(node);
    }
    if (drag.wire) {
      if (this.connection) {
        this.connection.pointer = this.worldPoint(event);
        this.connection.target = this.targetAt(event)?.id;
      }
      this.schedulePaint();
      return;
    }
    const scale = drag.id ? camera.scale : 1;
    drag.point = { x: drag.origin.x + dx / scale, y: drag.origin.y + dy / scale };
    if (drag.id) this.schedulePaint();
    else this.setCamera({ ...camera, ...drag.point }, false);
  }

  private dragPosition<T extends ConversationNode>(node: T): T {
    const drag = this.drag;
    return drag?.moved && !drag.wire && drag.members?.has(node.id) ? {
      ...node, x: node.x + drag.point.x - drag.origin.x, y: node.y + drag.point.y - drag.origin.y,
    } : node;
  }

  private finishDrag(event: PointerEvent, save: boolean) {
    const { drag, camera } = this;
    if (!drag || drag.pointer !== event.pointerId || !camera) return;
    this.drag = undefined;
    if (!drag.moved) return;
    this.ignoreClick = Date.now() + 150;
    this.stage.classList.remove("is-dragging", "is-panning");
    if (drag.wire) {
      const rect = this.stage.getBoundingClientRect();
      if (save && event.clientX >= rect.left && event.clientX < rect.right && event.clientY >= rect.top && event.clientY < rect.bottom) {
        this.completeLink(this.targetAt(event), this.worldPoint(event));
      } else this.cancelLink();
    } else if (drag.id) {
      const node = this.nodes.get(drag.id);
      if (save && node) {
        const position = { x: this.coordinate(drag.point.x), y: this.coordinate(drag.point.y) };
        this.select(drag.id);
        if (node.memory) this.plugin.controller?.setMemoryPosition(node.memory.id, position);
        else if (node.document) this.plugin.controller?.setDocumentPosition(node.document, position);
        else {
          const dx = drag.point.x - drag.origin.x, dy = drag.point.y - drag.origin.y;
          const messages: Record<string, Point> = {};
          for (const id of drag.members ?? []) {
            const member = this.nodes.get(id);
            if (member?.message) messages[id] = { x: this.coordinate(member.x + dx), y: this.coordinate(member.y + dy) };
          }
          this.plugin.controller?.moveGraph(node.message ? undefined : node.branch, { ...position, group: node.group }, messages);
        }
      } else this.schedulePaint();
    } else {
      this.setCamera({ ...(save ? drag.point : drag.origin), scale: camera.scale });
    }
  }
}
