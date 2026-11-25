import { Component, MarkdownRenderer, Notice } from "obsidian";
import { lineage } from "./branches.ts";
import { actionButton, ConfirmArchive, MergeDialog, TextDialog } from "./branch-dialogs.ts";
import type { ChatController } from "./controller.ts";
import type { Anchor, Branch, Merge, Message, Scroll, Turn } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { safeMarkdown } from "./markdown.ts";
import { ConceptDialog } from "./concepts-view.ts";
import { ContextInspector } from "./context-view.ts";
import { defaultContext } from "./context-types.ts";
import { RewriteDialog } from "./rewrite-view.ts";

type MessageRow = {
  article: HTMLElement;
  body: HTMLElement;
  actions: HTMLElement;
  forks: HTMLElement;
  message: Message;
  raw: boolean;
  content?: string;
  final?: boolean;
  renderer?: Component;
  sourceButton?: HTMLButtonElement;
  highlight?: Anchor;
};
type ReplyRow = MessageRow & { status: HTMLElement; retry: HTMLButtonElement; regenerate: HTMLButtonElement };

export class Transcript extends Component {
  private readonly header: HTMLElement;
  private readonly list: HTMLElement;
  private readonly draft: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly inspector: HTMLButtonElement;
  private readonly rewrite: HTMLButtonElement;
  private readonly rows = new Map<string, MessageRow>();
  private readonly replies = new Map<string, ReplyRow>();
  private readonly merges = new Set<string>();
  private readonly listeners = new AbortController();
  private graphVersion = -1;
  private renderedTurns = 0;
  private renderedMerges = 0;
  private controls = "";
  private pendingMarkdown = 0;
  private restoring = true;
  private autoFollow = true;
  private closed = false;
  private scrollFrame?: number;
  private restoreFrame?: number;
  private savedScroll?: Scroll;
  private selection?: { messageId: string; start?: number; end?: number; menu: HTMLElement };
  private unsubscribeMemory?: () => void;

