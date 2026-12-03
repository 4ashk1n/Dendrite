import { ItemView, Modal, Notice, setIcon } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton } from "./branch-dialogs.ts";
import { anchoredMessage, makeAnchor } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { agentMemoryFile, allowedMemoryTags, memoryTags, newMemory, normalizeTerm } from "./memory.ts";
import type { MemoryRecord, SourceRef } from "./memory.ts";
import type { MemoryEdit } from "./memory-vault.ts";
import { iconButton, menuButton, workspaceHeader } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

export const memoryViewType = "dendrite-memory";

const labels = { global: "memoryGlobal", project: "memoryProject", concept: "memoryKnowledge", entry: "memoryProject" } as const;
const categories = {
  project: { icon: "folder", title: "memoryProject", hint: "memoryProjectHint" },
  global: { icon: "sliders-horizontal", title: "memoryGlobal", hint: "memoryGlobalHint" },
  agent: { icon: "bot", title: "memoryAgent", hint: "memoryAgentHint" },
} as const;
type Category = keyof typeof categories;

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
  constructor(private readonly plugin: Dendrite, private readonly edit: MemoryEdit, private readonly tagsOnly = false) {
    super(plugin.app);
  }

  onOpen() {
    const memory = this.plugin.memory!;
    const { draft, raw } = this.edit;
    this.setTitle(t(this.tagsOnly ? "editProjectTags" : raw === undefined ? "newMemory" : "memoryEdit") + " · " + t(labels[draft.kind]));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const text = (key: "memoryTitle" | "memoryBody" | "approvedFolders" | "projectTags", value: string, rows?: number) => {
      const label = form.createEl("label", { text: t(key) });
      const field = rows ? label.createEl("textarea", { attr: { rows } }) : label.createEl("input", { attr: { maxlength: "120", required: "true" } });
      field.value = value;
      return field;
    };
    const title = this.tagsOnly ? undefined : text("memoryTitle", draft.title);
    const body = this.tagsOnly ? undefined : text("memoryBody", draft.body, 8);
    const folders = !this.tagsOnly && draft.kind === "project" ? text("approvedFolders", draft.folders.join("\n"), 3) : undefined;
    const tags = draft.kind === "project" ? text("projectTags", (draft.tags ?? []).join("\n"), 3) : undefined;
    if (tags) form.createEl("small", { text: t("projectTagsHint") });
    const catalog = draft.kind === "entry" && draft.projectId ? memory.byId(draft.projectId)?.tags ?? [] : [];
    const selectedTags: [string, HTMLInputElement][] = [];
    if (catalog.length) {
      const choices = form.createEl("fieldset", { cls: "dendrite-memory-tag-options" });
      choices.createEl("legend", { text: t("projectTags") });
      const selected = allowedMemoryTags(draft.tags, catalog);
      for (const tag of catalog) {
        const label = choices.createEl("label");
        const check = label.createEl("input", { attr: { type: "checkbox" } });
        check.checked = selected.includes(tag);
        label.createSpan({ text: tag });
        selectedTags.push([tag, check]);
      }
    }
    if (draft.importedFrom) form.createEl("small", { text: t("importedFrom") + " · " + draft.importedFrom });
    const actions = form.createDiv("dendrite-controls");
    const submit = actions.createEl("button", { text: t("confirm"), attr: { type: "submit" }, cls: "mod-cta" });
    const error = form.createEl("small", { attr: { role: "status" } });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (submit.disabled || title && !title.value.trim()) return;
      const rawTags = tags ? lines(tags.value) : [];
      const catalog = memoryTags(rawTags);
      if (tags && (rawTags.some(tag => !memoryTags([tag]).length) || rawTags.length > 24)) {
        error.setText(t("invalidProjectTags"));
        return;
      }
      submit.disabled = true;
      const fields = { ...draft, title: title?.value ?? draft.title, body: body?.value ?? draft.body, folders: folders ? lines(folders.value) : draft.folders,
        tags: tags ? catalog : selectedTags.filter(([, input]) => input.checked).map(([tag]) => tag) };
      void memory.save({ draft: fields, raw }).then(async saved => {
        if (saved.kind === "project" && raw === undefined) {
          this.plugin.controller?.setProject(saved.id);
          if (await this.plugin.controller?.flush() === false) new Notice(t("storageWrite"));
        }
        new Notice(t("memorySaved"));
        this.close();
      }).catch(() => error.setText(t("memoryFailed"))).finally(() => { submit.disabled = false; });
    });
    if (!this.tagsOnly && raw !== undefined) actionButton(actions, t("trashMemory"), () => {
      if (form.querySelector(".dendrite-trash-confirm")) return;
      const confirm = form.createDiv("dendrite-trash-confirm");
      confirm.createEl("p", { text: t("confirmTrash") });
      const trash = actionButton(confirm, t("trashMemory"), () => {
        if (submit.disabled) return;
        submit.disabled = trash.disabled = true;
        void memory.trash(draft.id, raw).then(async () => {
          const controller = this.plugin.controller;
          if (controller?.chat.conversation.projectId === draft.id) {
            controller.setProject();
            if (!(await controller.flush())) new Notice(t("storageWrite"));
          }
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
  constructor(private readonly plugin: Dendrite, private readonly kind: "global" | "entry",
    private readonly projectId?: string) { super(plugin.app); }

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
          { draft: { ...draft, projectId: this.projectId, body, importedFrom: "[[" + path.replace(/\.md$/iu, "") + "]]" } }));
      }).catch(() => status.setText(t("memoryFailed"))).finally(() => { submit.disabled = false; });
    });
  }

  onClose() { this.closed = true; this.contentEl.empty(); }
}

