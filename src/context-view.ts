import { Modal, setIcon, SuggestModal } from "obsidian";
import { resolveHistory } from "./branches.ts";
import { actionButton } from "./branch-dialogs.ts";
import { createSummary } from "./context.ts";
import { contextLimits, defaultContext } from "./context-types.ts";
import type { ContextSettings, NotePin, Summary } from "./context-types.ts";
import { validContext } from "./domain.ts";
import type { Branch } from "./domain.ts";
import { t, uiLanguage } from "./i18n.ts";
import type Dendrite from "./main.ts";
import type { DraftPreview } from "./main.ts";
import { budgetSlider, renderModelSettings } from "./request-settings.ts";
import { iconButton, labelAction } from "./ui.ts";

class PinPicker extends SuggestModal<NotePin> {
  constructor(private readonly plugin: Dendrite, private readonly choose: (pin: NotePin) => void) {
    super(plugin.app);
    this.setPlaceholder(t("explicitPaths"));
  }
  getSuggestions(query: string): NotePin[] {
    const memory = this.plugin.memory;
    if (!memory) return [];
    const records = memory.records().filter(entry => entry.kind !== "concept");
    const managed = records.map(entry => ({ path: entry.path, memoryId: entry.id }));
    const names = new Map(records.map(entry => [entry.id, entry.title]));
    const term = query.trim().toLowerCase();
    return managed.filter(item => ((names.get(item.memoryId) ?? "") + " " + item.path).toLowerCase().includes(term)).slice(0, 30);
  }
  renderSuggestion(pin: NotePin, el: HTMLElement) {
    const title = pin.memoryId && this.plugin.memory?.byId(pin.memoryId)?.title;
    el.createDiv({ text: title || pin.path });
    if (title) el.createEl("small", { text: pin.path });
  }
  onChooseSuggestion(pin: NotePin) { this.choose(pin); }
}

type SummaryOptions = {
  boundary?: string; draft?: DraftPreview;
  onSave?: (value: Summary | undefined, useSmart: boolean) => void;
};

export class SummaryDialog extends Modal {
  private readonly cancellation = new AbortController();
  constructor(private readonly plugin: Dendrite, private readonly branch: Branch, private readonly refresh: () => void,
    private readonly options: SummaryOptions = {}) {
    super(plugin.app);
  }

  onOpen() {
    const controller = this.plugin.controller!;
    const history = resolveHistory(controller.chat, this.branch, this.options.draft?.fork);
    const existing = this.options.draft?.fork ? this.options.draft.summary : this.branch.summary;
    const boundaryIndex = this.options.boundary ? history.findIndex(item => item.id === this.options.boundary) : -1;
    const write = (value?: Summary, useSmart = false) => {
      if (this.options.onSave) this.options.onSave(value, useSmart);
      else {
        controller.setSummary(this.branch, value);
        if (useSmart) controller.setContext(this.branch, { ...(this.branch.context ?? defaultContext), mode: "smart" });
        void controller.flush();
      }
      this.close();
      this.refresh();
    };
    this.setTitle(t("summaryEdit"));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    form.createEl("p", { text: t("summaryHint") });
    const prefixLabel = form.createEl("label", { text: t("summaryPrefix") });
    const prefix = prefixLabel.createEl("input", { attr: { type: "number", min: 1, max: history.length, required: "true" } });
    prefix.value = String(existing?.ids.length ?? (boundaryIndex >= 0 ? boundaryIndex + 1 : history.length));
    const label = form.createEl("label", { text: t("summary") });
    const summary = label.createEl("textarea", { attr: { rows: 8 } });
    summary.value = existing?.text ?? "";
    let smart: HTMLInputElement | undefined;
    if (this.options.boundary) {
      const option = form.createEl("label", { text: t("summaryUseSmart") });
      smart = option.createEl("input", { attr: { type: "checkbox" } });
      smart.checked = true;
      form.createEl("small", { text: t("summarySeparateRequest") });
    }
    const status = form.createEl("small", { attr: { role: "status" } });
    const tools = form.createDiv("dendrite-controls");
    const submit = tools.createEl("button", { text: t("confirm"), attr: { type: "submit" }, cls: "mod-cta" });
    const draft = actionButton(tools, t("summaryDraft"), () => {
      const count = Number(prefix.value);
      if (!Number.isInteger(count) || count <= 0 || count > history.length) {
        status.setText(t("summaryEmpty"));
        return;
      }
      draft.disabled = submit.disabled = true;
      status.setText(t("planning"));
      const settings = this.options.draft?.settings ?? this.branch.context ?? defaultContext;
      const budget = this.options.boundary ? contextLimits.budget : settings.budget === 0 ? Infinity : settings.budget - settings.reserve;
      const data = history.slice(0, count).map(item => ({ role: "user" as const, content: JSON.stringify(item) }));
      void this.plugin.draftSummary(data, this.cancellation.signal, budget, this.branch)
        .then(result => { if (!this.cancellation.signal.aborted) { summary.value = result; status.empty(); } })
        .catch(() => { if (!this.cancellation.signal.aborted) status.setText(t("draftFailed")); })
        .finally(() => { draft.disabled = submit.disabled = false; });
    });
    draft.disabled = !history.length;
    if (existing) actionButton(tools, t("summaryDelete"), () => write());
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (submit.disabled) return;
      const count = Number(prefix.value);
      if (!Number.isInteger(count) || count <= 0 || count > history.length || !summary.value.trim()
        || new TextEncoder().encode(summary.value).length > contextLimits.noteBytes) {
        status.setText(t("summaryEmpty"));
        return;
      }
      write(createSummary(history.slice(0, count), summary.value), !!smart?.checked);
    });
  }

  onClose() { this.cancellation.abort(); this.contentEl.empty(); }
}

