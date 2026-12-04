import { Component, MarkdownRenderer, setIcon } from "obsidian";
import type { App } from "obsidian";
import type { Point } from "./domain.ts";
import type { ConversationChatNode } from "./graph.ts";
import { runningBadge } from "./generation-ui.ts";
import { t } from "./i18n.ts";
import { markdownLabel, safeMarkdown } from "./markdown.ts";
import { StreamReveal } from "./stream-reveal.ts";
import { iconButton } from "./ui.ts";

export class GraphDetail {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly status: HTMLElement;
  private renderer?: Component;
  private reveal?: StreamReveal;
  private lastText?: string;
  private streaming = false;

  constructor(stage: HTMLElement, private readonly app: App, readonly node: ConversationChatNode,
    openChat: () => void, close: () => void) {
    this.element = stage.createEl("section", { cls: "dendrite-node-detail", attr: { "aria-label": t("graphDetails") } });
    const header = this.element.createDiv("dendrite-node-detail-header");
    setIcon(header.createSpan("dendrite-icon"), !node.message ? "git-branch" : node.message.role === "user" ? "user-round" : "sparkles");
    header.createEl("strong", { text: markdownLabel(node.branch.title) });
    if (node.message?.role === "assistant") header.createEl("small", { text: node.message.model });
    iconButton(header, "x", t("graphCloseDetails"), close);
    this.status = this.element.createDiv();
    this.body = this.element.createDiv("dendrite-node-detail-body");
    const footer = this.element.createDiv("dendrite-node-detail-actions");
    iconButton(footer, "panel-right-open", t("graphOpenChat"), openChat, { text: true });
    this.element.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.stopPropagation(); close(); }
    });
    this.update();
  }

  update() {
    const message = this.node.message ?? this.node.branch.turns.at(-1)?.assistant;
    const running = message?.role === "assistant" && message.status === "streaming";
    const body = message?.content.slice(0, 40_000) ?? this.node.group ?? "";
    if (running !== this.streaming || this.lastText === undefined) {
      this.status.empty();
      if (running && message?.role === "assistant") runningBadge(this.status, message);
      else if (message?.role === "assistant" && message.status !== "complete") {
        this.status.createEl("small", { cls: "dendrite-run-state", text: t(message.error ?? message.status) });
      }
    }
    if (body === this.lastText && this.streaming === running) return;
    this.streaming = running;
    this.lastText = body;
    this.renderer?.unload();
    this.renderer = undefined;
    this.body.classList.toggle("is-plain", running);
    if (running) {
      this.reveal ??= new StreamReveal(this.body);
      this.reveal.write(body);
      return;
    }
    this.reveal?.dispose();
    this.reveal = undefined;
    this.body.empty();
    if (!body) {
      this.body.setText(t("graphDetailsEmpty"));
      return;
    }
    const renderer = this.renderer = new Component();
    renderer.load();
    const target = this.body.createDiv("markdown-rendered");
    void MarkdownRenderer.render(this.app, safeMarkdown(body), target, "", renderer).catch(() => target.setText(body));
  }

  place(position: Point, box: Point, width: number, height: number) {
    const w = this.element.offsetWidth, h = this.element.offsetHeight;
    const preferred = position.x + box.x + 12;
    const other = position.x - w - 12;
    const beside = preferred + w <= width - 8 || other >= 8;
    const x = beside ? preferred + w <= width - 8 ? preferred : other : position.x;
    const y = beside ? position.y : position.y + box.y + 8;
    this.element.style.left = Math.max(8, Math.min(width - w - 8, x)) + "px";
    this.element.style.top = Math.max(8, Math.min(height - h - 8, y)) + "px";
  }

  dispose() {
    this.reveal?.dispose();
    this.renderer?.unload();
    this.renderer = undefined;
    this.element.remove();
  }
}
