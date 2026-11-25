import { Modal, Notice } from "obsidian";
import { actionButton } from "./branch-dialogs.ts";
import { defaultContext } from "./context-types.ts";
import type { Branch, Turn } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { findConcepts, normalizeTerm, parseConceptSuggestions } from "./memory.ts";
import { dropdown, lines } from "./memory-view.ts";

type Decision = "skip" | "known" | "unknown";
type Suggestion = { key: string; title: string; decision: Decision; existing?: string };

export class ConceptDialog extends Modal {
  private readonly cancellation = new AbortController();
  private readonly suggestions = new Map<string, Suggestion>();
  private list!: HTMLElement;
  private apply!: HTMLButtonElement;
  private status!: HTMLElement;
  private drafting = false;
  private applying = false;

  constructor(private readonly plugin: Dendrite, private readonly branch: Branch, private readonly answer: Turn["assistant"]) {
    super(plugin.app);
  }

  onOpen() {
    this.setTitle(t("checkConcepts"));
    const el = this.contentEl;
    el.createEl("p", { text: t("conceptsHint") });
    const form = el.createEl("form", { cls: "dendrite-dialog" });
    const label = form.createEl("label", { text: t("conceptsInput") });
    const field = label.createEl("textarea", { attr: { rows: 3 } });
    const actions = form.createDiv("dendrite-controls");
    actions.createEl("button", { text: t("addConcepts"), attr: { type: "submit" } });
    const suggest = actionButton(actions, t("askConcepts"), () => {
      if (this.drafting || this.applying) return;
      this.drafting = true;
      suggest.disabled = true;
      this.status.setText(t("planning"));
      this.render();
      const { budget, reserve } = this.branch.context ?? defaultContext;
      void this.plugin.askForDraft("concepts", [{ role: "user", content: this.answer.content }],
        this.cancellation.signal, budget - reserve, this.branch)
        .then(raw => {
          if (this.cancellation.signal.aborted) return;
          this.add(parseConceptSuggestions(raw));
          this.status.empty();
        })
        .catch(() => { if (!this.cancellation.signal.aborted) this.status.setText(t("draftFailed")); })
        .finally(() => {
          this.drafting = false;
          suggest.disabled = false;
          if (!this.cancellation.signal.aborted) this.render();
        });
    });
    suggest.disabled = !this.plugin.canSend || this.plugin.providerBusy;
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (this.applying) return;
      this.add(lines(field.value));
      field.value = "";
    });
    this.list = el.createDiv("dendrite-concepts-list");
    this.apply = actionButton(el, t("confirmConcepts"), () => { void this.confirm(); });
    this.apply.addClass("mod-cta");
    this.status = el.createEl("p", { attr: { role: "status" } });
    this.render();
  }

  onClose() { this.cancellation.abort(); this.contentEl.empty(); }

  private add(names: string[]) {
    const records = this.plugin.memory?.records() ?? [];
    for (const raw of names) {
      if (this.suggestions.size >= 20) break;
      const title = raw.trim().slice(0, 120);
      const normalized = normalizeTerm(title);
      if (!normalized) continue;
      const candidates = findConcepts(records, title);
      const key = candidates.length === 1 ? candidates[0].id : normalized;
      if (!this.suggestions.has(key)) this.suggestions.set(key, { key, title, decision: "skip", existing: candidates.length === 1 ? key : undefined });
    }
    this.render();
  }

  private render() {
    this.list.empty();
    const records = this.plugin.memory?.records() ?? [];
    for (const row of this.suggestions.values()) {
      const card = this.list.createDiv("dendrite-concept-choice");
      const matches = findConcepts(records, row.title);
      const identified = matches.find(entry => entry.id === row.existing);
      card.createEl("strong", { text: row.title });
      if (identified) card.createSpan({ text: t(identified.status) });
      if (matches.length > 1) {
        const choice = dropdown(card, t("conceptAmbiguous"), [["", t("conceptAmbiguous")],
          ...matches.map(entry => [entry.id, entry.title] as const)]);
        choice.value = row.existing ?? "";
        choice.addEventListener("change", () => { row.existing = choice.value || undefined; this.checkActions(); });
      }
      const decision = dropdown(card, row.title, [["skip", t("skip")], ["known", t("known")], ["unknown", t("unknown")]]);
      decision.value = row.decision;
      decision.addEventListener("change", () => {
        row.decision = decision.value === "known" ? "known" : decision.value === "unknown" ? "unknown" : "skip";
        this.checkActions();
      });
    }
    this.checkActions();
  }

  private checkActions() {
    const changed = [...this.suggestions.values()].filter(row => row.decision !== "skip");
    const records = this.plugin.memory?.records() ?? [];
    this.apply.disabled = this.drafting || this.applying || !changed.length
      || changed.some(row => !row.existing && findConcepts(records, row.title).length > 1);
  }

  private async confirm() {
    const { memory, controller } = this.plugin;
    if (!memory || !controller || this.apply.disabled) return;
    this.applying = true;
    this.checkActions();
    const decisions = [...this.suggestions.values()].filter(row => row.decision !== "skip");
    let last: Branch | undefined;
    try {
      for (const choice of decisions) {
        const target = choice.decision === "known" ? "known" : "learning";
        const entry = await memory.selectConcept(choice.title, choice.existing, target,
          { branchId: this.branch.id, messageId: this.answer.id });
        if (this.cancellation.signal.aborted) return;
        if (target === "learning") {
          last = controller.chat.branches.find(branch => branch.learning?.conceptId === entry.id && !branch.archived)
            ?? controller.fork(this.branch, this.answer.id, { learning: {
              conceptId: entry.id, title: entry.title, draft: t("learnPrompt") + " · " + entry.title,
            } });
        }
      }
      this.close();
      if (last) await this.plugin.openChat(last);
      new Notice(t("conceptsApplied"));
    } catch {
      this.status.setText(t("conceptsPartial"));
    } finally {
      this.applying = false;
      if (!this.cancellation.signal.aborted) this.checkActions();
    }
  }
}
