import { shell } from "electron";
import { FileSystemAdapter, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import type { App, WorkspaceLeaf } from "obsidian";
import { ChatController } from "./controller.ts";
import { record } from "./domain.ts";
import type { Turn } from "./domain.ts";
import { t } from "./i18n.ts";
import { ChatGptProvider } from "./chatgpt.ts";
import { ChatGptAuth } from "./oauth.ts";
import { MockProvider, ProviderError } from "./provider.ts";
import type { Model, Provider } from "./provider.ts";
import { ChatStore, folderParts } from "./storage.ts";
import { ChatView, viewType } from "./view.ts";

export default class Dendrite extends Plugin {
  folder = "Dendrite";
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

  get provider(): Provider { return this.liveSelected ? this.live : this.mock; }
  get canSend() { return !this.connection && (!this.liveSelected || (!!this.auth.account && this.models.length > 0)); }

  async onload() {
    const { folder } = record(await this.loadData());
    if (typeof folder === "string") this.folder = folder;
    this.auth = new ChatGptAuth({
      get: key => this.app.loadLocalStorage("dendrite-" + key),
      set: (key, value) => this.app.saveLocalStorage("dendrite-" + key, value),
    }, url => shell.openExternal(url));
    this.registerView(viewType, leaf => new ChatView(leaf, this));
    this.addCommand({ id: "open-chat", name: t("name"), callback: () => { void this.openChat(); } });
    this.addRibbonIcon("message-square", t("name"), () => { void this.openChat(); });
    this.addSettingTab(new HistorySettings(this.app, this));
    try {
      const adapter = this.app.vault.adapter;
      if (!(adapter instanceof FileSystemAdapter)) throw new Error("Desktop vault required");
      const store = new ChatStore(adapter.getBasePath(), this.folder);
      const chat = await store.load();
      if (this.unloaded) return;
      this.controller = new ChatController(chat, store);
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

  private async openChat() {
    const workspace = this.app.workspace;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(viewType)[0] ?? null;
    try {
      if (!leaf) {
        leaf = workspace.getRightLeaf(false);
        if (!leaf) return;
        await leaf.setViewState({ type: viewType, active: true });
      }
      await workspace.revealLeaf(leaf);
    } catch {
      new Notice(t("storageRead"));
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

  async send(retry?: Turn) {
    if (!this.canSend) return;
    const provider = this.provider;
    const turn = await this.controller?.send(provider, provider.id === "mock" ? "mock" : this.model, retry);
    if (turn?.assistant.error === "auth" || turn?.assistant.error === "consent") {
      this.models = [];
      this.notify();
    }
  }

  async saveFolder(folder: string) {
    try {
      folderParts(folder);
    } catch {
      new Notice(t("folderInvalid"));
      return;
    }
    try {
      await this.saveData({ folder: folder.trim() });
      this.folder = folder.trim();
      new Notice(t("folderSaved"));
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
    new Setting(this.containerEl)
      .setName(t("folder"))
      .setDesc(t("folderHint"))
      .addText(input => input.setValue(folder).onChange(value => { folder = value; }))
      .addButton(button => button.setButtonText(t("saveFolder"))
        .onClick(() => { void this.plugin.saveFolder(folder); }));
  }
}
