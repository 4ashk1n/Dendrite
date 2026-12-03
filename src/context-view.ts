import { Modal, setIcon, SuggestModal } from "obsidian";
import { resolveHistory } from "./branches.ts";
import { actionButton } from "./branch-dialogs.ts";
import { codexPayload, externalPayload } from "./additional-providers.ts";
import { responsesPayload } from "./chatgpt.ts";
import { createSummary } from "./context.ts";
import { contextLimits, defaultContext, modes } from "./context-types.ts";
import type { ContextSettings, NotePin } from "./context-types.ts";
import { validContext } from "./domain.ts";
import type { Branch } from "./domain.ts";
import { projectMemoryCommand } from "./memory.ts";
import { markdownLabel } from "./markdown.ts";
import { t, uiLanguage } from "./i18n.ts";
import type Dendrite from "./main.ts";
import type { ContextPreview } from "./main.ts";
import { approvedFolders } from "./memory.ts";
import { dropdown, lines } from "./memory-view.ts";
import { iconButton, labelAction } from "./ui.ts";

class PinPicker extends SuggestModal<NotePin> {
  constructor(private readonly plugin: Dendrite, private readonly branch: Branch,
    private readonly choose: (pin: NotePin) => void) {
    super(plugin.app);
    this.setPlaceholder(t("explicitPaths"));
  }
  getSuggestions(query: string): NotePin[] {
    const memory = this.plugin.memory;
    if (!memory) return [];
    const projectId = this.plugin.controller?.chat.conversation.projectId;
    const records = memory.records().filter(entry => entry.kind !== "concept"
      && (entry.kind !== "entry" || entry.projectId === projectId));
    const managed = records.map(entry => ({ path: entry.path, memoryId: entry.id }));
    const known = new Set(managed.map(pin => pin.path));
    const names = new Map(records.map(entry => [entry.id, entry.title]));
    const local = memory.noteChoices(this.branch.context ?? defaultContext, projectId)
      .filter(path => !known.has(path)).map(path => ({ path }));
    return [...managed, ...local].filter((pin: NotePin) =>
      (pin.path + " " + (names.get(pin.memoryId ?? "") ?? "")).toLowerCase().includes(query.trim().toLowerCase()));
  }
  renderSuggestion(pin: NotePin, el: HTMLElement) {
    const title = pin.memoryId && this.plugin.memory?.byId(pin.memoryId)?.title;
    el.createDiv({ text: title || pin.path });
    if (title) el.createEl("small", { text: pin.path });
  }
  onChooseSuggestion(pin: NotePin) { this.choose(pin); }
}

class SummaryDialog extends Modal {
  private readonly cancellation = new AbortController();
  constructor(private readonly plugin: Dendrite, private readonly branch: Branch, private readonly refresh: () => void) {
    super(plugin.app);
  }

  onOpen() {
    const controller = this.plugin.controller!;
    const history = resolveHistory(controller.chat, this.branch);
    this.setTitle(t("summaryEdit"));
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    form.createEl("p", { text: t("summaryHint") });
    const prefixLabel = form.createEl("label", { text: t("summaryPrefix") });
    const prefix = prefixLabel.createEl("input", { attr: { type: "number", min: 1, max: history.length, required: "true" } });
    prefix.value = String(this.branch.summary?.ids.length ?? history.length);
    const label = form.createEl("label", { text: t("summary") });
    const summary = label.createEl("textarea", { attr: { rows: 8 } });
    summary.value = this.branch.summary?.text ?? "";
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
      const settings = this.branch.context ?? defaultContext;
      const data = history.slice(0, count).map(item => ({ role: "user" as const, content: JSON.stringify(item) }));
      void this.plugin.draftSummary(data, this.cancellation.signal, settings.budget - settings.reserve, this.branch)
        .then(result => { if (!this.cancellation.signal.aborted) { summary.value = result; status.empty(); } })
        .catch(() => { if (!this.cancellation.signal.aborted) status.setText(t("draftFailed")); })
        .finally(() => { draft.disabled = submit.disabled = false; });
    });
    draft.disabled = !history.length;
    if (this.branch.summary) actionButton(tools, t("summaryDelete"), () => {
      controller.setSummary(this.branch);
      void controller.flush();
      this.close();
      this.refresh();
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (submit.disabled) return;
      const count = Number(prefix.value);
      if (!Number.isInteger(count) || count <= 0 || count > history.length || !summary.value.trim()
        || new TextEncoder().encode(summary.value).length > contextLimits.noteBytes) {
        status.setText(t("summaryEmpty"));
        return;
      }
      controller.setSummary(this.branch, createSummary(history.slice(0, count), summary.value));
      void controller.flush();
      this.close();
      this.refresh();
    });
  }

  onClose() { this.cancellation.abort(); this.contentEl.empty(); }
}

