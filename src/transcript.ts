import { ChatDocuments } from "./chat-documents.ts";
import { Component, MarkdownRenderer, Notice, setIcon } from "obsidian";
import { lineage } from "./branches.ts";
import { actionButton, ConfirmArchive, MergeDialog, TextDialog } from "./branch-dialogs.ts";
import type { ChatController } from "./controller.ts";
import type { Anchor, Branch, Merge, Message, Scroll, Turn } from "./domain.ts";
import { runningBadge, updateRunTime } from "./generation-ui.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { safeMarkdown } from "./markdown.ts";
import { ConceptDialog } from "./concepts-view.ts";
import { ContextInspector } from "./context-view.ts";
import { defaultContext } from "./context-types.ts";
import { RewriteDialog } from "./rewrite-view.ts";
import { iconButton, labelAction, menuButton } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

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
  highlight?: Anchor;
};
type ReplyRow = MessageRow & { status: HTMLElement; retry: HTMLButtonElement };

export class Transcript extends Component {
  private readonly header: HTMLElement;
  private readonly list: HTMLElement;
  private readonly flow: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly draft: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly model: HTMLButtonElement;
  private readonly tools: HTMLButtonElement;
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
  private runTimer?: ReturnType<typeof setInterval>;
  private restoring = true;
  private autoFollow = true;
  private closed = false;
  private scrollFrame?: number;
  private restoreFrame?: number;
  private readonly attachments: ChatDocuments;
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
    this.empty = this.list.createDiv("dendrite-empty");
    setIcon(this.empty.createDiv({ cls: "dendrite-empty-mark", attr: { "aria-hidden": "true" } }),
      branch.parentId ? "git-branch" : "sprout");
    this.empty.createEl("h2", { text: t(branch.parentId ? "branchWelcome" : "chatWelcome") });
    this.empty.createEl("p", { text: t(branch.parentId ? "branchWelcomeHint" : "chatWelcomeHint") });
    this.flow = this.list.createDiv("dendrite-flow");
    const form = el.createEl("form", { cls: "dendrite-composer" });
    this.draft = form.createEl("textarea", { attr: { rows: "2", placeholder: t("draft"), "aria-label": t("draft") } });
    const commands = form.createDiv("dendrite-composer-actions");
    const left = commands.createDiv("dendrite-composer-group");
    const options = { signal: this.listeners.signal };
    this.tools = menuButton(left, "plus", t("composerTools"), () => [
      { icon: "sliders-horizontal", label: t("contextInspector") + " · " + t((branch.context ?? defaultContext).mode),
        description: t("contextEditHint"), run: () => this.openInspector() },
      { icon: "paperclip", label: t("pinNote"), description: t("pinHint"), run: () => this.openInspector(true) },
    ], options);
    this.rewrite = iconButton(left, "wand-sparkles", t("rewrite"), () => plugin.showModal(new RewriteDialog(plugin, branch, this.rewrite)));
    this.model = menuButton(left, "chevron-down", t("model"), () => this.modelActions(), { ...options, text: true, cls: "dendrite-model-chip" });
    this.send = commands.createEl("button", { attr: { type: "submit" }, cls: "dendrite-action dendrite-send" });