export class ContextInspector extends Modal {
  private version = 0;
  private pins!: HTMLElement;
  private status!: HTMLElement;
  private closed = false;
  private finishInspection?: () => void;
  private readonly lifetime = new AbortController();

  constructor(private readonly plugin: Dendrite, private readonly branch: Branch,
    private readonly draft?: { get: () => DraftPreview; save: (settings: ContextSettings) => void }) { super(plugin.app); }

  private settings() { return this.draft?.get().settings ?? this.branch.context ?? defaultContext; }

  onOpen() {
    const settings = this.settings();
    const active = settings.mode === "linked" ? "smart" : settings.mode;
    this.setTitle(t("requestSettings"));
    this.modalEl.addClass("dendrite-inspector-modal");
    renderModelSettings(this.contentEl, this.plugin, this.lifetime.signal);
    const section = this.contentEl.createDiv("dendrite-request-section");
    section.createEl("h3", { text: t("contextMode") });
    const grid = section.createDiv("dendrite-mode-grid");
    const extra = section.createEl("details", { cls: "dendrite-extra-modes" });
    extra.open = active !== "smart" && active !== "full";
    extra.createEl("summary", { text: t("contextExtraModes") });
    const secondary = extra.createDiv("dendrite-mode-grid");
    for (const [mode, icon, description] of [
      ["smart", "sparkles", "smartHint"], ["full", "layers", "fullHint"],
      ["minimal", "minus", "minimalHint"], ["isolated", "focus", "isolatedHint"], ["manual", "list-checks", "manualHint"],
    ] as const) {
      const card = (mode === "smart" || mode === "full" ? grid : secondary).createEl("label", { cls: "dendrite-mode-card" });
      const radio = card.createEl("input", { attr: { type: "radio", name: "dendrite-context-mode", value: mode } });
      radio.checked = active === mode;
      radio.setAttribute("aria-label", t(mode));
      setIcon(card.createSpan({ cls: "dendrite-mode-icon", attr: { "aria-hidden": "true" } }), icon);
      card.createEl("strong", { text: t(mode) });
      card.createEl("small", { text: t(description) });
      radio.addEventListener("change", () => {
        if (radio.checked) this.setSettings({ ...this.settings(), mode });
      });
    }
    const controls = section.createDiv("dendrite-controls dendrite-request-actions");
    iconButton(controls, "paperclip", t("pinNote"), () => this.pickNote(), { text: true });
    this.pins = controls.createDiv("dendrite-pins");
    const budget = budgetSlider(section, settings.budget);
    const advanced = section.createEl("details", { cls: "dendrite-advanced" });
    advanced.createEl("summary", { text: t("advancedContext") });
    const reserve = advanced.createEl("label", { text: t("contextReserve") })
      .createEl("input", { attr: { type: "number", min: 0, max: contextLimits.budget, required: "true" } });
    reserve.value = String(settings.reserve);
    if (!this.draft) iconButton(advanced, "file-text", t("summaryEdit"), () => this.plugin.showModal(
      new SummaryDialog(this.plugin, this.branch, () => { void this.refresh(); })), { text: true });
    const actions = section.createDiv("dendrite-request-footer");
    this.status = actions.createEl("small", { attr: { role: "status" } });
    const apply = () => {
      const amount = budget.valueAsNumber;
      if (amount > 0 && reserve.valueAsNumber >= amount) reserve.value = String(Math.floor(amount / 4));
      this.setSettings({ ...this.settings(), budget: amount, reserve: reserve.valueAsNumber });
    };
    // Dragging previews the number, then applies once when released. Typed values apply on commit.
    budget.addEventListener("change", apply);
    const range = budget.closest(".dendrite-token-field")?.querySelector('input[type="range"]');
    range?.addEventListener("change", apply);
    reserve.addEventListener("change", apply);
    iconButton(actions, "check", t("confirm"), () => {
      const next = { ...this.settings(), budget: budget.valueAsNumber, reserve: reserve.valueAsNumber };
      if (this.setSettings(next)) this.close();
    }, { text: true, cls: "dendrite-primary" });
    this.renderPins();
    this.finishInspection = this.plugin.inspectContext(this.branch, this.draft?.get);
    void this.refresh();
  }

