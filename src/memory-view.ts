import { ItemView, Modal, Notice } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton } from "./branch-dialogs.ts";
import { anchoredMessage, makeAnchor } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { knowledgeStatuses, newMemory, normalizeTerm, updateKnowledge } from "./memory.ts";
import type { MemoryKind, MemoryRecord, SourceRef } from "./memory.ts";
import type { MemoryEdit } from "./memory-vault.ts";

export const memoryViewType = "dendrite-memory";

const labels = { global: "memoryGlobal", project: "memoryProject", concept: "memoryKnowledge" } as const;

export function lines(value: string) {
  return [...new Set(value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean))];
}

export function dropdown(parent: HTMLElement, label: string, choices: readonly (readonly [string, string])[]) {
  const field = parent.createEl("label", { text: label });
  const select = field.createEl("select");
  for (const [id, text] of choices) select.createEl("option", { value: id, text });
  return select;
}

export function openSource(plugin: Dendrite, ref: SourceRef) {
  const branch = plugin.controller?.branch(ref.branchId);
  if (!branch) return;
  const message = ref.messageId && anchoredMessage(branch, ref.messageId);
  const anchor = message && (message.role !== "assistant" || message.status !== "streaming") ? makeAnchor(message) : undefined;
  void plugin.openChat(branch, anchor);
}

class MemoryEditor extends Modal {
  constructor(private readonly plugin: Dendrite, private readonly edit: MemoryEdit) { super(plugin.app); }

  onOpen() {
    const memory = this.plugin.memory!;
    const { draft, raw } = this.edit;
    this.setTitle(t(raw === undefined ? "newMemory" : "memoryEdit") + " · " + t(labels[draft.kind]));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const text = (key: "memoryTitle" | "memoryAliases" | "memoryBody" | "approvedFolders", value: string, rows?: number) => {
      const label = form.createEl("label", { text: t(key) });
      const field = rows ? label.createEl("textarea", { attr: { rows } }) : label.createEl("input", { attr: { maxlength: "120", required: "true" } });
      field.value = value;
      return field;
    };
    const title = text("memoryTitle", draft.title);
    const body = text("memoryBody", draft.body, 8);
    const aliases = draft.kind === "concept" ? text("memoryAliases", draft.aliases.join("\n"), 2) : undefined;
    const folders = draft.kind === "project" ? text("approvedFolders", draft.folders.join("\n"), 3) : undefined;
    const status = draft.kind === "concept"
      ? dropdown(form, t("allStatuses"), knowledgeStatuses.map(value => [value, t(value)] as const)) : undefined;
    if (status) status.value = draft.status;
    const linked = draft.kind === "concept" ? dropdown(form, t("memoryLinks"), memory.records()
      .filter(entry => entry.kind === "concept" && entry.id !== draft.id).map(entry => [entry.id, entry.title] as const)) : undefined;
    if (linked) {
      linked.multiple = true;
      linked.size = Math.max(1, Math.min(5, linked.options.length));
      for (const option of linked.options) option.selected = draft.links.includes(option.value);
    }
    if (draft.importedFrom) form.createEl("small", { text: t("importedFrom") + " · " + draft.importedFrom });
    const actions = form.createDiv("dendrite-controls");
    const submit = actions.createEl("button", { text: t("confirm"), attr: { type: "submit" }, cls: "mod-cta" });
    const error = form.createEl("small", { attr: { role: "status" } });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (submit.disabled || !title.value.trim()) return;
      const nextStatus = knowledgeStatuses.find(value => value === status?.value) ?? draft.status;
      submit.disabled = true;
      const fields = { ...draft, ...updateKnowledge(draft, nextStatus), title: title.value, body: body.value,
        aliases: aliases ? lines(aliases.value) : draft.aliases, folders: folders ? lines(folders.value) : draft.folders,
        links: linked ? [...linked.selectedOptions].map(option => option.value) : draft.links };
      void memory.save({ draft: fields, raw }).then(() => {
        new Notice(t("memorySaved"));
        this.close();
      }).catch(failure => {
        error.setText(t(failure instanceof Error && failure.message === "Duplicate concept" ? "memoryDuplicate" : "memoryFailed"));
      }).finally(() => { submit.disabled = false; });
    });
    if (raw !== undefined) actionButton(actions, t("trashMemory"), () => {
      if (form.querySelector(".dendrite-trash-confirm")) return;
      const confirm = form.createDiv("dendrite-trash-confirm");
      confirm.createEl("p", { text: t("confirmTrash") });
      const trash = actionButton(confirm, t("trashMemory"), () => {
        if (submit.disabled) return;
        submit.disabled = trash.disabled = true;
        void memory.trash(draft.id, raw).then(() => {
          new Notice(t("trashed"));
          this.close();
        }).catch(() => error.setText(t("memoryFailed"))).finally(() => { submit.disabled = trash.disabled = false; });
      });
      actionButton(confirm, t("cancel"), () => confirm.remove());
    });
  }
  onClose() { this.contentEl.empty(); }
}

