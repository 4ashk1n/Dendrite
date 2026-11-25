import { Modal } from "obsidian";
import { actionButton } from "./branch-dialogs.ts";
import type { Branch } from "./domain.ts";
import { DraftToolError, RewriteDraft, rewriteLimits } from "./draft-tools.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { ProviderError } from "./provider.ts";

export class RewriteDialog extends Modal {
  private readonly review: RewriteDraft;
  private unsubscribe?: () => void;
  private busy = false;
  private closed = false;

  constructor(private readonly plugin: Dendrite, private readonly branch: Branch, private readonly origin: HTMLElement) {
    super(plugin.app);
    this.review = new RewriteDraft(branch.draft);
  }

  onOpen() {
    this.setTitle(t("rewrite"));
    this.contentEl.createEl("p", { text: t("rewriteHint") });
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const originalLabel = form.createEl("label", { text: t("rewriteOriginal") });
    const original = originalLabel.createEl("textarea", { attr: { rows: 4, readonly: true } });
    original.value = this.review.original;
    const suggestionLabel = form.createEl("label", { text: t("rewriteSuggestion") });
    const proposal = suggestionLabel.createEl("textarea", { attr: { rows: 6 } });
    proposal.disabled = true;
    const status = form.createDiv();
    status.setAttribute("role", "status");
    const tools = form.createDiv("dendrite-controls");
    const tooLong = Buffer.byteLength(this.review.original) > rewriteLimits.inputBytes;
    const generate = actionButton(tools, t("rewriteGenerate"), () => {
      this.busy = true;
      proposal.value = "";
      status.setText(t("streaming"));
      update();
      void this.review.generate((text, signal) => this.plugin.rewritePrompt(this.branch, text, signal))
        .then(() => {
          if (this.closed) return;
          proposal.value = this.review.suggestion ?? "";
          status.empty();
        })
        .catch(error => {
          if (!this.closed) status.setText(t(error instanceof DraftToolError || error instanceof ProviderError ? error.code : "draftFailed"));
        })
        .finally(() => {
          this.busy = false;
          if (this.closed) return;
          generate.setText(t("retry"));
          update();
          if (!proposal.disabled) proposal.focus();
        });
    });
    const apply = tools.createEl("button", { text: t("rewriteApply"), attr: { type: "submit" }, cls: "mod-cta" });
    actionButton(tools, t("cancel"), () => this.close());
    const update = () => {
      generate.disabled = tooLong || this.busy || !this.plugin.canSend || this.plugin.providerBusy;
      proposal.disabled = this.review.suggestion === undefined || this.busy;
      apply.disabled = proposal.disabled || !proposal.value.trim() || Buffer.byteLength(proposal.value) > rewriteLimits.outputBytes;
    };
    form.addEventListener("submit", event => {
      event.preventDefault();
      const text = this.review.approve(this.branch.draft, proposal.value);
      if (text === undefined || this.branch.archived) {
        status.setText(t("rewriteChanged"));
        return;
      }
      this.plugin.controller?.setDraft(text, this.branch);
      void this.plugin.controller?.flush();
      this.close();
    });
    proposal.addEventListener("input", update);
    this.unsubscribe = this.plugin.subscribe(update);
    if (tooLong) status.setText(t("rewriteTooLong"));
    update();
    generate.focus();
  }

  onClose() {
    this.closed = true;
    this.unsubscribe?.();
    this.review.cancel();
    this.contentEl.empty();
    if (this.origin.isConnected) this.origin.focus({ preventScroll: true });
  }
}