  onClose() {
    this.closed = true;
    this.version++;
    this.lifetime.abort();
    this.finishInspection?.();
    this.contentEl.empty();
  }

  pickNote() {
    if (!this.closed) this.plugin.showModal(new PinPicker(this.plugin, pin => {
      const settings = this.settings();
      if (!settings.pins.some(other => other.path === pin.path || (pin.memoryId && other.memoryId === pin.memoryId))) {
        this.setSettings({ ...settings, pins: [...settings.pins, pin] });
      }
    }));
  }

  private setSettings(settings: ContextSettings) {
    if (!validContext(settings)) { this.status.setText(t("contextInvalid")); return false; }
    if (this.draft) this.draft.save(settings);
    else {
      this.plugin.controller?.setContext(this.branch, settings);
      void this.plugin.controller?.flush();
    }
    this.renderPins();
    void this.refresh();
    return true;
  }

  private renderPins() {
    this.pins.empty();
    for (const [index, pin] of this.settings().pins.entries()) {
      const record = pin.memoryId ? this.plugin.memory?.byId(pin.memoryId) : undefined;
      const label = record?.title ?? pin.path.split("/").at(-1) ?? pin.path;
      const button = actionButton(this.pins, label + " ×", () => {
        const settings = this.settings();
        this.setSettings({ ...settings, pins: settings.pins.filter((_, pinIndex) => pinIndex !== index) });
      });
      labelAction(button, t("removePin") + " · " + label);
    }
  }

  private async refresh() {
    const id = ++this.version;
    this.status.setText(t("planning"));
    try {
      const { plan } = await this.plugin.preview(this.branch, undefined, this.draft?.get());
      if (this.closed || id !== this.version) return;
      const usage = plan.tokens.toLocaleString(uiLanguage());
      const limit = Number.isFinite(plan.allowance) ? plan.allowance.toLocaleString(uiLanguage()) : "∞";
      this.status.setText(plan.overflow ? t("contextOverflow") : usage + " / " + limit + " " + t("contextTokenUnit"));
    } catch {
      if (!this.closed && id === this.version) this.status.setText(t("contextFailed"));
    }
  }
}
