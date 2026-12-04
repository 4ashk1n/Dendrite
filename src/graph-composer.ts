import { Component, MarkdownRenderer, setIcon } from "obsidian";
import { ChatDocuments } from "./chat-documents.ts";
import { defaultContext } from "./context-types.ts";
import type { ContextSettings, Summary } from "./context-types.ts";
import { ContextInspector } from "./context-view.ts";
import type { ChatController } from "./controller.ts";
import type { Branch, Point } from "./domain.ts";
import type { ConversationChatNode } from "./graph.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { StreamReveal } from "./stream-reveal.ts";
import { safeMarkdown } from "./markdown.ts";
import { iconButton, labelAction, menuButton } from "./ui.ts";

export class GraphComposer {
  readonly element: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly preview: HTMLElement;
  private readonly mark: HTMLElement;
  private readonly status: HTMLElement;
  private readonly provider: HTMLButtonElement;
  private readonly lifetime = new AbortController();
  private readonly attachments?: ChatDocuments;
  private shown = "";
  private isMarkdown = false;
  private renderer?: Component;
  private reveal?: StreamReveal;
  private override?: ContextSettings;
  private summary?: Summary;
  private readonly forkSettings = {
    get: () => this.draftPreview,
    save: (settings: ContextSettings) => { this.override = settings; this.contextChanged(); },
  };

