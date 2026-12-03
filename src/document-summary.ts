import { Modal } from "obsidian";
import { contextLimits } from "./context-types.ts";
import { DraftToolError } from "./draft-tools.ts";
import type { Branch, ContextDocument } from "./domain.ts";
import { documentTitle } from "./graph.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { ProviderError } from "./provider.ts";

export class DocumentSummaryDialog extends Modal {
  private readonly lifetime = new AbortController();

  constructor(private readonly plugin: Dendrite, private readonly document: ContextDocument, private readonly branch: Branch,
    private readonly save: (text: string, excerpt: boolean, use: boolean) => Promise<void>) { super(plugin.app); }

  onOpen() {
    this.setTitle(t("fileSummary") + " · " + documentTitle(this.document.path));
    const content = this.contentEl.createDiv("dendrite-dialog");
    content.createEl("p", { text: t("fileSummaryModelHint") });
    const status = content.createEl("small", { attr: { role: "status" } });
    const draftLabel = content.createEl("label", { text: t("fileSummaryDraft") });
    const draft = draftLabel.createEl("textarea", { attr: { rows: 9 } });
    const useLabel = content.createEl("label");
    const use = useLabel.createEl("input", { attr: { type: "checkbox" } });
    useLabel.createSpan({ text: t("fileSummaryUse") + " · " + this.branch.title });
    const replacesOriginal = !!this.branch.documents?.includes(this.document.id);
    use.disabled = !!this.branch.archived || (!replacesOriginal && (this.branch.documents?.length ?? 0) >= contextLimits.pins);
    use.checked = !use.disabled;
    const actions = content.createDiv("dendrite-controls");
    const generate = actions.createEl("button", { text: t("fileSummaryGenerate") });
    const save = actions.createEl("button", { text: t("fileSummarySave"), cls: "mod-cta" });
    const cancel = actions.createEl("button", { text: t("cancel") });
    const signal = this.lifetime.signal;
    let excerpt = false;
    let busy = false;
    const update = () => {
      generate.disabled = busy;
      save.disabled = busy || !draft.value.trim() || Buffer.byteLength(draft.value) > 8_192;
      draft.readOnly = busy;
    };
    const run = async (operation: () => Promise<void>) => {
      if (busy || signal.aborted) return;
      busy = true;
      status.setText("");
      update();
      try {
        await operation();
      } catch (error) {
        if (!signal.aborted) status.setText(t(error instanceof DraftToolError || error instanceof ProviderError
          ? error.code : "draftFailed"));
      } finally {
        busy = false;
        update();
      }
    };
    draft.addEventListener("input", update);
    generate.addEventListener("click", () => {
      void run(async () => {
        const result = await this.plugin.draftDocumentSummary(this.document, this.branch, signal);
        signal.throwIfAborted();
        if (!result.text.trim()) throw new DraftToolError("draftFailed");
        draft.value = result.text;
        excerpt = result.excerpt;
        if (excerpt) status.setText(t("fileSummaryExcerpt"));
      });
    });
    save.addEventListener("click", () => {
      void run(async () => {
        await this.save(draft.value.trim(), excerpt, !use.disabled && use.checked);
        if (!signal.aborted) this.close();
      });
    });
    cancel.addEventListener("click", () => this.close());
    update();
  }

  onClose() { this.lifetime.abort(); this.contentEl.empty(); }
}