export class ContextInspector extends Modal {
  private previewId = 0;
  private readonly expandedGroups = new Set<string>();
  private panel!: HTMLElement;
  private pins!: HTMLElement;
  private message!: HTMLElement;
  private closed = false;

  constructor(private readonly plugin: Dendrite, private readonly branch: Branch) { super(plugin.app); }

  onOpen() {
    const controller = this.plugin.controller!;
    const settings = this.branch.context ?? defaultContext;
    this.setTitle(t("contextInspector") + " · " + markdownLabel(this.branch.title));
    this.modalEl.addClass("dendrite-inspector-modal");
    const cards = this.contentEl.createEl("fieldset", { cls: "dendrite-mode-field" });
    cards.createEl("legend", { text: t("contextMode") });
    const primary = cards.createDiv("dendrite-mode-grid");
    const extra = cards.createEl("details", { cls: "dendrite-extra-modes" });
    extra.open = settings.mode !== "linked" && settings.mode !== "full";
    const extraLabel = extra.createEl("summary");
    const showSelected = (mode: ContextSettings["mode"]) => extraLabel.setText(t("contextExtraModes")
      + (mode === "linked" || mode === "full" ? "" : " · " + t(mode)));
    showSelected(settings.mode);
    const secondary = extra.createDiv("dendrite-mode-grid");
    const marks = { full: "layers", smart: "sparkles", minimal: "minus", isolated: "focus", manual: "list-checks", linked: "link-2" } as const;
    const descriptions = { full: "fullHint", smart: "smartHint", minimal: "minimalHint", isolated: "isolatedHint", manual: "manualHint", linked: "linkedHint" } as const;
    for (const mode of ["linked", "full", ...modes.filter(mode => mode !== "linked" && mode !== "full")] as const) {
      const grid = mode === "linked" || mode === "full" ? primary : secondary;
      const card = grid.createEl("label", { cls: "dendrite-mode-card" });
      const radio = card.createEl("input", { attr: { type: "radio", name: "dendrite-context-mode", value: mode } });
      radio.checked = settings.mode === mode;
      radio.setAttribute("aria-label", t(mode));
      setIcon(card.createSpan({ cls: "dendrite-mode-icon", attr: { "aria-hidden": "true" } }), marks[mode]);
      card.createEl("strong", { text: t(mode) });
      card.createEl("small", { text: t(descriptions[mode]) });
      radio.addEventListener("change", () => {
        if (radio.checked) {
          showSelected(mode);
          this.setSettings({ ...(this.branch.context ?? defaultContext), mode });
        }
      });
    }
    const pins = this.contentEl.createDiv("dendrite-inspector-pins");
    iconButton(pins, "paperclip", t("pinNote"), () => this.pickNote(), { text: true });
    iconButton(pins, "refresh-cw", t("contextRefresh"), () => { void this.refresh(); });
    this.pins = pins.createDiv("dendrite-pins");
    this.panel = this.contentEl.createDiv("dendrite-context-panel");
    const advanced = this.contentEl.createEl("details", { cls: "dendrite-advanced" });
    const advancedHeading = advanced.createEl("summary", { cls: "dendrite-context-disclosure" });
    advancedHeading.createEl("strong", { text: t("advancedContext") });
    advancedHeading.createEl("small", { text: t("contextAdvancedHint") });
    const form = advanced.createEl("form", { cls: "dendrite-dialog" });
    const fields = form.createDiv("dendrite-context-fields");
    const records = this.plugin.memory?.records() ?? [];
    const project = dropdown(fields, t("currentProject"), [["", t("noProject")], ...records
      .filter(entry => entry.kind === "project").map(entry => [entry.id, entry.title] as const)]);
    project.value = controller.chat.conversation.projectId ?? "";
    project.parentElement?.createEl("small", { text: t("contextProjectHelp") });
    const number = (key: "contextBudget" | "contextReserve", value: number) => {
      const label = fields.createEl("label", { text: t(key) });
      const input = label.createEl("input", { attr: { type: "number", min: 0, max: contextLimits.budget, required: "true" } });
      input.value = String(value);
      label.createEl("small", { text: t(key === "contextBudget" ? "contextBudgetHelp" : "contextReserveHelp") });
      return input;
    };
    const budget = number("contextBudget", settings.budget);
    const reserve = number("contextReserve", settings.reserve);
    const folderLabel = form.createEl("label", { text: t("approvedFolders") });
    const folders = folderLabel.createEl("textarea", { attr: { rows: 2 } });
    folders.value = settings.folders.join("\n");
    form.createEl("small", { text: t("contextScopeHint") });
    const actions = form.createDiv("dendrite-controls");
    actions.createEl("button", { text: t("applyContext"), attr: { type: "submit" }, cls: "mod-cta" });
    iconButton(actions, "file-text", t("summaryEdit"), () => this.plugin.showModal(
      new SummaryDialog(this.plugin, this.branch, () => { void this.refresh(); })), { text: true });
    this.message = form.createEl("small", { attr: { role: "status" } });
    form.addEventListener("submit", event => {
      event.preventDefault();
      try {
        const next = { ...(this.branch.context ?? defaultContext),
          budget: Number(budget.value), reserve: Number(reserve.value), folders: approvedFolders(lines(folders.value)) };
        if (!validContext(next)) throw new Error("Invalid settings");
        controller.setProject(project.value || undefined);
        this.setSettings(next);
      } catch {
        this.message.setText(t("contextInvalid"));
      }
    });
    this.renderPins();
    void this.refresh();
  }

