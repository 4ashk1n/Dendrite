import { shell } from "electron";
import { FileSystemAdapter, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import type { App, WorkspaceLeaf } from "obsidian";
import { ChatController } from "./controller.ts";
import { record } from "./domain.ts";
import type { Anchor, Branch, Turn } from "./domain.ts";
import { t } from "./i18n.ts";
import { ChatGptProvider } from "./chatgpt.ts";
import { ChatGptAuth } from "./oauth.ts";
import { MockProvider, ProviderError } from "./provider.ts";
import type { Model, Provider } from "./provider.ts";
import { ChatStore, folderParts } from "./storage.ts";
import { ChatView, viewType } from "./view.ts";
import { GraphView, graphViewType } from "./graph-view.ts";
import { canvasProjection } from "./graph.ts";

export default class Dendrite extends Plugin {
  folder = "Dendrite";
  concurrency = 2;
  controller?: ChatController;
  storageFailed = false;
  readonly mock = new MockProvider();
  readonly live: ChatGptProvider = new ChatGptProvider(signal => this.auth.accessToken(signal));
  auth!: ChatGptAuth;
  models: Model[] = [];
  model = "";
  connection?: AbortController;
  liveSelected = false;
  private readonly listeners = new Set<() => void>();
  private unloaded = false;
  private unsubscribeChat?: () => void;
  private book?: ChatView;
  private store?: ChatStore;

  get provider(): Provider { return this.liveSelected ? this.live : this.mock; }
  get canSend() { return !this.connection && (!this.liveSelected || (!!this.auth.account && this.models.length > 0)); }

  async onload() {
    const { folder, concurrency } = record(await this.loadData());
    if (typeof folder === "string") this.folder = folder;
    if (typeof concurrency === "number" && Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 8) {
      this.concurrency = concurrency;
    }
    this.auth = new ChatGptAuth({
      get: key => this.app.loadLocalStorage("dendrite-" + key),
      set: (key, value) => this.app.saveLocalStorage("dendrite-" + key, value),
    }, url => shell.openExternal(url));
    this.registerView(viewType, leaf => new ChatView(leaf, this));
    this.registerView(graphViewType, leaf => new GraphView(leaf, this));
    this.addCommand({ id: "open-chat", name: t("name"), callback: () => { void this.openChat(); } });
    this.addRibbonIcon("message-square", t("name"), () => { void this.openChat(); });
    this.addCommand({ id: "open-graph", name: t("graph"), callback: () => { void this.openGraph(); } });
    this.addSettingTab(new HistorySettings(this.app, this));
    try {
      const adapter = this.app.vault.adapter;
      if (!(adapter instanceof FileSystemAdapter)) throw new Error("Desktop vault required");
      const store = new ChatStore(adapter.getBasePath(), this.folder);
      const chat = await store.load();
      if (this.unloaded) return;
      this.store = store;
      this.controller = new ChatController(chat, store, undefined, this.concurrency);
      this.unsubscribeChat = this.controller.subscribe(() => this.notify());
    } catch {
      this.storageFailed = true;
    }
    this.notify();
  }

  onunload() {
    this.unloaded = true;
    this.unsubscribeChat?.();
    this.listeners.clear();
    this.controller?.dispose();
    this.connection?.abort();
    this.auth?.dispose();
    this.live.dispose();
    this.mock.dispose();
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  claimBook(view: ChatView) {
    if (this.book && this.book !== view) return false;
    this.book = view;
    return true;
  }

  releaseBook(view: ChatView) {
    if (this.book === view) this.book = undefined;
  }

  async openChat(branch?: Branch, anchor?: Anchor) {
    if (branch) await this.controller?.activate(branch);
    const view = await this.openView(viewType, this.book?.leaf);
    if (view?.view instanceof ChatView) {
      view.view.ensureBook();
      if (branch) view.view.focusBranch(branch.id, anchor);
    }
  }

  async openGraph() { await this.openView(graphViewType); }

  private async openView(type: string, primary?: WorkspaceLeaf) {
    const workspace = this.app.workspace;
    const leaf = primary ?? workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf("tab");
    try {
      if (leaf.getViewState().type !== type) await leaf.setViewState({ type, active: true });
      await workspace.revealLeaf(leaf);
      workspace.setActiveLeaf(leaf, { focus: true });
      return leaf;
    } catch {
      new Notice(t("storageRead"));
    }
  }

  async exportCanvas() {
    if (!this.controller || !this.store) return;
    try {
      const path = await this.store.exportCanvas(canvasProjection(this.controller.chat,
        { branch: t("branch"), merge: t("mergeEdge"), revision: t("revisionEdge") }));
      new Notice(t("canvasSaved") + " · " + path);
    } catch {
      new Notice(t("storageWrite"));
    }
  }

  async connect(different = false) {
    if (this.connection || this.controller?.busy) return;
    const operation = new AbortController();
    this.connection = operation;
    this.notify();
    try {
      await this.auth.signIn(operation.signal, different);
      this.liveSelected = true;
      const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(20_000)]);
      this.models = await this.live.getModels(signal);
      this.model = this.models[0].id;
    } catch (error) {
      if (!operation.signal.aborted) new Notice(t(error instanceof ProviderError ? error.code : "provider"));
    } finally {
      this.connection = undefined;
      this.notify();
    }
  }

  async disconnect() {
    if (this.connection || this.controller?.busy) return;
    const operation = new AbortController();
    this.connection = operation;
    this.models = [];
    this.liveSelected = false;
    this.notify();
    try {
      await this.auth.signOut(operation.signal);
    } catch {
      if (!operation.signal.aborted) new Notice(t("revocation"));
    } finally {
      this.connection = undefined;
      this.notify();
    }
  }

  async send(retry?: Turn, branch = this.controller?.selected) {
    if (!this.canSend || !branch) return;
    const provider = this.provider;
    const turn = await this.controller?.send(provider, provider.id === "mock" ? "mock" : this.model, retry, branch);
    if (turn?.assistant.error === "auth" || turn?.assistant.error === "consent") {
      this.models = [];
      this.notify();
    }
  }

  async saveSettings(folder: string, concurrency: number) {
    try {
      folderParts(folder);
    } catch {
      new Notice(t("folderInvalid"));
      return;
    }
    try {
      await this.saveData({ folder: folder.trim(), concurrency });
      this.folder = folder.trim();
      this.concurrency = concurrency;
      new Notice(t("settingsSaved"));
    } catch {
      new Notice(t("storageWrite"));
    }
  }
}

class HistorySettings extends PluginSettingTab {
  constructor(app: App, private readonly plugin: Dendrite) { super(app, plugin); }

  display() {
    this.containerEl.empty();
    let folder = this.plugin.folder;
    let concurrency = this.plugin.concurrency;
    new Setting(this.containerEl)
      .setName(t("folder"))
      .setDesc(t("folderHint"))
      .addText(input => input.setValue(folder).onChange(value => { folder = value; }));
    new Setting(this.containerEl).setName(t("concurrency")).setDesc(t("concurrencyHint"))
      .addDropdown(dropdown => {
        for (let count = 1; count <= 8; count++) dropdown.addOption(String(count), String(count));
        dropdown.setValue(String(concurrency)).onChange(value => { concurrency = Number(value); });
      });
    new Setting(this.containerEl).addButton(button => button.setButtonText(t("saveSettings"))
      .onClick(() => { void this.plugin.saveSettings(folder, concurrency); }));
  }
}
