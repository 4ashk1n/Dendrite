import { ItemView } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton, BranchSearch } from "./branch-dialogs.ts";
import { visiblePages } from "./branches.ts";
import type { Anchor } from "./domain.ts";
import { markdownLabel } from "./markdown.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { Transcript } from "./transcript.ts";
import { iconButton, menuButton, workspaceHeader } from "./ui.ts";
import type { MenuAction } from "./ui.ts";

export const viewType = "dendrite-chat";

export class ChatView extends ItemView {
  private unsubscribe?: () => void;
  private observer?: ResizeObserver;
  private transcripts = new Map<string, Transcript>();
  private providerBar!: HTMLElement;
  private storage!: HTMLElement;
  private toolbar!: HTMLElement;
  private stack!: HTMLElement;
  private pages!: HTMLElement;
  private providerKey = "";
  private stackKey = "";
  private narrow = true;
  private mounted = false;
  private detachUsage?: () => void;
  private menuLifetime?: AbortController;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: Dendrite) { super(leaf); }

  getViewType() { return viewType; }
  getDisplayText() { return t("name"); }
  getIcon() { return "message-square"; }

  async onOpen() { this.ensureBook(); }

  ensureBook() {
    if (this.mounted) return;
    const root = this.contentEl;
    root.empty();
    if (!this.plugin.claimBook(this)) {
      iconButton(root, "message-square", t("book"), () => { void this.plugin.openChat(); }, { text: true });
      return;
    }
    this.mounted = true;
    this.menuLifetime = new AbortController();
    root.addClass("dendrite", "dendrite-chat-view");
    this.toolbar = workspaceHeader(root, this.plugin, "chat");
    iconButton(this.toolbar, "search", t("searchBranches"), () => {
      const controller = this.plugin.controller;
      if (controller) this.plugin.showModal(new BranchSearch(this.app, controller, branch => { void this.plugin.openChat(branch); }));
    });
    this.providerBar = this.toolbar.createDiv("dendrite-provider");
    this.storage = root.createDiv("dendrite-storage-status");
    this.storage.setAttribute("role", "status");
    const book = root.createDiv("dendrite-book");
    this.stack = book.createEl("nav", { cls: "dendrite-stack", attr: { "aria-label": t("branchStack") } });
    this.pages = book.createDiv("dendrite-pages");
    this.detachUsage = this.plugin.attachUsage(this.leaf, root.createDiv("dendrite-usage-slot"));
    this.providerKey = "";
    this.stackKey = "";
    this.narrow = root.getBoundingClientRect().width < 760;
    this.observer = new ResizeObserver(([entry]) => {
      const narrow = entry.contentRect.width < 760;
      if (narrow === this.narrow) return;
      this.narrow = narrow;
      this.update();
    });
    this.observer.observe(root);
    this.unsubscribe = this.plugin.subscribe(() => this.update());
    this.update();
  }

  async onClose() {
    if (!this.mounted) return;
    this.mounted = false;
    this.observer?.disconnect();
    this.unsubscribe?.();
    this.menuLifetime?.abort();
    this.detachUsage?.();
    for (const transcript of this.transcripts.values()) this.removeChild(transcript);
    this.transcripts.clear();
    this.plugin.releaseBook(this);
    const controller = this.plugin.controller;
    if (controller && !controller.isDisposed) await controller.flush();
  }

  focusBranch(id: string, anchor?: Anchor) { this.transcripts.get(id)?.focusMessage(anchor); }

  private updateProvider(busy: boolean) {
    const { provider, models, auth, connection } = this.plugin;
    const key = JSON.stringify([provider.id, auth.account, auth.saved, !!connection, busy, models.length, this.plugin.providerName()]);
    if (key === this.providerKey) return;
    this.providerKey = key;
    const bar = this.providerBar;
    bar.empty();
    if (connection) {
      if (!auth.account) bar.createSpan({ text: t("browse") });
      iconButton(bar, "x", t("cancelSignIn"), () => connection.abort());
    }
    const actions: MenuAction[] = [
      { icon: "terminal", label: "Codex", description: t("codexHint"), checked: provider.id === "codex",
        run: () => { void this.plugin.connectCodex(); }, disabled: busy || !!connection },
      { icon: "plug", label: t("externalApi"), description: t("externalApiHint"), checked: provider.id === "external",
        run: () => this.plugin.configureExternal(), disabled: busy || !!connection },
      { icon: "flask-conical", label: "Mock", description: t("mockHint"), checked: provider.id === "mock",
        run: () => this.plugin.useMock(), disabled: busy || !!connection },
    ];
    if (provider.id === "chatgpt") {
      actions.push(
        { icon: "external-link", label: t("manage"), description: t("manageHint"), run: () => this.plugin.openUsageSettings() },
        { icon: "log-out", label: t("signOut"), description: t("signOutHint"), run: () => { void this.plugin.disconnect(); }, disabled: busy || !!connection },
      );
    }
    if (provider.id !== "chatgpt" || !models.length) {
      actions.push({ icon: "log-in", label: t("signIn"), description: t("signInHint"), run: () => { void this.plugin.connect(); }, disabled: busy || !!connection });
      if (auth.saved && !auth.account) {
        actions.push({ icon: "user-round-plus", label: t("differentAccount"), description: t("differentAccountHint"),
          run: () => { void this.plugin.connect(true); }, disabled: busy || !!connection });
      }
    }
    if (actions.length) menuButton(bar, provider.id === "mock" ? "flask-conical" : "user-round",
      this.plugin.providerName(), () => actions,
      { text: true, cls: "dendrite-provider-chip", signal: this.menuLifetime?.signal });
    if (provider.id === "chatgpt" && auth.account && models.length) bar.createEl("small", { text: t("plan"), cls: "dendrite-plan-label" });
  }

  private update() {
    const controller = this.plugin.controller;
    this.updateProvider(this.plugin.providerBusy);
    const problem = this.plugin.storageFailed ? "storageRead" : controller?.saveFailed ? "storageWrite" : "";
    if (this.storage.dataset.problem !== problem) {
      this.storage.dataset.problem = problem;
      this.storage.empty();
      if (problem) this.storage.createSpan({ text: t(problem) });
      if (controller && problem === "storageWrite") {
        actionButton(this.storage, t("saveAgain"), () => { void controller.flush(); });
      }
    }
    this.toolbar.hidden = !controller;
    this.contentEl.classList.toggle("is-narrow", this.narrow);
    if (!controller) return;
    const activation = controller.chat.ui.activation;
    const visible = visiblePages(activation, this.narrow);
    const stackKey = JSON.stringify([activation, this.narrow, controller.graphVersion]);
    if (stackKey !== this.stackKey) {
      this.stackKey = stackKey;
      const oldLeft = this.stack.scrollLeft;
      this.stack.empty();
      for (const branch of controller.chat.branches) {
        if (!activation.includes(branch.id)) continue;
        const tab = this.stack.createDiv("dendrite-tab-row");
        const open = iconButton(tab, "git-branch", markdownLabel(branch.title), () => {
          controller.activate(branch);
          this.focusBranch(branch.id);
        }, { text: true, cls: "dendrite-stack-tab" });
        open.setAttribute("aria-current", controller.selected === branch ? "page" : "false");
        if (activation.length > 1 || branch !== controller.root) iconButton(tab, "x", t("closeTab"), () => controller.closeTab(branch), { cls: "dendrite-tab-close" });
      }
      this.stack.hidden = !this.stack.childElementCount;
      this.stack.scrollLeft = oldLeft;
      for (const [id, transcript] of this.transcripts) {
        if (visible.includes(id)) continue;
        this.removeChild(transcript);
        this.transcripts.delete(id);
      }
      for (const [index, id] of visible.entries()) {
        const branch = controller.branch(id);
        if (!branch) continue;
        let transcript = this.transcripts.get(id);
        if (!transcript) {
          transcript = this.addChild(new Transcript(this.pages.createDiv(), this.plugin, controller, branch));
          this.transcripts.set(id, transcript);
        }
        if (this.pages.children[index] !== transcript.el) this.pages.insertBefore(transcript.el, this.pages.children[index] ?? null);
      }
    }
    for (const transcript of this.transcripts.values()) transcript.update();
  }
}