  onClose() { this.closed = true; this.previewId++; this.contentEl.empty(); }

  pickNote() {
    if (!this.closed) this.plugin.showModal(new PinPicker(this.plugin, this.branch, pin => this.addPin(pin)));
  }

  private addPin(pin: NotePin) {
    const settings = this.branch.context ?? defaultContext;
    if (settings.pins.some(other => other.path === pin.path || (pin.memoryId && other.memoryId === pin.memoryId))) return;
    this.setSettings({ ...settings, pins: [...settings.pins, pin] });
  }

  private setSettings(settings: ContextSettings) {
    if (!validContext(settings)) {
      this.message.setText(t("contextInvalid"));
      return;
    }
    this.plugin.controller?.setContext(this.branch, settings);
    void this.plugin.controller?.flush();
    this.message.empty();
    this.renderPins();
    void this.refresh();
  }

  private renderPins() {
    this.pins.empty();
    for (const [index, pin] of (this.branch.context ?? defaultContext).pins.entries()) {
      const current = pin.memoryId ? this.plugin.memory?.byId(pin.memoryId)?.path ?? pin.path : pin.path;
      const button = actionButton(this.pins, current + " ×", () => {
        const settings = this.branch.context ?? defaultContext;
        this.setSettings({ ...settings, pins: settings.pins.filter((_, pinIndex) => pinIndex !== index) });
      });
      labelAction(button, t("removePin") + " · " + current);
    }
  }

  private async refresh() {
    if (this.closed) return;
    const id = ++this.previewId;
    if (projectMemoryCommand(this.branch.draft)) {
      this.panel.empty();
      this.panel.createEl("p", { text: t("projectMemoryLocal") });
      iconButton(this.panel, "save", t("confirm"), () => {
        void this.plugin.send(undefined, this.branch, undefined, () => this.close());
      }, { text: true, cls: "dendrite-primary" });
      return;
    }
    for (const item of this.panel.querySelectorAll<HTMLDetailsElement>(".dendrite-source-group")) {
      const key = item.dataset.group!;
      if (item.open) this.expandedGroups.add(key);
      else this.expandedGroups.delete(key);
    }
    this.panel.setText(t("planning"));
    try {
      const preview = await this.plugin.preview(this.branch);
      if (this.closed || id !== this.previewId) return;
      this.renderParts(preview);
    } catch {
      if (!this.closed && id === this.previewId) this.panel.setText(t("contextFailed"));
    }
  }

