import { Modal, Notice, SuggestModal } from "obsidian";
import type { App } from "obsidian";
import type { Branch, Message } from "./domain.ts";
import type { ChatController } from "./controller.ts";
import { t } from "./i18n.ts";
import { labelAction } from "./ui.ts";

export function actionButton(container: HTMLElement, text: string, action: () => void) {
  const button = container.createEl("button", { text, attr: { type: "button" } });
  labelAction(button, text);
  button.addEventListener("click", action);
  return button;
}

export class BranchSearch extends SuggestModal<Branch> {
  constructor(app: App, private readonly controller: ChatController, private readonly choose: (branch: Branch) => void) {
    super(app);
    this.setPlaceholder(t("searchBranches"));
  }

  getSuggestions(query: string) {
    const term = query.trim().toLocaleLowerCase();
    return this.controller.chat.branches.filter(branch =>
      branch.title.toLocaleLowerCase().includes(term) || branch.anchor?.quote.toLocaleLowerCase().includes(term));
  }

  renderSuggestion(branch: Branch, el: HTMLElement) {
    el.createDiv({ text: branch.title + (branch.archived ? " · " + t("archived") : "") });
    if (branch.anchor?.quote) el.createEl("small", { text: branch.anchor.quote.slice(0, 120) });
  }

  onChooseSuggestion(branch: Branch) { this.choose(branch); }
}

export class TextDialog extends Modal {
  constructor(app: App, private readonly label: string, private readonly initial: string,
    private readonly apply: (value: string) => void) { super(app); }

  onOpen() {
    this.setTitle(this.label);
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const input = form.createEl("input", { attr: { "aria-label": this.label, maxlength: "100" } });
    input.value = this.initial;
    form.createEl("button", { text: t("confirm"), attr: { type: "submit" }, cls: "mod-cta" });
    form.addEventListener("submit", event => {
      event.preventDefault();
      this.apply(input.value);
      this.close();
    });
    input.select();
  }

  onClose() { this.contentEl.empty(); }
}

export class ConfirmArchive extends Modal {
  constructor(app: App, private readonly apply: () => void) { super(app); }

  onOpen() {
    this.setTitle(t("archiveBranch"));
    this.contentEl.createEl("p", { text: t("archivePrompt") });
    actionButton(this.contentEl, t("archiveBranch"), () => {
      this.apply();
      this.close();
    });
  }

  onClose() { this.contentEl.empty(); }
}

export class MergeDialog extends Modal {
  constructor(app: App, private readonly controller: ChatController,
    private readonly source: Branch, private readonly message: Message, private readonly excerpt: string) { super(app); }

  onOpen() {
    this.setTitle(t("mergeInto"));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const label = form.createEl("label", { text: t("mergeDestination") });
    const select = label.createEl("select");
    const targets = this.controller.chat.branches.filter(branch => !branch.archived && branch !== this.source
      && !branch.merges.some(merge => merge.anchor.messageId === this.message.id));
    for (const branch of targets) select.createEl("option", { value: branch.id, text: branch.title });
    const kind = form.createEl("label", { text: t("mergeMode") }).createEl("select");
    kind.createEl("option", { value: "snapshot", text: t("mergeSnapshot") });
    kind.createEl("option", { value: "path", text: t("mergeContextPath") });
    const details = form.createEl("label", { text: t("mergeSnapshot") });
    const text = details.createEl("textarea", { attr: { rows: "6", required: "true" } });
    text.value = this.excerpt;
    kind.addEventListener("change", () => {
      details.hidden = kind.value === "path";
      text.disabled = details.hidden;
    });
    const submit = form.createEl("button", { text: t("confirmMerge"), attr: { type: "submit" }, cls: "mod-cta" });
    submit.disabled = !targets.length;
    if (!targets.length) form.createEl("small", { text: t("mergeUnavailable") });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const target = this.controller.branch(select.value);
      if (!target || !text.value.trim()) return;
      try {
        this.controller.merge(target, this.source, this.message.id, text.value, kind.value === "path" ? "path" : undefined);
        new Notice(t("mergeSaved") + " · " + target.title);
        this.close();
      } catch {
        new Notice(t("mergeUnavailable"));
      }
    });
  }

  onClose() { this.contentEl.empty(); }
}
