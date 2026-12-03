import { Notice } from "obsidian";
import { contextDocumentPath, contextLimits, maxDocuments } from "./context-types.ts";
import type { ChatController } from "./controller.ts";
import { DocumentPicker } from "./document-picker.ts";
import { documentAccept } from "./documents.ts";
import type { Branch } from "./domain.ts";
import { conversationGraph, documentTitle, graphTitleHeight, GraphViewport, headerWidth } from "./graph.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { iconButton, menuButton } from "./ui.ts";

export class ChatDocuments {
  private readonly button: HTMLButtonElement;
  private readonly sources: HTMLDetailsElement;
  private readonly summary: HTMLElement;
  private readonly chips: HTMLElement;
  private rendered = "";
  busy = false;

  constructor(form: HTMLFormElement, actions: HTMLElement, context: HTMLElement, inspect: () => void, private readonly plugin: Dendrite,
    private readonly controller: ChatController, private readonly branch: Branch, signal: AbortSignal, changed: () => void) {
    this.sources = context.createEl("details", { cls: "dendrite-branch-sources" });
    this.sources.hidden = true;
    this.summary = this.sources.createEl("summary");
    this.chips = this.sources.createDiv("dendrite-chat-documents");
    const note = this.sources.createDiv("dendrite-branch-sources-help");
    note.createEl("small", { text: t("documentBranchHint") });
    iconButton(note, "sliders-horizontal", t("contextInspector"), inspect);
    const input = form.createEl("input", { attr: { type: "file", multiple: "", accept: documentAccept } });
    input.hidden = true;
    const add = async (uploads: { name: string; load: () => Promise<string> }[]) => {
      if (this.busy || !this.available()) return;
      this.busy = true;
      changed();
      try {
        for (const { name, load } of uploads) {
          try {
            if (!this.available()) break;
            const known = this.controller.chat.ui.documents?.find(item => item.path === name);
            if (known && this.branch.documents?.includes(known.id)) continue;
            if ((this.branch.documents?.length ?? 0) >= contextLimits.pins ||
              (!known && (this.controller.chat.ui.documents?.length ?? 0) >= maxDocuments)) {
              new Notice(t("documentFailed") + " · " + name);
              break;
            }
            const path = await load();
            if (!this.available()) break;
            const graph = conversationGraph(this.controller.chat);
            const target = graph.nodes.find(node => node.id === this.branch.id);
            if (!target) break;
            const index = new GraphViewport(graph.nodes);
            const height = graphTitleHeight(documentTitle(path));
            const x = Math.max(-1e9, target.x - headerWidth - 42);
            let y = Math.min(1e9 - 100 * (height + 24), target.y);
            for (let n = 0; n < 100 && index.query(x - 12, y - 12, x + headerWidth + 12, y + height + 12).length; n++) {
              y += height + 24;
            }
            const node = this.controller.addDocument(path, { x, y });
            this.controller.setDocumentLink(this.branch, node.id, true);
          } catch {
            new Notice(t("documentFailed") + " · " + name);
          }
        }
        if (!(await this.controller.flush()) && this.available()) new Notice(t("storageWrite"));
      } finally {
        this.busy = false;
        if (!signal.aborted) changed();
      }
    };
    const addFiles = (files: FileList | null) => {
      const documents = plugin.documents;
      if (!documents) return;
      void add(Array.from(files ?? []).slice(0, 20).map(file => ({
        name: file.name, load: () => documents.importFile(file),
      })));
    };
    this.button = menuButton(actions, "paperclip", t("documentAttachBranch"), () => [
      { icon: "upload", label: t("documentImport"), description: t("documentChatImportHint"), run: () => input.click() },
      { icon: "folder-open", label: t("documentPick"), description: t("documentChatPickHint"), run: () => {
        const documents = plugin.documents;
        if (!documents) return;
        plugin.showModal(new DocumentPicker(plugin.app, documents, file => {
          void add([{ name: file.path, load: () => documents.addFromVault(file.path) }]);
        }));
      } },
    ], { signal });
    input.addEventListener("change", () => { addFiles(input.files); input.value = ""; }, { signal });
    form.addEventListener("dragover", event => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    }, { signal });
    form.addEventListener("drop", event => {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const path = transfer.getData("text/plain").trim();
      const documents = plugin.documents;
      if (transfer.files.length) {
        event.preventDefault();
        event.stopPropagation();
        addFiles(transfer.files);
      } else if (documents && contextDocumentPath(path) && plugin.app.vault.getFileByPath(path)) {
        event.preventDefault();
        event.stopPropagation();
        void add([{ name: path, load: () => documents.addFromVault(path) }]);
      }
    }, { signal });
  }

  private available() {
    return this.plugin.controller === this.controller && !!this.plugin.documents &&
      this.controller.chat.branches.includes(this.branch) && !this.branch.archived;
  }

  update() {
    const disabled = this.busy || !this.available();
    this.button.disabled = disabled;
    const links = new Set(this.branch.documents);
    const documents = (this.controller.chat.ui.documents ?? []).filter(item => links.has(item.id));
    const pins = (this.branch.context?.pins ?? []).filter(pin => pin.memoryId);
    const key = JSON.stringify([disabled, documents.map(({ id, path }) => [id, path]), pins]);
    if (key === this.rendered) return;
    this.rendered = key;
    this.chips.empty();
    const sources = [...documents.map(({ id, path }) => ({ path, detach: () => this.controller.setDocumentLink(this.branch, id, false) })),
      ...pins.flatMap(({ memoryId, path }) => memoryId ? [{ path, detach: () => this.controller.setMemoryPin(this.branch, { id: memoryId, path }, false) }] : [])];
    this.sources.hidden = !sources.length;
    if (!sources.length) this.sources.open = false;
    this.summary.setText(t("documentBranchSources") + " · " + sources.length);
    for (const { path, detach } of sources) {
      const name = path.split("/").at(-1) ?? path;
      const chip = this.chips.createDiv({ cls: "dendrite-chat-document", attr: { title: path } });
      chip.createSpan({ text: name, cls: "dendrite-chat-document-name" });
      iconButton(chip, "x", t("documentDetach") + " · " + name, detach).disabled = disabled;
    }
  }
}