    const signal = this.listeners.signal;
    this.attachments = new ChatDocuments(form, left, plugin, controller, branch, signal, () => this.update());
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (controller.isBusy(branch)) controller.cancel(branch);
      else if (!this.attachments.busy) void plugin.send(undefined, branch);
    }, { signal });
    this.draft.addEventListener("input", () => controller.setDraft(this.draft.value, branch), { signal });
    this.draft.addEventListener("keydown", event => {
      if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)
        && !this.send.disabled && !controller.isBusy(branch)) {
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

  private openInspector(pin = false) {
    const inspector = new ContextInspector(this.plugin, this.branch);
    this.plugin.showModal(inspector);
    if (pin) inspector.pickNote();
  }

  private modelActions(): MenuAction[] {
    const { provider, models, model, providerBusy } = this.plugin;
    const actions: MenuAction[] = provider.capabilities().modelSelection && models.length
      ? models.map(item => ({ icon: "cpu", label: item.label, description: t("modelChoice"),
        checked: model === item.id, disabled: providerBusy, run: () => this.plugin.selectModel(item.id) }))
      : [{ icon: "cpu", label: this.plugin.providerName(), description: t(provider.id === "mock" ? "mockHint" : "auth"),
        disabled: true, run: () => {} }];
    actions.push({ icon: "settings-2", label: t("modelSettings"), description: t("modelSettingsHint"),
      run: () => this.plugin.showModelSettings() });
    return actions;
  }

  onload() {
    if (this.branch.learning) this.unsubscribeMemory = this.plugin.memory?.subscribe(() => this.updateHeader());
    this.update();
  }

  onunload() {
    clearInterval(this.runTimer);
    this.runTimer = undefined;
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
    const busy = controller.isBusy(branch);
    this.attachments.update();
    this.send.disabled = !busy && (!branch.draft.trim() || !canSend || this.attachments.busy);
    const state = busy ? "stop" : "send";
    if (this.send.dataset.state !== state) {
      this.send.dataset.state = state;
      this.send.empty();
      setIcon(this.send, busy ? "square" : "arrow-up");
      labelAction(this.send, t(busy ? "cancel" : "send"));
    }
    this.tools.disabled = branch.archived;
    this.rewrite.disabled = branch.archived || !branch.draft.trim();
    const modelName = this.plugin.provider.id === "mock" ? "Mock" : this.plugin.models.find(item => item.id === this.plugin.model)?.label ?? this.plugin.providerName();
    const caption = this.model.querySelector(".dendrite-action-text");
    if (caption?.textContent !== modelName) {
      caption?.setText(modelName);
      labelAction(this.model, t("model") + " · " + modelName);
    }
    this.empty.hidden = !!(branch.turns.length || branch.merges.length);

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
    const controls = String(canSend);
    if (newTurns || this.controls !== controls) {
      this.controls = controls;
      for (const row of this.replies.values()) {
        row.retry.disabled = !canSend;
      }
    }
    if (this.restoring || this.autoFollow) this.positionScroll();
  }

  private updateHeader() {
    const { branch, controller } = this;
    this.header.empty();
    const heading = this.header.createDiv("dendrite-page-heading");
    const crumbs = heading.createDiv("dendrite-breadcrumb");
    for (const ancestor of lineage(controller.chat, branch)) {
      if (ancestor !== controller.root) crumbs.createSpan({ text: "›", attr: { "aria-hidden": "true" } });
      if (ancestor === branch) crumbs.createEl("strong", { text: ancestor.title });
      else actionButton(crumbs, ancestor.title, () => { void this.plugin.openChat(ancestor); }).title = ancestor.title;
    }
    this.list.setAttribute("aria-label", branch.title);
    const actions = heading.createDiv("dendrite-page-actions");
    const options = { signal: this.listeners.signal };
    const menu: MenuAction[] = [];
    if (branch.anchor && branch.parentId) {
      const parent = controller.branch(branch.parentId);
      if (parent) iconButton(actions, "corner-up-left", t("sourceMessage"), () => { void this.plugin.openChat(parent, branch.anchor); });
      if (branch.anchor.quote) {
        const quote = this.header.createEl("blockquote", { text: branch.anchor.quote });
        quote.title = branch.anchor.quote;
      }
    }
    if (branch.archived) {
      actions.createSpan({ text: t("archived"), cls: "dendrite-state-label" });
      menuButton(actions, "ellipsis", t("branchTools"), () => [
        { icon: "archive-restore", label: t("restoreBranch"), description: t("restoreHint"), run: () => controller.archive(branch, false) },
      ], options);
      return;
    }
    const entry = branch.learning && this.plugin.memory?.byId(branch.learning.conceptId);
    if (entry) {
      actions.createSpan({ text: t(entry.status), cls: "dendrite-state-label", attr: { title: entry.title } });
      if (entry.status !== "known") iconButton(actions, "check", t("understood"), () => {
        const last = branch.turns.at(-1)?.assistant;
        const source = { branchId: branch.id, ...(last && last.status !== "streaming" ? { messageId: last.id } : {}) };
        void this.plugin.memory?.mark(entry.id, "known", source).catch(() => new Notice(t("memoryFailed")));
      }, { text: true });
      if (entry.undo) menu.push({ icon: "undo-2", label: t("undoKnown"), description: t("undoKnownHint"), run: () => {
        void this.plugin.memory?.undo(entry.id).catch(() => new Notice(t("memoryFailed")));
      } });
    }
    menu.push({ icon: "pencil", label: t("renameBranch"), description: t("renameHint"), run: () => this.plugin.showModal(
      new TextDialog(this.plugin.app, t("renameBranch"), branch.title, value => controller.rename(branch, value))) });
    if (branch !== controller.root) menu.push({ icon: "archive", label: t("archiveBranch"), description: t("archiveHint"),
      run: () => this.plugin.showModal(new ConfirmArchive(this.plugin.app, () => controller.archive(branch, true))) });
    menuButton(actions, "ellipsis", t("branchTools"), () => menu, options);
  }

  private appendMerge(merge: Merge) {
    this.merges.add(merge.id);
    const card = this.flow.createEl("aside", { cls: "dendrite-merge" });
    card.createEl("strong", { text: t("mergedContext") + " · " + merge.sourceTitle });
    card.createEl("blockquote", { text: merge.snapshot });
    const source = this.controller.branch(merge.sourceBranchId);
    if (source) iconButton(card, "corner-up-left", t("sourceMessage"), () => { void this.plugin.openChat(source, merge.anchor); });
  }

  private appendTurn(turn: Turn) {
    const { branch, controller } = this;
    const prompt = this.appendMessage(turn.user, t("user"), () => branch.archived ? [] : [
      { icon: "pencil", label: t("editPrompt"), description: t("editHint"), run: () => this.fork(turn.user.id, { revision: true }) },
    ]);
    this.renderBody(prompt, true);
    const answer = turn.assistant;
    const reply = this.appendMessage(answer, t("assistant") + " · " + (answer.provider === "mock" ? "Mock" : answer.model),
      () => branch.archived ? [] : [
        { icon: "rotate-cw", label: t("regenerate"), description: t("regenerateHint"),
          disabled: !this.plugin.canSend || !controller.hasCapacity, run: () => {
            if (!this.plugin.canSend || !controller.hasCapacity) return;
            const revision = this.fork(turn.user.id, { revision: true });
            void this.plugin.send(undefined, revision);
          } },
        { icon: "graduation-cap", label: t("checkConcepts"), description: t("conceptsActionHint"),
          disabled: !answer.content.trim(), run: () => this.plugin.showModal(new ConceptDialog(this.plugin, branch, answer)) },
      ]);
    const status = reply.article.createEl("small", { cls: "dendrite-reply-status", attr: { role: "status" } });
    const retry = iconButton(reply.actions, "rotate-ccw", t("retry"), () => { void this.plugin.send(turn, branch); });
    const row = Object.assign(reply, { status, retry });
    this.replies.set(answer.id, row);
    this.updateReply(turn);
  }

  private appendMessage(message: Message, title: string, extra: () => MenuAction[]): MessageRow {
    const article = this.flow.createEl("article", { cls: "dendrite-message from-" + message.role });
    article.dataset.messageId = message.id;
    article.tabIndex = -1;
    article.createEl("strong", { text: title, cls: "dendrite-sender" });
    const body = article.createDiv("dendrite-markdown");
    const actions = article.createDiv("dendrite-controls dendrite-message-actions");
    const forks = article.createDiv("dendrite-controls dendrite-forks");
    const row: MessageRow = { article, body, actions, forks, message, raw: false };
    this.rows.set(message.id, row);
    iconButton(actions, "git-branch-plus", t("fork"), () => {
      if (!this.branch.archived && (message.role === "user" || message.status !== "streaming")) this.fork(message.id);
    }, { cls: "dendrite-final-action dendrite-mutation" });
    menuButton(actions, "ellipsis", t("messageTools"), () => [
      ...extra(),
      { icon: "code-xml", label: t(row.raw ? "renderedText" : "sourceText"), description: t("sourceTextHint"), run: () => {
        row.raw = !row.raw;
        row.highlight = undefined;
        this.clearSelection();
        this.renderBody(row, true);
      } },
      { icon: "git-merge", label: t("mergeInto"), description: t("mergeActionHint"), run: () => this.plugin.showModal(
        new MergeDialog(this.plugin.app, this.controller, this.branch, message, message.content)) },
    ], { signal: this.listeners.signal, cls: "dendrite-final-action" });
    return row;
  }

  private updateReply(turn: Turn) {
    const { assistant } = turn;
    const row = this.replies.get(assistant.id)!;
    const final = assistant.status !== "streaming";
    this.renderBody(row, final);
    row.article.classList.toggle("is-streaming", !final);
    row.status.hidden = assistant.status === "complete";
    const status = t(assistant.error ?? assistant.status);
    if (!final) {
      if (!row.status.querySelector(".dendrite-run-time")) {
        row.status.empty();
        runningBadge(row.status, assistant);
      }
      this.runTimer ??= setInterval(() => {
        const clocks = this.el.querySelectorAll<HTMLElement>(".dendrite-run-time");
        if (!clocks.length) { clearInterval(this.runTimer); this.runTimer = undefined; }
        else for (const element of clocks) updateRunTime(element, Number(element.dataset.started));
      }, 250);
    } else if (row.status.textContent !== status || row.status.childElementCount) row.status.setText(status);
    row.retry.hidden = !final || assistant.status === "complete";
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
      const title = t("childBranches") + " · " + children.length;
      const button = menuButton(row.forks, "git-fork", title, () => children.map(branch => ({
        icon: branch.archived ? "archive" : "git-branch", label: branch.title,
        description: branch.anchor?.quote.slice(0, 95) || t("graphOpenHint"), run: () => { void this.plugin.openChat(branch); },
      })), { signal: this.listeners.signal });
      button.createSpan({ text: String(children.length), cls: "dendrite-message-count", attr: { "aria-hidden": "true" } });
    }
  }

  private renderBody(row: MessageRow, final: boolean, force = false) {
    const content = row.message.content;
    const mode = final && !row.raw;
    if (!force && row.content === content && row.final === mode) return;
    row.content = content;
    row.final = mode;
    row.body.classList.toggle("is-plain", !mode);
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
