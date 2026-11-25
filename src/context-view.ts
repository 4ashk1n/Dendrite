import { Modal, SuggestModal } from "obsidian";
import { resolveHistory } from "./branches.ts";
import { actionButton } from "./branch-dialogs.ts";
import { responsesPayload } from "./chatgpt.ts";
import { createSummary } from "./context.ts";
import { contextLimits, defaultContext, modes } from "./context-types.ts";
import type { ContextSettings, NotePin } from "./context-types.ts";
import { validContext } from "./domain.ts";
import type { Branch } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import type { ContextPreview } from "./main.ts";
import { approvedFolders } from "./memory.ts";
import { dropdown, lines } from "./memory-view.ts";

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
    const records = memory.records();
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
      void this.plugin.askForDraft("summary", data, this.cancellation.signal, settings.budget - settings.reserve, this.branch)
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
  private panel!: HTMLElement;
  private pins!: HTMLElement;
  private message!: HTMLElement;
  private closed = false;

  constructor(private readonly plugin: Dendrite, private readonly branch: Branch) { super(plugin.app); }

  onOpen() {
    const controller = this.plugin.controller!;
    const settings = this.branch.context ?? defaultContext;
    this.setTitle(t("contextInspector") + " · " + this.branch.title);
    this.modalEl.addClass("dendrite-inspector-modal");
    const form = this.contentEl.createEl("form", { cls: "dendrite-dialog" });
    const fields = form.createDiv("dendrite-context-fields");
    const mode = dropdown(fields, t("contextMode"), modes.map(value => [value, t(value)] as const));
    mode.value = settings.mode;
    const records = this.plugin.memory?.records() ?? [];
    const project = dropdown(fields, t("currentProject"), [["", t("noProject")], ...records
      .filter(entry => entry.kind === "project").map(entry => [entry.id, entry.title] as const)]);
    project.value = controller.chat.conversation.projectId ?? "";
    const number = (key: "contextBudget" | "contextReserve", value: number) => {
      const label = fields.createEl("label", { text: t(key) });
      const input = label.createEl("input", { attr: { type: "number", min: 0, max: contextLimits.budget, required: "true" } });
      input.value = String(value);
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
    actionButton(actions, t("contextRefresh"), () => { void this.refresh(); });
    actionButton(actions, t("pinNote"), () => this.plugin.showModal(new PinPicker(this.plugin, this.branch, pin => this.addPin(pin))));
    actionButton(actions, t("summaryEdit"), () => this.plugin.showModal(new SummaryDialog(this.plugin, this.branch, () => { void this.refresh(); })));
    this.message = form.createEl("small", { attr: { role: "status" } });
    this.pins = this.contentEl.createDiv("dendrite-controls dendrite-pins");
    this.panel = this.contentEl.createDiv("dendrite-context-panel");
    form.addEventListener("submit", event => {
      event.preventDefault();
      try {
        const next = { ...(this.branch.context ?? defaultContext), mode: mode.value,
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
      button.title = t("removePin") + " · " + current;
    }
  }

  private async refresh() {
    if (this.closed) return;
    const id = ++this.previewId;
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
    this.panel.createEl("p", { text: t("contextEstimate") + " · " + plan.tokens + " / " + (plan.settings.budget - plan.settings.reserve) });
    this.panel.createEl("small", { text: t("contextEstimateHint") });
    if (plan.overflow) this.panel.createEl("p", { text: t("contextOverflow"), cls: "dendrite-context-error" });
    const payload = this.panel.createEl("details");
    payload.createEl("summary", { text: t("clientPayload") + " · " + request.model });
    const wire = provider === "chatgpt" ? responsesPayload(request) : request;
    payload.createEl("pre", { text: JSON.stringify(wire, null, 2), cls: "dendrite-context-payload" });
    const send = actionButton(this.panel, t("sendInspected"), () => {
      send.disabled = true;
      void this.plugin.send(undefined, this.branch, preview, () => this.close()).then(started => {
        if (!started && !this.closed) send.disabled = false;
      });
    });
    send.disabled = !plan.prompt || plan.overflow || !this.plugin.canSendBranch(this.branch);
    const list = this.panel.createEl("details");
    list.open = true;
    list.createEl("summary", { text: t("parts") });
    const names = new Map(this.plugin.controller?.chat.branches.map(branch => [branch.id, branch.title]));
    for (const item of plan.parts) {
      const row = list.createEl("details", { cls: "dendrite-context-part" });
      const label = item.label ? " · " + (names.get(item.label) ?? item.label) : "";
      row.createEl("summary", { text: t(item.kind) + label + " · " + item.tokens + " · " + t(item.reason) });
      if (!item.required && ["included", "disabled", "budget"].includes(item.reason)) {
        const label = row.createEl("label", { text: t("included") });
        const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
        checkbox.checked = !plan.settings.excluded.includes(item.id);
        checkbox.addEventListener("change", () => {
          const settings = this.branch.context ?? defaultContext;
          const remaining = settings.excluded.filter(id => id !== item.id);
          this.setSettings({ ...settings, excluded: checkbox.checked ? remaining : [...remaining, item.id] });
        });
      }
      const text = item.instruction ?? item.messages.map(message => message.content).join("\n\n");
      if (text) row.createEl("pre", { text });
    }
  }
}