  constructor(
    readonly el: HTMLElement,
    private readonly plugin: Dendrite,
    private readonly controller: ChatController,
    readonly branch: Branch,
  ) {
    super();
    this.savedScroll = controller.chat.ui.scroll[branch.id];
    this.autoFollow = !this.savedScroll;
    this.el.className = "dendrite-page";
    this.el.dataset.branchId = branch.id;
    this.el.tabIndex = -1;
    this.header = el.createDiv("dendrite-page-header");
    this.list = el.createDiv("dendrite-transcript");
    this.list.tabIndex = 0;
    const form = el.createEl("form", { cls: "dendrite-composer" });
    this.draft = form.createEl("textarea", { attr: { rows: "3", placeholder: t("draft"), "aria-label": t("draft") } });
    const commands = form.createDiv("dendrite-controls");
    this.send = commands.createEl("button", { text: t("send"), attr: { type: "submit" }, cls: "mod-cta" });
    this.cancel = actionButton(commands, t("cancel"), () => controller.cancel(branch));
    this.inspector = actionButton(commands, t("contextInspector"), () => plugin.showModal(new ContextInspector(plugin, branch)));
    this.rewrite = actionButton(commands, t("rewrite"), () => plugin.showModal(new RewriteDialog(plugin, branch, this.rewrite)));

    const signal = this.listeners.signal;
    form.addEventListener("submit", event => {
      event.preventDefault();
      void plugin.send(undefined, branch);
    }, { signal });
    this.draft.addEventListener("input", () => controller.setDraft(this.draft.value, branch), { signal });
    this.draft.addEventListener("keydown", event => {
      if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey) && !this.send.disabled) {
        event.preventDefault();
        form.requestSubmit();
      }
    }, { signal });
    this.list.addEventListener("scroll", () => {
      if (this.restoring || this.scrollFrame !== undefined) return;
      this.scrollFrame = this.el.win.requestAnimationFrame(() => {
        this.scrollFrame = undefined;
        this.captureScroll();
      });
    }, { signal, passive: true });
    for (const event of ["pointerdown", "wheel", "keydown"]) {
      this.list.addEventListener(event, () => { this.restoring = false; }, { signal });
    }
    this.el.doc.addEventListener("selectionchange", () => this.inspectSelection(), { signal });
  }

  onload() {
    if (this.branch.learning) this.unsubscribeMemory = this.plugin.memory?.subscribe(() => this.updateHeader());
    this.update();
  }

  onunload() {
    if (!this.restoring) this.captureScroll();
    this.closed = true;
    this.listeners.abort();
    this.unsubscribeMemory?.();
    if (this.scrollFrame !== undefined) this.el.win.cancelAnimationFrame(this.scrollFrame);
    if (this.restoreFrame !== undefined) this.el.win.cancelAnimationFrame(this.restoreFrame);
    this.el.remove();
    this.rows.clear();
    this.replies.clear();
  }

  focusMessage(anchor?: Anchor) {
    if (!anchor) {
      (this.branch.archived ? this.el : this.draft).focus({ preventScroll: true });
      return;
    }
    const row = this.rows.get(anchor.messageId);
    if (!row) return;
    this.restoring = false;
    this.autoFollow = false;
    if (anchor.start !== 0 || anchor.end !== row.message.content.length) {
      row.raw = true;
      row.highlight = anchor;
      this.renderBody(row, true, true);
    }
    row.article.focus({ preventScroll: true });
    row.article.scrollIntoView({ block: "center", inline: "nearest" });
    this.captureScroll();
  }

  update() {
    const { branch, controller } = this;
    const canSend = this.plugin.canSendBranch(branch);
    this.el.classList.toggle("is-active", controller.selected === branch);
    this.el.classList.toggle("is-archived", branch.archived);
    if (this.draft.value !== branch.draft) this.draft.value = branch.draft;
    this.draft.disabled = branch.archived;
    this.send.disabled = !branch.draft.trim() || !canSend;
    this.cancel.disabled = !controller.isBusy(branch);
    const label = t("contextInspector") + " · " + t((branch.context ?? defaultContext).mode);
    this.inspector.disabled = branch.archived;
    this.rewrite.disabled = branch.archived || !branch.draft.trim();
    if (this.inspector.textContent !== label) this.inspector.setText(label);

    const structure = controller.graphVersion !== this.graphVersion;
    if (structure) {
      this.graphVersion = controller.graphVersion;
      this.updateHeader();
    }
    const newTurns = this.renderedTurns !== branch.turns.length;
    if (newTurns || this.renderedMerges !== branch.merges.length) {
      this.renderedTurns = branch.turns.length;
      this.renderedMerges = branch.merges.length;
      let mergeIndex = 0;
      for (let index = 0; index <= branch.turns.length; index++) {
        while (branch.merges[mergeIndex]?.afterTurns === index) {
          const merge = branch.merges[mergeIndex++];
          if (!this.merges.has(merge.id)) this.appendMerge(merge);
        }
        const turn = branch.turns[index];
        if (turn && !this.replies.has(turn.assistant.id)) this.appendTurn(turn);
      }
    }
    const last = branch.turns.at(-1);
    if (last) this.updateReply(last);
    if (structure) this.updateForks();
    const canRegenerate = !branch.archived && this.plugin.canSend && controller.hasCapacity;
    const controls = String(canSend) + String(canRegenerate);
    if (newTurns || this.controls !== controls) {
      this.controls = controls;
      for (const row of this.replies.values()) {
        row.retry.disabled = !canSend;
        row.regenerate.disabled = !canRegenerate;
      }
    }
    if (this.restoring || this.autoFollow) this.positionScroll();
  }

  private updateHeader() {
    const { branch, controller } = this;
    this.header.empty();
    const crumbs = this.header.createDiv("dendrite-breadcrumb");
    for (const ancestor of lineage(controller.chat, branch)) {
      if (ancestor !== controller.root) crumbs.createSpan({ text: "›", attr: { "aria-hidden": "true" } });
      if (ancestor === branch) crumbs.createEl("strong", { text: ancestor.title });
      else actionButton(crumbs, ancestor.title, () => { void this.plugin.openChat(ancestor); }).title = ancestor.title;
    }
    this.list.setAttribute("aria-label", branch.title);
    const actions = this.header.createDiv("dendrite-controls");
    if (branch.anchor && branch.parentId) {
      const parent = controller.branch(branch.parentId);
      if (parent) actionButton(actions, t("sourceMessage"), () => { void this.plugin.openChat(parent, branch.anchor); });
      if (branch.anchor.quote) {
        const quote = this.header.createEl("blockquote", { text: branch.anchor.quote });
        quote.title = branch.anchor.quote;
      }
    }
    if (branch.archived) {
      actions.createSpan({ text: t("archived") });
      actionButton(actions, t("restoreBranch"), () => controller.archive(branch, false));
      return;
    }
    const entry = branch.learning && this.plugin.memory?.byId(branch.learning.conceptId);
    if (entry) {
      actions.createSpan({ text: entry.title + " · " + t(entry.status) });
      if (entry.status !== "known") actionButton(actions, t("understood"), () => {
        const last = branch.turns.at(-1)?.assistant;
        const source = { branchId: branch.id, ...(last && last.status !== "streaming" ? { messageId: last.id } : {}) };
        void this.plugin.memory?.mark(entry.id, "known", source).catch(() => new Notice(t("memoryFailed")));
      });
      if (entry.undo) actionButton(actions, t("undoKnown"), () => {
        void this.plugin.memory?.undo(entry.id).catch(() => new Notice(t("memoryFailed")));
      });
    }
    actionButton(actions, t("renameBranch"), () => this.plugin.showModal(new TextDialog(this.plugin.app,
      t("renameBranch"), branch.title, value => controller.rename(branch, value))));
    if (branch !== controller.root) actionButton(actions, t("archiveBranch"), () =>
      this.plugin.showModal(new ConfirmArchive(this.plugin.app, () => controller.archive(branch, true))));
  }

  private appendMerge(merge: Merge) {
    this.merges.add(merge.id);
    const card = this.list.createEl("aside", { cls: "dendrite-merge" });
    card.createEl("strong", { text: t("mergedContext") + " · " + merge.sourceTitle });
    card.createEl("blockquote", { text: merge.snapshot });
    const source = this.controller.branch(merge.sourceBranchId);
    if (source) actionButton(card, t("sourceMessage"), () => { void this.plugin.openChat(source, merge.anchor); });
  }

  private appendTurn(turn: Turn) {
    const { branch, controller } = this;
    const prompt = this.appendMessage(turn.user, t("user"));
    this.renderBody(prompt, true);
    actionButton(prompt.actions, t("editPrompt"), () => {
      if (!branch.archived) this.fork(turn.user.id, { revision: true });
    }).classList.add("dendrite-mutation");
    const answer = turn.assistant;
    const reply = this.appendMessage(answer, t("assistant") + " · " + (answer.provider === "mock" ? "Mock" : answer.model));
    const status = reply.article.createEl("small", { attr: { role: "status" } });
    const retry = actionButton(reply.actions, t("retry"), () => { void this.plugin.send(turn, branch); });
    const regenerate = actionButton(reply.actions, t("regenerate"), () => {
      if (branch.archived || !this.plugin.canSend || !controller.hasCapacity) return;
      const revision = this.fork(turn.user.id, { revision: true });
      void this.plugin.send(undefined, revision);
    });
    const row = Object.assign(reply, { status, retry, regenerate });
    actionButton(reply.actions, t("checkConcepts"), () => {
      if (answer.status !== "streaming" && answer.content.trim()) this.plugin.showModal(new ConceptDialog(this.plugin, branch, answer));
    }).classList.add("dendrite-final-action", "dendrite-mutation");
    this.replies.set(answer.id, row);
    this.updateReply(turn);
  }

  private appendMessage(message: Message, title: string): MessageRow {
    const article = this.list.createEl("article", { cls: "dendrite-message" });
    article.dataset.messageId = message.id;
    article.tabIndex = -1;
    article.createEl("strong", { text: title });
    const body = article.createDiv("dendrite-markdown");
    const actions = article.createDiv("dendrite-controls dendrite-message-actions");
    const forks = article.createDiv("dendrite-controls dendrite-forks");
    const row: MessageRow = { article, body, actions, forks, message, raw: false };
    this.rows.set(message.id, row);
    const live = () => message.role === "assistant" && message.status === "streaming";
    actionButton(actions, t("fork"), () => {
      if (!live() && !this.branch.archived) this.fork(message.id);
    }).classList.add("dendrite-final-action", "dendrite-mutation");
    const source = actionButton(actions, t("sourceText"), () => {
      row.raw = !row.raw;
      row.highlight = undefined;
      this.clearSelection();
      this.renderBody(row, true);
    });
    row.sourceButton = source;
    source.classList.add("dendrite-final-action");
    actionButton(actions, t("mergeInto"), () => this.plugin.showModal(
      new MergeDialog(this.plugin.app, this.controller, this.branch, message, message.content)))
      .classList.add("dendrite-final-action");
    return row;
  }

  private updateReply(turn: Turn) {
    const { assistant } = turn;
    const row = this.replies.get(assistant.id)!;
    const final = assistant.status !== "streaming";
    this.renderBody(row, final);
    row.article.classList.toggle("is-streaming", !final);
    const status = t(assistant.error ?? assistant.status);
    if (row.status.textContent !== status) row.status.setText(status);
    row.retry.hidden = !final || assistant.status === "complete";
    row.regenerate.hidden = !final;
  }

  private updateForks() {
    const bySource = new Map<string, Branch[]>();
    for (const branch of this.controller.chat.branches) {
      if (branch.parentId !== this.branch.id || !branch.anchor) continue;
      const key = branch.anchor.messageId;
      const children = bySource.get(key) ?? [];
      children.push(branch);
      bySource.set(key, children);
    }
    for (const [id, row] of this.rows) {
      row.forks.empty();
      const children = bySource.get(id);
      if (!children?.length) continue;
      row.forks.createEl("small", { text: t("childBranches") + " · " + children.length });
      for (const branch of children) {
        const title = branch.title + (branch.archived ? " · " + t("archived") : "");
        actionButton(row.forks, title, () => { void this.plugin.openChat(branch); }).title = branch.anchor?.quote || title;
      }
    }
  }

  private renderBody(row: MessageRow, final: boolean, force = false) {
    const content = row.message.content;
    const mode = final && !row.raw;
    if (!force && row.content === content && row.final === mode) return;
    row.content = content;
    row.final = mode;
    row.sourceButton?.setText(t(row.raw ? "renderedText" : "sourceText"));
    if (row.renderer) {
      this.removeChild(row.renderer);
      row.renderer = undefined;
    }
    row.body.empty();
    if (!mode || !content) {
      const anchor = row.raw && row.highlight;
      if (anchor && anchor.start < anchor.end) {
        row.body.append(content.slice(0, anchor.start));
        row.body.createEl("mark", { text: anchor.quote });
        row.body.append(content.slice(anchor.end));
      } else {
        row.body.setText(content);
      }
      return;
    }
    const component = this.addChild(new Component());
    const target = row.body.createDiv();
    row.renderer = component;
    this.pendingMarkdown++;
    void MarkdownRenderer.render(this.plugin.app, safeMarkdown(content), target, "", component)
      .catch(() => { target.setText(content); })
      .finally(() => {
        this.pendingMarkdown--;
        if (!this.closed && (this.restoring || this.autoFollow)) this.positionScroll();
      });
  }

  private positionScroll() {
    const saved = this.restoring ? this.savedScroll : undefined;
    if (saved) {
      const row = saved.messageId && this.rows.get(saved.messageId);
      this.list.scrollTop = row ? this.list.scrollTop + row.article.getBoundingClientRect().top
        - this.list.getBoundingClientRect().top - saved.offset : saved.top;
    } else {
      this.list.scrollTop = this.list.scrollHeight;
    }
    if (!this.pendingMarkdown && this.restoring && this.restoreFrame === undefined) {
      // Capture user scroll once the last async Markdown render has settled.
      this.restoreFrame = this.el.win.requestAnimationFrame(() => {
        this.restoreFrame = undefined;
        if (!this.closed && !this.pendingMarkdown) this.restoring = false;
      });
    }
  }

  private captureScroll() {
    if (!this.list.clientHeight) return;
    const top = this.list.scrollTop;
    const height = this.list.clientHeight;
    this.autoFollow = this.list.scrollHeight - top - height < 12;
    if (this.autoFollow) return this.controller.setScroll(this.branch);
    const baseline = this.list.getBoundingClientRect().top;
    let scroll: Scroll = { top, offset: 0 };
    for (const [id, row] of this.rows) {
      const rect = row.article.getBoundingClientRect();
      if (rect.bottom > baseline) {
        scroll = { messageId: id, offset: rect.top - baseline, top };
        break;
      }
    }
    this.controller.setScroll(this.branch, scroll);
  }

  private inspectSelection() {
    const selection = this.el.doc.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || this.branch.archived) {
      if (!this.selection?.menu.contains(this.el.doc.activeElement)) this.clearSelection();
      return;
    }
    const range = selection.getRangeAt(0);
    const article = range.startContainer.parentElement?.closest<HTMLElement>("[data-message-id]");
    const row = this.rows.get(article?.dataset.messageId ?? "");
    if (!row || !row.body.contains(range.startContainer) || !row.body.contains(range.endContainer)
      || (row.message.role === "assistant" && row.message.status === "streaming")) {
      this.clearSelection();
      return;
    }
    const quote = range.toString();
    if (!quote.trim()) {
      this.clearSelection();
      return;
    }
    const content = row.message.content;
    let start: number | undefined;
    if (row.raw) {
      const prefix = this.el.doc.createRange();
      prefix.selectNodeContents(row.body);
      prefix.setEnd(range.startContainer, range.startOffset);
      start = prefix.toString().length;
    } else {
      const found = content.indexOf(quote);
      if (found >= 0 && found === content.lastIndexOf(quote)) start = found;
    }
    const end = start === undefined ? undefined : start + quote.length;
    if (this.selection?.messageId === row.message.id && this.selection.start === start && this.selection.end === end) return;
    this.clearSelection();
    const menu = row.article.createDiv("dendrite-controls dendrite-quote-menu");
    menu.addEventListener("pointerdown", event => event.preventDefault());
    if (start === undefined || end === undefined || content.slice(start, end) !== quote) {
      actionButton(menu, t("quoteSource"), () => {
        row.raw = true;
        this.renderBody(row, true);
        selection.removeAllRanges();
        this.clearSelection();
      });
    } else {
      actionButton(menu, t("quoteFork"), () => {
        selection.removeAllRanges();
        this.fork(row.message.id, { start, end });
      });
    }
    this.selection = { messageId: row.message.id, start, end, menu };
  }

  private clearSelection() {
    this.selection?.menu.remove();
    this.selection = undefined;
  }

  private fork(messageId: string, options?: Parameters<ChatController["fork"]>[2]) {
    const branch = this.controller.fork(this.branch, messageId, options);
    void this.plugin.openChat(branch);
    return branch;
  }
}