export class MemoryView extends ItemView {
  private category: Category = "project";
  private tag = "";
  private query = "";
  private results!: HTMLElement;
  private controls!: HTMLElement;
  private categoryNav!: HTMLElement;
  private resultCount?: HTMLElement;
  private projectSelect?: HTMLSelectElement;
  private filters?: HTMLElement;
  private autoMemory?: { toggle: HTMLInputElement; status: HTMLElement };
  private entryActions: HTMLButtonElement[] = [];
  private readonly categoryCounts = new Map<Category, HTMLElement>();
  private menuLifetime?: AbortController;
  private unsubscribe?: () => void;
  private unsubscribePlugin?: () => void;
  private project?: string;
  private agentAvailable = false;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }
  getViewType() { return memoryViewType; }
  getDisplayText() { return t("memory"); }
  getIcon() { return "brain"; }

  private get agentPath() { return this.plugin.workspaceFolder + "/Agent/" + agentMemoryFile; }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass("dendrite", "dendrite-memory-view");
    workspaceHeader(this.contentEl, this.plugin, "memory");
    this.menuLifetime = new AbortController();
    this.project = this.plugin.controller?.chat.conversation.projectId;
    const layout = this.contentEl.createDiv("dendrite-memory-layout");
    this.categoryNav = layout.createEl("nav", { cls: "dendrite-memory-nav", attr: { "aria-label": t("memory") } });
    const content = layout.createDiv("dendrite-memory-content");
    this.controls = content.createDiv();
    this.results = content.createDiv("dendrite-memory-results");
    this.subscribe();
    this.renderControls();
    this.renderItems();
    this.unsubscribePlugin = this.plugin.subscribe(() => {
      this.updateAutoMemory();
      if (!this.unsubscribe && this.plugin.memory) { this.subscribe(); this.renderItems(); }
      const project = this.plugin.controller?.chat.conversation.projectId;
      if (project !== this.project) {
        this.project = project;
        this.tag = "";
        this.renderItems();
      }
      if (this.category === "agent" && !!this.app.vault.getFileByPath(this.agentPath) !== this.agentAvailable) this.renderItems();
    });
  }

  async onClose() {
    this.unsubscribe?.();
    this.unsubscribePlugin?.();
    this.unsubscribe = undefined;
    this.menuLifetime?.abort();
    this.categoryCounts.clear();
  }

  private subscribe() { this.unsubscribe = this.plugin.memory?.subscribe(() => this.renderItems()); }

  private renderControls() {
    this.controls.empty();
    this.categoryNav.empty();
    this.categoryCounts.clear();
    this.projectSelect = undefined;
    this.resultCount = undefined;
    this.filters = undefined;
    this.autoMemory = undefined;
    this.entryActions = [];
    this.categoryNav.createEl("small", { text: t("memoryUser"), cls: "dendrite-memory-nav-title" });
    for (const [id, config] of Object.entries(categories) as [Category, typeof categories[Category]][]) {
      const tab = iconButton(this.categoryNav, config.icon, t(config.title), () => {
        this.category = id;
        this.tag = "";
        this.query = "";
        this.renderControls();
        this.renderItems();
        this.categoryNav.querySelector<HTMLElement>("[aria-current]")?.focus();
      }, { text: true, cls: id === "agent" ? "dendrite-category dendrite-memory-agent-tab" : "dendrite-category" });
      if (this.category === id) tab.setAttribute("aria-current", "page");
      if (id !== "agent") {
        this.categoryCounts.set(id, tab.createSpan({ cls: "dendrite-category-count", attr: { "aria-hidden": "true" } }));
      }
    }
    const config = categories[this.category];
    const top = this.controls.createDiv("dendrite-memory-heading");
    const title = top.createDiv();
    title.createEl("h2", { text: t(config.title) });
    title.createEl("p", { text: t(config.hint) });
    if (this.category === "agent") return;

    const tools = top.createDiv("dendrite-memory-actions");
    const kind = this.category === "global" ? "global" : "entry";
    if (kind === "entry") iconButton(tools, "folder-plus", t("newProject"), () => this.create("project"), { text: true });
    const importButton = iconButton(tools, "upload", t("memoryImport"), () => {
      if (this.plugin.memory) this.plugin.showModal(new ImportMemory(this.plugin, kind, this.project));
    }, { text: true });
    const createButton = iconButton(tools, "plus", t("newMemory"), () => this.create(kind), { text: true, cls: "dendrite-primary" });
    if (kind === "entry") this.entryActions.push(importButton, createButton);

    const filters = this.controls.createDiv("dendrite-memory-tools");
    if (this.category === "project") {
      this.projectSelect = dropdown(filters, t("currentProject"), []);
      this.projectSelect.addEventListener("change", () => {
        this.plugin.controller?.setProject(this.projectSelect?.value || undefined);
        void this.plugin.controller?.flush();
      });
    }
    const searchBox = filters.createDiv("dendrite-memory-search");
    setIcon(searchBox.createSpan({ attr: { "aria-hidden": "true" } }), "search");
    const search = searchBox.createEl("input", { attr: { type: "search", placeholder: t("memorySearch"), "aria-label": t("memorySearch") } });
    search.value = this.query;
    search.addEventListener("input", () => { this.query = search.value; this.renderItems(); });
    this.resultCount = filters.createSpan({ cls: "dendrite-results-count", attr: { role: "status" } });
    if (this.category === "project") {
      const row = this.controls.createDiv("dendrite-auto-memory");
      const label = row.createEl("label");
      const toggle = label.createEl("input", { attr: { type: "checkbox" } });
      label.createSpan({ text: t("autoProjectMemory") });
      const status = row.createEl("small", { attr: { role: "status" } });
      this.autoMemory = { toggle, status };
      toggle.onchange = () => this.plugin.setAutoProjectMemory(toggle.checked);
      this.updateAutoMemory();
      this.filters = this.controls.createDiv("dendrite-memory-tags");
    }
  }

  private updateAutoMemory() {
    if (!this.autoMemory) return;
    const { toggle, status } = this.autoMemory;
    toggle.checked = this.plugin.autoProjectMemory;
    const label = t(this.plugin.projectMemoryStatus());
    if (status.textContent !== label) status.setText(label);
  }

  private create(kind: "entry" | "project" | "global") {
    if (!this.plugin.memory || kind === "entry" && !this.project) return;
    const draft = newMemory(kind);
    if (kind === "entry") draft.projectId = this.project;
    this.plugin.showModal(new MemoryEditor(this.plugin, { draft }));
  }

  private empty(message: Parameters<typeof t>[0]) {
    const empty = this.results.createDiv("dendrite-memory-empty");
    setIcon(empty.createDiv({ cls: "dendrite-empty-mark", attr: { "aria-hidden": "true" } }), categories[this.category].icon);
    empty.createEl("p", { text: t(message) });
    return empty;
  }

  private renderItems() {
    this.results.empty();
    const entries = this.plugin.memory?.records() ?? [];
    const projects = entries.filter(entry => entry.kind === "project");
    const selected = projects.find(project => project.id === this.project);
    this.categoryCounts.get("global")?.setText(String(entries.filter(entry => entry.kind === "global").length));
    this.categoryCounts.get("project")?.setText(String(projects.length));
    if (this.category === "agent") {
      this.agentAvailable = !!this.app.vault.getFileByPath(this.agentPath);
      const box = this.empty(this.agentAvailable ? "memoryAgentReady" : "memoryAgentEmpty");
      box.createEl("code", { text: this.agentPath });
      if (this.agentAvailable) iconButton(box, "file-text", t("memoryOpen"), () => {
        void this.app.workspace.openLinkText(this.agentPath, "", "tab");
      }, { text: true });
      return;
    }

    if (this.projectSelect) {
      const select = this.projectSelect;
      const key = JSON.stringify(projects.map(({ id, title }) => [id, title]));
      if (select.dataset.projects !== key) {
        select.empty();
        select.createEl("option", { value: "", text: t("noProject") });
        for (const project of projects) select.createEl("option", { value: project.id, text: project.title });
        select.dataset.projects = key;
      }
      select.value = selected?.id ?? "";
    }
    for (const button of this.entryActions) button.disabled = !selected;
    const catalog = selected?.tags ?? [];
    if (this.tag && this.tag !== "!" && !catalog.includes(this.tag)) this.tag = "";
    if (this.filters) {
      this.filters.empty();
      if (selected) {
        iconButton(this.filters, "tags", t("editProjectTags"), () => this.edit(selected, true), { text: true });
        for (const [id, label] of [["", t("allMemoryEntries")], ...catalog.map(tag => [tag, tag]), ["!", t("untaggedMemory")]]) {
          const button = this.filters.createEl("button", { cls: "dendrite-memory-tag", text: label,
            attr: { type: "button", "aria-pressed": String(id === this.tag) } });
          button.onclick = () => {
            this.tag = id;
            const index = [...button.parentElement!.children].indexOf(button);
            this.renderItems();
            (this.filters?.children[index] as HTMLElement | undefined)?.focus();
          };
        }
      }
    }
    const query = normalizeTerm(this.query);
    const inView = entries.filter(entry => this.category === "global" ? entry.kind === "global"
      : entry.kind === "entry" && entry.projectId === selected?.id);
    const filtered = inView.filter(entry => {
      const tags = allowedMemoryTags(entry.tags, catalog);
      return (!this.tag || (this.tag === "!" ? !tags.length : tags.includes(this.tag)))
        && [entry.title, ...entry.aliases, ...tags].some(text => normalizeTerm(text).includes(query));
    });
    this.resultCount?.setText(t("entriesCount") + " · " + filtered.length);
    if (selected && this.category === "project" && !query && !this.tag) {
      this.renderCard(this.results, selected, []);
    }
    if (!filtered.length) {
      this.empty(query || this.tag ? "memoryNoSearch" : this.category === "global" ? "memoryNoGlobal"
        : selected ? "memoryNoEntries" : "memoryNoProject");
      return;
    }
    const grid = this.results.createDiv("dendrite-memory-grid");
    for (const entry of filtered) this.renderCard(grid, entry, allowedMemoryTags(entry.tags, catalog));
  }

  private edit(entry: MemoryRecord, tagsOnly = false) {
    void this.plugin.memory?.edit(entry.id).then(edit => this.plugin.showModal(new MemoryEditor(this.plugin, edit, tagsOnly)))
      .catch(() => new Notice(t("memoryFailed")));
  }

  private renderCard(grid: HTMLElement, entry: MemoryRecord, tags: string[]) {
    const card = grid.createEl("article", { cls: "dendrite-memory-card" });
    const header = card.createDiv("dendrite-memory-card-header");
    const title = header.createEl("button", { cls: "dendrite-memory-title", text: entry.title, attr: { type: "button" } });
    title.onclick = () => this.edit(entry);
    const actions: MenuAction[] = [
      { icon: "pencil", label: t("memoryEdit"), description: t("memoryEditHint"), run: () => this.edit(entry) },
      { icon: "file-text", label: t("memoryOpen"), description: t("memoryOpenHint"),
        run: () => { void this.app.workspace.openLinkText(entry.path, "", "tab"); } },
    ];
    menuButton(header, "ellipsis", t("memoryEntryTools"), () => actions, { signal: this.menuLifetime?.signal });
    if (tags.length) {
      const row = card.createDiv("dendrite-memory-tags");
      for (const tag of tags) row.createSpan({ cls: "dendrite-memory-tag", text: tag });
    }
    const links = card.createDiv("dendrite-memory-links");
    for (const ref of entry.sources) {
      const branch = this.plugin.controller?.branch(ref.branchId);
      if (branch) iconButton(links, "corner-up-left", t("sourceBranch") + " · " + branch.title, () => openSource(this.plugin, ref), { text: true });
    }
    if (entry.importedFrom) card.createEl("small", { text: t("importedFrom") + " · " + entry.importedFrom });
  }
}