class ImportMemory extends Modal {
  private closed = false;
  constructor(private readonly plugin: Dendrite, private readonly kind: MemoryKind) { super(plugin.app); }

  onOpen() {
    this.setTitle(t("memoryImport"));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const label = form.createEl("label", { text: t("importPath") });
    const input = label.createEl("input", { attr: { required: "true" } });
    const submit = form.createEl("button", { text: t("previewImport"), attr: { type: "submit" } });
    const status = form.createEl("small", { attr: { role: "status" } });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      const path = input.value.trim();
      void this.plugin.memory?.importNote(path).then(body => {
        if (this.closed) return;
        const draft = newMemory(this.kind, path.split("/").at(-1)?.replace(/\.md$/iu, "") ?? "");
        this.close();
        this.plugin.showModal(new MemoryEditor(this.plugin,
          { draft: { ...draft, body, importedFrom: "[[" + path.replace(/\.md$/iu, "") + "]]" } }));
      }).catch(() => status.setText(t("memoryFailed"))).finally(() => { submit.disabled = false; });
    });
  }

  onClose() { this.closed = true; this.contentEl.empty(); }
}

export class MemoryView extends ItemView {
  private kind: MemoryKind = "global";
  private graph = false;
  private status = "";
  private query = "";
  private results!: HTMLElement;
  private controls!: HTMLElement;
  private unsubscribe?: () => void;
  private unsubscribePlugin?: () => void;
  private project?: string;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }
  getViewType() { return memoryViewType; }
  getDisplayText() { return t("memory"); }
  getIcon() { return "brain"; }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass("dendrite");
    this.controls = this.contentEl.createDiv();
    this.results = this.contentEl.createDiv("dendrite-memory-results");
    this.subscribe();
    this.renderControls();
    this.renderItems();
    this.unsubscribePlugin = this.plugin.subscribe(() => {
      if (!this.unsubscribe && this.plugin.memory) { this.subscribe(); this.renderItems(); }
      const project = this.plugin.controller?.chat.conversation.projectId;
      if (project !== this.project) { this.project = project; this.renderItems(); }
    });
  }

  async onClose() { this.unsubscribe?.(); this.unsubscribePlugin?.(); this.unsubscribe = undefined; }

  private subscribe() { this.unsubscribe = this.plugin.memory?.subscribe(() => this.renderItems()); }

  private renderControls() {
    this.controls.empty();
    const tabs = this.controls.createDiv("dendrite-controls");
    actionButton(tabs, t("book"), () => { void this.plugin.openChat(); });
    for (const kind of ["global", "project", "concept"] as const) {
      const tab = actionButton(tabs, t(labels[kind]), () => {
        this.kind = kind;
        this.graph = false;
        this.renderControls();
        this.renderItems();
      });
      tab.setAttribute("aria-pressed", String(this.kind === kind && !this.graph));
    }
    const graph = actionButton(tabs, t("knowledgeGraph"), () => {
      this.kind = "concept";
      this.graph = !this.graph;
      this.renderControls();
      this.renderItems();
    });
    graph.setAttribute("aria-pressed", String(this.graph));
    const tools = this.controls.createDiv("dendrite-controls dendrite-memory-tools");
    const search = tools.createEl("input", { attr: { type: "search", placeholder: t("memorySearch"), "aria-label": t("memorySearch") } });
    search.value = this.query;
    search.addEventListener("input", () => { this.query = search.value; this.renderItems(); });
    if (this.kind === "concept") {
      const filter = dropdown(tools, t("allStatuses"), [["", t("allStatuses")],
        ...knowledgeStatuses.map(value => [value, t(value)] as const)]);
      filter.value = this.status;
      filter.addEventListener("change", () => { this.status = filter.value; this.renderItems(); });
    }
    actionButton(tools, t("newMemory"), () => {
      if (this.plugin.memory) this.plugin.showModal(new MemoryEditor(this.plugin, { draft: newMemory(this.kind) }));
    });
    actionButton(tools, t("memoryImport"), () => {
      if (this.plugin.memory) this.plugin.showModal(new ImportMemory(this.plugin, this.kind));
    });
  }

  private renderItems() {
    this.results.empty();
    const entries = this.plugin.memory?.records() ?? [];
    const query = normalizeTerm(this.query);
    const filtered = entries.filter(entry => entry.kind === this.kind && (!this.status || this.kind !== "concept" || entry.status === this.status)
      && [entry.title, ...entry.aliases].some(text => normalizeTerm(text).includes(query)));
    if (!filtered.length) this.results.createEl("p", { text: t("noMemory") });
    else if (this.graph) this.renderGraph(filtered);
    else {
      for (const entry of filtered) this.renderCard(entry, entries);
    }
  }

  private edit(entry: MemoryRecord) {
    void this.plugin.memory?.edit(entry.id).then(edit => this.plugin.showModal(new MemoryEditor(this.plugin, edit)))
      .catch(() => new Notice(t("memoryFailed")));
  }

  private renderCard(entry: MemoryRecord, entries: MemoryRecord[]) {
    const card = this.results.createEl("article", { cls: "dendrite-message dendrite-memory-card" });
    card.createEl("strong", { text: entry.title });
    if (entry.kind === "concept") card.createSpan({ cls: "dendrite-knowledge-status", text: t(entry.status) });
    if (entry.aliases.length) card.createEl("small", { text: entry.aliases.join(", ") });
    const tools = card.createDiv("dendrite-controls");
    actionButton(tools, t("memoryEdit"), () => this.edit(entry));
    actionButton(tools, t("memoryOpen"), () => { void this.app.workspace.openLinkText(entry.path, "", "tab"); });
    if (entry.kind === "project") {
      actionButton(tools, t("useProject"), () => {
        this.plugin.controller?.setProject(entry.id);
        void this.plugin.controller?.flush();
      }).disabled = this.plugin.controller?.chat.conversation.projectId === entry.id;
    }
    if (entry.undo) actionButton(tools, t("undoKnown"), () => {
      void this.plugin.memory?.undo(entry.id).catch(() => new Notice(t("memoryFailed")));
    });
    const links = card.createDiv("dendrite-controls");
    for (const id of entry.links) {
      const linked = entries.find(item => item.id === id);
      if (linked) actionButton(links, linked.title, () => this.edit(linked));
    }
    for (const ref of entry.sources) {
      const branch = this.plugin.controller?.branch(ref.branchId);
      if (branch) actionButton(links, t("sourceBranch") + " · " + branch.title, () => openSource(this.plugin, ref));
    }
    if (entry.importedFrom) card.createEl("small", { text: t("importedFrom") + " · " + entry.importedFrom });
  }

  private renderGraph(entries: MemoryRecord[]) {
    const graph = this.results.createDiv("dendrite-knowledge-graph");
    graph.style.height = (Math.ceil(entries.length / 3) * 100) + "px";
    const nodes = new Map(entries.map((entry, index) =>
      [entry.id, { x: 16 + (index % 3) * 200, y: 16 + Math.floor(index / 3) * 100 }]));
    const edges = new Set<string>();
    for (const entry of entries) {
      const from = nodes.get(entry.id)!;
      for (const id of entry.links) {
        const to = nodes.get(id);
        const key = [entry.id, id].sort().join(":");
        if (!to || to === from || edges.has(key)) continue;
        edges.add(key);
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const line = graph.createDiv("dendrite-knowledge-line");
        line.style.left = (from.x + 82) + "px";
        line.style.top = (from.y + 31) + "px";
        line.style.width = Math.hypot(dx, dy) + "px";
        line.style.transform = "rotate(" + Math.atan2(dy, dx) + "rad)";
      }
    }
    for (const entry of entries) {
      const point = nodes.get(entry.id)!;
      const node = actionButton(graph, "", () => this.edit(entry));
      node.className = "dendrite-knowledge-node status-" + entry.status;
      node.title = entry.title;
      node.style.left = point.x + "px";
      node.style.top = point.y + "px";
      node.createEl("strong", { text: entry.title });
      node.createEl("small", { text: t(entry.status) });
    }
  }
}
