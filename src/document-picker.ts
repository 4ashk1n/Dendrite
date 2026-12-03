import { FuzzySuggestModal, Modal, TFile, TFolder } from "obsidian";
import type { App } from "obsidian";
import { defaultContext } from "./context-types.ts";
import type { ContextDocument } from "./domain.ts";
import type { ContextDocuments } from "./documents.ts";
import { t } from "./i18n.ts";

export class DocumentPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly documents: ContextDocuments, private readonly choose: (file: TFile) => void,
    private readonly allMarkdown = false) {
    super(app);
    this.setPlaceholder(t(allMarkdown ? "graphMarkdownPick" : "documentPicker"));
  }

  getItems() {
    if (this.allMarkdown) return this.app.vault.getMarkdownFiles().filter(file => this.documents.isVaultNote(file.path));
    const start = this.app.vault.getAbstractFileByPath(this.documents.folder);
    if (!(start instanceof TFolder)) return [];
    const files: TFile[] = [];
    const queue = [start];
    for (let index = 0; index < queue.length && index < 1_000 && files.length < 300; index++) {
      for (const entry of queue[index].children) {
        if (entry instanceof TFile && this.documents.accepts(entry.path)) files.push(entry);
        else if (entry instanceof TFolder) queue.push(entry);
        if (files.length >= 300) break;
      }
    }
    return files;
  }

  getItemText(file: TFile) { return this.allMarkdown ? file.path : file.path.slice(this.documents.folder.length + 1); }
  onChooseItem(file: TFile) { this.choose(file); }
}

export class DocumentPreview extends Modal {
  private closed = false;

  constructor(app: App, private readonly documents: ContextDocuments, private readonly document: ContextDocument) { super(app); }

  onOpen() {
    this.setTitle(this.document.path.split("/").at(-1) ?? t("document"));
    const content = this.contentEl.createEl("pre", { cls: "dendrite-document-preview", text: t("planning") });
    void this.documents.sources([this.document], defaultContext).then(([source]) => {
      if (!this.closed) content.setText(source.text ?? t("documentUnavailable"));
    });
  }

  onClose() { this.closed = true; this.contentEl.empty(); }
}
