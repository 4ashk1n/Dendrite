import { ItemView } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { actionButton, BranchSearch } from "./branch-dialogs.ts";
import { visiblePages } from "./branches.ts";
import { usageSettings } from "./chatgpt.ts";
import type { Anchor } from "./domain.ts";
import { t } from "./i18n.ts";
import type Dendrite from "./main.ts";
import { Transcript } from "./transcript.ts";
import { UsageBar } from "./usage-view.ts";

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
  private usage?: UsageBar;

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
      actionButton(root, t("book"), () => { void this.plugin.openChat(); });
      return;
    }
    this.mounted = true;
    root.addClass("dendrite");
    this.providerBar = root.createDiv("dendrite-controls");
    this.toolbar = root.createDiv("dendrite-controls");
    actionButton(this.toolbar, t("searchBranches"), () => {
      const controller = this.plugin.controller;
      if (controller) this.plugin.showModal(new BranchSearch(this.app, controller, branch => { void this.plugin.openChat(branch); }));
    });
    actionButton(this.toolbar, t("graph"), () => { void this.plugin.openGraph(); });
    actionButton(this.toolbar, t("memory"), () => { void this.plugin.openMemory(); });
    this.storage = root.createDiv();
    this.storage.setAttribute("role", "status");
    const book = root.createDiv("dendrite-book");
    this.stack = book.createEl("nav", { cls: "dendrite-stack", attr: { "aria-label": t("branchStack") } });
    this.pages = book.createDiv("dendrite-pages");
    this.usage = this.addChild(new UsageBar(root.createDiv(), this.plugin));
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
    if (this.usage) this.removeChild(this.usage);
    for (const transcript of this.transcripts.values()) this.removeChild(transcript);
    this.transcripts.clear();
    this.plugin.releaseBook(this);
    const controller = this.plugin.controller;
    if (controller && !controller.isDisposed) await controller.flush();
  }

  focusBranch(id: string, anchor?: Anchor) { this.transcripts.get(id)?.focusMessage(anchor); }

  private updateProvider(busy: boolean) {
    const { provider, models, model, auth, connection } = this.plugin;
    const key = JSON.stringify([provider.id, models, model, auth.account, auth.saved, !!connection, busy]);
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
      actionButton(bar, t("signOut"), () => { void this.plugin.disconnect(); }).disabled = busy || !!connection;
      if (auth.account && models.length) bar.createEl("small", { text: t("planHint") });
    } else {
      bar.createSpan({ text: t("mock"), attr: { title: t("mockHint") } });
    }
    if (connection) {
      if (!auth.account) bar.createSpan({ text: t("browse") });
      actionButton(bar, t("cancelSignIn"), () => connection.abort());
    } else if (!models.length) {
      actionButton(bar, t("signIn"), () => { void this.plugin.connect(); }).disabled = busy;
      if (auth.saved && !auth.account) {
        actionButton(bar, t("differentAccount"), () => { void this.plugin.connect(true); }).disabled = busy;
      }
    }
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
    if (!controller) return;
    const activation = controller.chat.ui.activation;
    const visible = visiblePages(activation, this.narrow);
    const stackKey = JSON.stringify([activation, this.narrow, controller.graphVersion]);
    if (stackKey !== this.stackKey) {
      this.stackKey = stackKey;
      const oldLeft = this.stack.scrollLeft;
      this.stack.empty();
      for (const id of activation.slice(0, activation.length - visible.length)) {
        const branch = controller.branch(id);
        if (!branch) continue;
        const button = actionButton(this.stack, branch.title, () => {
          controller.activate(branch);
          this.focusBranch(branch.id);
        });
        button.title = branch.title;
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