  private renderParts(preview: ContextPreview) {
    this.panel.empty();
    const { plan, request, provider } = preview;
    const budget = this.panel.createDiv("dendrite-budget");
    const top = budget.createDiv("dendrite-budget-header");
    top.createEl("strong", { text: t("contextEstimate") });
    const available = plan.allowance;
    top.createSpan({ text: plan.tokens.toLocaleString(uiLanguage()) + " / " + available.toLocaleString(uiLanguage()) + " " + t("contextTokenUnit") });
    const meter = budget.createEl("progress", { attr: { max: available, value: Math.min(plan.tokens, available),
      "aria-label": t("contextEstimate") } });
    meter.classList.toggle("is-overflow", plan.overflow);
    budget.createEl("small", { text: t("contextTokenHint") });
    if (plan.overflow) budget.createEl("p", { text: t("contextOverflow"), cls: "dendrite-context-error" });

    const overview = this.panel.createDiv("dendrite-context-overview");
    overview.createEl("h3", { text: t("contextOverview") });
    overview.createEl("p", { text: t("contextOverviewHint") });
    const sourceKind = (kind: string) => ["history", "merge", "summary", "quote"].includes(kind) ? "conversation"
      : kind === "instructions" || kind === "prompt" ? "message" : "sources";
    const names = new Map(this.plugin.controller?.chat.branches.map(branch => [branch.id, markdownLabel(branch.title)]));
    const reasons = { budget: "contextReasonBudget", mode: "contextReasonMode", disabled: "contextReasonDisabled",
      unavailable: "contextReasonUnavailable" } as const;
    for (const [key, icon, title, hint] of [
      ["conversation", "messages-square", "contextGroupChat", "contextGroupChatHint"],
      ["sources", "files", "contextGroupSources", "contextGroupSourcesHint"],
      ["message", "send", "contextGroupMessage", "contextGroupMessageHint"],
    ] as const) {
      const items = plan.parts.filter(item => sourceKind(item.kind) === key);
      const section = overview.createEl("details", { cls: "dendrite-source-group" });
      section.dataset.group = key;
      section.open = this.expandedGroups.has(key);
      const heading = section.createEl("summary");
      setIcon(heading.createSpan({ cls: "dendrite-source-icon", attr: { "aria-hidden": "true" } }), icon);
      const copy = heading.createDiv("dendrite-source-copy");
      copy.createEl("strong", { text: t(title) });
      copy.createEl("small", { text: t(hint) });
      heading.createSpan({ cls: "dendrite-source-count", text: t("contextIncluded") + " · " + items.filter(item => item.reason === "included").length });
      if (!items.length) section.classList.add("is-empty");
      const rows = section.createDiv("dendrite-source-rows");
      if (!items.length && key === "sources") rows.createEl("p", { text: t("contextNoSources") });
      for (const item of items) {
        const row = rows.createDiv("dendrite-context-part");
        const details = row.createEl("details");
        const label = item.label ? " · " + (names.get(item.label) ?? item.label) : "";
        const header = details.createEl("summary");
        header.createSpan({ text: t(item.kind) + label });
        const reason = Object.hasOwn(reasons, item.reason) ? reasons[item.reason as keyof typeof reasons] : item.reason;
        header.createEl("small", { text: t(item.reason === "included" && item.excerpted ? "contextDocumentExcerpt" : reason) + (item.tokens ? " · " + item.tokens.toLocaleString(uiLanguage()) + " " + t("contextTokenUnit") : "") });
        if (!item.required && ["included", "disabled", "budget"].includes(item.reason)) {
          const checkbox = row.createEl("input", { attr: { type: "checkbox", role: "switch" } });
          labelAction(checkbox, t("contextPartToggle") + " · " + t(item.kind) + label);
          checkbox.checked = !plan.settings.excluded.includes(item.id);
          checkbox.addEventListener("change", () => {
            const settings = this.branch.context ?? defaultContext;
            const remaining = settings.excluded.filter(id => id !== item.id);
            this.setSettings({ ...settings, excluded: checkbox.checked ? remaining : [...remaining, item.id] });
          });
        }
        const text = item.instruction ?? item.messages.map(message => message.content).join("\n\n");
        if (text) details.createEl("pre", { text });
      }
    }
    const payload = this.panel.createEl("details", { cls: "dendrite-payload-section" });
    const technical = payload.createEl("summary", { cls: "dendrite-context-disclosure" });
    technical.createEl("strong", { text: t("clientPayload") + " · " + request.model });
    technical.createEl("small", { text: t("contextTechnicalHint") });
    const wire = provider === "chatgpt" ? responsesPayload(request) : provider === "codex" ? codexPayload(request)
      : provider === "external" ? externalPayload(request) : request;
    payload.createEl("pre", { text: typeof wire === "string" ? wire : JSON.stringify(wire, null, 2), cls: "dendrite-context-payload" });
    const footer = this.panel.createDiv("dendrite-inspector-actions");
    const send = iconButton(footer, "arrow-up", t("sendInspected"), () => {
      send.disabled = true;
      void this.plugin.send(undefined, this.branch, preview, () => this.close()).then(started => {
        if (!started && !this.closed) send.disabled = false;
      });
    }, { text: true, cls: "dendrite-primary" });
    send.disabled = !plan.prompt || plan.overflow || !this.plugin.canSendBranch(this.branch);
  }
}