  constructor(stage: HTMLElement, private readonly plugin: Dendrite, private readonly controller: ChatController,
    readonly node: ConversationChatNode, readonly forks: boolean, send: (text: string) => void, close: () => void, private readonly contextChanged: () => void) {
    this.element = stage.createEl("section", { cls: "dendrite-node-composer", attr: { "aria-label": t("graphReply") } });
    const header = this.element.createDiv("dendrite-node-composer-header");
    header.createEl("strong", { text: node.branch.title });
    iconButton(header, "x", t("graphCloseComposer"), close);
    const context = forks ? undefined : this.element.createDiv();
    this.preview = this.element.createDiv("dendrite-node-composer-preview");
    this.preview.hidden = true;
    this.status = this.element.createEl("small", { attr: { role: "status" }, cls: "dendrite-node-composer-status" });
    const form = this.element.createEl("form");
    this.input = form.createEl("textarea", { attr: { rows: "2", placeholder: t("draft"), "aria-label": t("draft") } });
    const actions = form.createDiv("dendrite-node-composer-actions");
    const inspect = () => plugin.showModal(new ContextInspector(plugin, node.branch, this.forks ? this.forkSettings : undefined));
    if (context) {
      this.attachments = new ChatDocuments(form, actions, context, inspect, plugin, controller, node.branch,
        this.lifetime.signal, () => this.update());
    }
    iconButton(actions, "sliders-horizontal", t("requestSettings"), inspect);
    this.provider = menuButton(actions, "chevron-down", plugin.providerName(), () => [
      { icon: "terminal", label: "Codex", description: t("codexHint"), checked: plugin.provider.id === "codex",
        disabled: plugin.providerBusy || !!plugin.connection, run: () => { void plugin.connectCodex(); } },
      { icon: "flask-conical", label: "Mock", description: t("mockHint"), checked: plugin.provider.id === "mock",
        disabled: plugin.providerBusy || !!plugin.connection, run: () => plugin.useMock() },
      { icon: "plug", label: t("externalApi"), description: t("externalApiHint"), checked: plugin.provider.id === "external",
        disabled: plugin.providerBusy || !!plugin.connection, run: () => plugin.configureExternal() },
    ], { text: true, signal: this.lifetime.signal });
    this.send = actions.createEl("button", { cls: "dendrite-action dendrite-send", attr: { type: "submit" } });
    this.mark = this.send.createSpan({ cls: "dendrite-icon", attr: { "aria-hidden": "true" } });
    const { signal } = this.lifetime;
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (this.send.disabled) return;
      if (!forks && controller.isBusy(node.branch)) controller.cancel(node.branch);
      else send(this.input.value);
    }, { signal });
    this.input.addEventListener("input", () => {
      if (!forks) controller.setDraft(this.input.value, node.branch);
      this.update();
      this.contextChanged();
    }, { signal });
    this.input.addEventListener("keydown", event => {
      if (!event.isComposing && event.key === "Enter" && !event.shiftKey && !this.send.disabled && !this.isBusy()) {
        event.preventDefault();
        form.requestSubmit();
      }
    }, { signal });
    this.element.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation();
        close();
      }
    }, { signal });
    this.update();
  }

  get branch(): Branch { return this.node.branch; }
  get draftPreview() {
    const settings = this.forks ? this.override ?? { ...(this.branch.context ?? defaultContext), pins: [], excluded: [] } : this.branch.context;
    return { prompt: this.input.value, ...(this.forks ? { fork: this.node.message?.id, summary: this.summary } : {}), settings };
  }
  saveSummary(summary: Summary | undefined, useSmart: boolean) {
    this.summary = summary;
    if (useSmart) this.override = { ...(this.draftPreview.settings ?? defaultContext), mode: "smart" };
    this.contextChanged();
  }
  exclude(id: string, value: boolean) {
    const settings = this.draftPreview.settings ?? defaultContext;
    const next = { ...settings, excluded: [...settings.excluded.filter(item => item !== id), ...(value ? [id] : [])] };
    if (this.forks) this.override = next;
    else this.controller.setContext(this.branch, next);
    this.contextChanged();
  }
  private isBusy() { return !this.forks && this.controller.isBusy(this.branch); }

  update() {
    const busy = this.isBusy();
    if (!this.forks && this.input.value !== this.branch.draft) this.input.value = this.branch.draft;
    const source = this.forks ? this.node.message : this.branch.turns.at(-1)?.assistant;
    this.renderPreview((source?.content ?? "").slice(0, 10_000), !!source && (source.role === "user" || source.status !== "streaming"));
    const status = this.forks ? t("graphReplyFork")
      : source?.role === "assistant" && source.status !== "complete" ? t(source.error ?? source.status) : "";
    if (this.status.textContent !== status) this.status.setText(status);
    this.status.hidden = !status;
    this.attachments?.update();
    this.send.disabled = !busy && (!this.input.value.trim() || this.attachments?.busy || (this.forks
      ? !this.plugin.canSend || !this.controller.hasCapacity || this.branch.archived
      : !this.plugin.canSendBranch(this.branch)));
    const state = busy ? "stop" : "send";
    if (this.send.dataset.state !== state) {
      this.send.dataset.state = state;
      labelAction(this.send, t(busy ? "cancel" : "send"));
      setIcon(this.mark, busy ? "square" : "arrow-up");
    }
    const provider = this.plugin.providerName(), label = this.provider.querySelector(".dendrite-action-text");
    if (label && label.textContent !== provider) label.setText(provider);
  }

  private renderPreview(text: string, markdown: boolean) {
    if (text === this.shown && markdown === this.isMarkdown) return;
    this.shown = text;
    this.isMarkdown = markdown;
    const top = this.preview.scrollTop;
    const follow = this.preview.scrollHeight > 0 && top + this.preview.clientHeight >= this.preview.scrollHeight - 20;
    const position = () => { this.preview.scrollTop = follow ? this.preview.scrollHeight : top; };
    this.renderer?.unload();
    this.renderer = undefined;
    this.preview.hidden = !text;
    this.preview.classList.toggle("is-plain", !markdown);
    if (!markdown && text) {
      this.reveal ??= new StreamReveal(this.preview);
      this.reveal.write(text, position);
      return;
    }
    this.reveal?.dispose();
    this.reveal = undefined;
    this.preview.empty();
    if (!text) {
      this.preview.setText(text);
      position();
      return;
    }
    const component = new Component();
    component.load();
    this.renderer = component;
    const target = this.preview.createDiv("markdown-rendered");
    void MarkdownRenderer.render(this.plugin.app, safeMarkdown(text), target, "", component)
      .catch(() => { target.setText(text); })
      .finally(() => { if (this.renderer === component) position(); });
  }

  focus() { this.input.focus({ preventScroll: true }); }

  place(anchor: Point, card: Point, width: number, height: number) {
    const panelWidth = this.element.offsetWidth, panelHeight = this.element.offsetHeight;
    let left = anchor.x + card.x + 10, top = anchor.y;
    if (left + panelWidth > width - 8) {
      left = anchor.x - panelWidth - 10;
      if (left < 8) {
        left = anchor.x + (card.x - panelWidth) / 2;
        top = anchor.y + card.y + 10;
        if (top + panelHeight > height - 8) top = anchor.y - panelHeight - 10;
      }
    }
    const clamp = (value: number, limit: number) => Math.max(8, Math.min(limit, value));
    this.element.style.left = clamp(left, width - panelWidth - 8) + "px";
    this.element.style.top = clamp(top, height - panelHeight - 8) + "px";
  }

  dispose() {
    this.lifetime.abort();
    this.reveal?.dispose();
    this.renderer?.unload();
    this.renderer = undefined;
    this.element.remove();
  }
}
