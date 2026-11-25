import { Component, ItemView, MarkdownRenderer } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { usageSettings } from "./chatgpt.ts";
import type { Turn } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { safeMarkdown } from "./markdown.ts";

export const viewType = "dendrite-chat";

type Rows = {
  body: HTMLElement;
  status: HTMLElement;
  retry: HTMLButtonElement;
  content?: string;
  final?: boolean;
  renders: Component[];
};

export class ChatView extends ItemView {
  private unsubscribe?: () => void;
  private rows = new Map<string, Rows>();
  private transcript!: HTMLElement;
  private draft!: HTMLTextAreaElement;
  private send!: HTMLButtonElement;
  private cancel!: HTMLButtonElement;
  private providerBar!: HTMLElement;
  private storage!: HTMLElement;
  private providerKey = "";

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }

  getViewType() { return viewType; }
  getDisplayText() { return t("name"); }
  getIcon() { return "message-square"; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("dendrite");
    this.providerBar = root.createDiv("dendrite-controls");
    this.storage = root.createDiv();
    this.storage.setAttribute("role", "status");
    this.transcript = root.createDiv("dendrite-transcript");
    this.transcript.setAttribute("aria-label", t("name"));
    this.transcript.tabIndex = 0;
    const form = root.createEl("form", { cls: "dendrite-composer" });
    this.draft = form.createEl("textarea", { attr: { placeholder: t("draft"), "aria-label": t("draft"), rows: "3" } });
    this.draft.addEventListener("input", () => this.plugin.controller?.setDraft(this.draft.value));
    this.draft.addEventListener("keydown", event => {
      if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey) && !this.send.disabled) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    const buttons = form.createDiv("dendrite-controls");
    this.send = buttons.createEl("button", { text: t("send"), attr: { type: "submit" }, cls: "mod-cta" });
    this.cancel = this.button(buttons, "cancel", () => this.plugin.controller?.cancel());
    form.addEventListener("submit", event => {
      event.preventDefault();
      void this.plugin.send();
    });
    this.providerKey = "";
    this.unsubscribe = this.plugin.subscribe(() => this.update());
    this.update();
  }

  async onClose() {
    this.unsubscribe?.();
    for (const row of this.rows.values()) {
      for (const render of row.renders) this.removeChild(render);
    }
    this.rows.clear();
    const controller = this.plugin.controller;
    if (controller && !controller.busy) await controller.flush();
  }

  private button(parent: HTMLElement, key: Parameters<typeof t>[0], action: () => void) {
    const button = parent.createEl("button", { text: t(key), attr: { type: "button" } });
    button.addEventListener("click", action);
    return button;
  }

  private updateProvider(busy: boolean) {
    const { provider, models, model, auth, connection } = this.plugin;
    const key = JSON.stringify([provider.id, models, auth.account, auth.saved, !!connection, busy]);
    if (key === this.providerKey) return;
    this.providerKey = key;
    const bar = this.providerBar;
    bar.empty();
    if (provider.id === "chatgpt") {
      bar.createSpan({ text: auth.account ? t("plan") + " · " + auth.account : t("auth") });
      if (auth.account && models.length && provider.capabilities().modelSelection) {
        const select = bar.createEl("select", { attr: { "aria-label": t("model") } });
        for (const item of models) select.createEl("option", { value: item.id, text: item.label });
        select.value = model;
        select.disabled = busy || !!connection;
        select.addEventListener("change", () => { this.plugin.model = select.value; });
      }
      bar.createEl("a", { text: t("manage"), href: usageSettings,
        attr: { target: "_blank", rel: "noopener noreferrer" } });
      this.button(bar, "signOut", () => { void this.plugin.disconnect(); }).disabled = busy || !!connection;
      if (auth.account && models.length) bar.createEl("small", { text: t("planHint") });
    } else {
      bar.createSpan({ text: t("mock"), attr: { title: t("mockHint") } });
    }
    if (connection) {
      if (!auth.account) bar.createSpan({ text: t("browse") });
      this.button(bar, "cancelSignIn", () => connection.abort());
    } else if (!models.length) {
      this.button(bar, "signIn", () => { void this.plugin.connect(); }).disabled = busy;
      if (auth.saved && !auth.account) {
        this.button(bar, "differentAccount", () => { void this.plugin.connect(true); }).disabled = busy;
      }
    }
  }

  private update() {
    const controller = this.plugin.controller;
    const busy = !!controller?.busy;
    const unavailable = !this.plugin.canSend;
    this.updateProvider(busy);
    const problem = this.plugin.storageFailed ? "storageRead" : controller?.saveFailed ? "storageWrite" : "";
    if (this.storage.dataset.problem !== problem) {
      this.storage.dataset.problem = problem;
      this.storage.empty();
      if (problem) this.storage.createSpan({ text: t(problem) });
      if (controller && problem === "storageWrite") {
        this.button(this.storage, "saveAgain", () => { void controller.flush(); });
      }
    }
    this.draft.disabled = !controller;
    this.send.disabled = !controller?.chat.draft.trim() || busy || unavailable;
    this.cancel.disabled = !busy;
    if (!controller) return;
    if (this.draft.value !== controller.chat.draft) this.draft.value = controller.chat.draft;
    const box = this.transcript;
    const follow = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
    for (const turn of controller.chat.branch.turns) this.updateTurn(turn, busy || unavailable);
    if (follow) box.scrollTop = box.scrollHeight;
  }

  private updateTurn(turn: Turn, busy: boolean) {
    const { assistant, user } = turn;
    let row = this.rows.get(assistant.id);
    if (!row) {
      const prompt = this.transcript.createEl("article", { cls: "dendrite-message" });
      prompt.createEl("strong", { text: t("user") });
      const renderedPrompt = this.renderMarkdown(prompt.createDiv("dendrite-markdown"), user.content);
      const reply = this.transcript.createEl("article", { cls: "dendrite-message" });
      reply.createEl("strong", { text: t("assistant") + (assistant.provider === "mock" ? " · Mock" : " · " + assistant.model) });
      row = {
        body: reply.createDiv("dendrite-markdown"),
        status: reply.createEl("small", { attr: { role: "status" } }),
        retry: this.button(reply, "retry", () => { void this.plugin.send(turn); }),
        renders: [renderedPrompt],
      };
      this.rows.set(assistant.id, row);
    }
    const final = assistant.status !== "streaming";
    if (row.content !== assistant.content || row.final !== final) {
      row.content = assistant.content;
      row.final = final;
      row.body.empty();
      if (!final) row.body.setText(assistant.content);
      if (final && assistant.content) row.renders.push(this.renderMarkdown(row.body, assistant.content));
    }
    const status = t(assistant.error ?? assistant.status);
    if (row.status.textContent !== status) row.status.setText(status);
    row.retry.hidden = !final || assistant.status === "complete";
    row.retry.disabled = busy;
  }

  private renderMarkdown(body: HTMLElement, markdown: string) {
    const component = this.addChild(new Component());
    void MarkdownRenderer.render(this.app, safeMarkdown(markdown), body, "", component).catch(() => {
      body.setText(markdown);
    });
    return component;
  }
}
