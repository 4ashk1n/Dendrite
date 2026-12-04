import { randomUUID } from "node:crypto";
import * as controllerTimers from "node:timers";
import { forkBranch, mergeSnapshot, resolveMessages } from "./branches.ts";
import { contextDocumentPath, defaultContext, contextLimits, documentSourceId, inside, maxDocuments, scopedPath } from "./context-types.ts";
import type { ContextSettings, Summary } from "./context-types.ts";
import type { Branch, Camera, Chat, ContextDocument, ErrorCode, NodeLayout, Point, Scroll, Turn } from "./domain.ts";
import { movedPath } from "./memory.ts";
import type { MemorySuggestion } from "./memory.ts";
import { estimate } from "./context.ts";
import { codexCanWrite, ProviderError } from "./provider.ts";
import type { Provider, Request, StreamEvent } from "./provider.ts";
import { estimateInput } from "./usage.ts";
import type { UsageEvent } from "./usage.ts";

export const defaultGenerationMinutes = 10;
export const validGenerationMinutes = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 60;

export class ChatController {
  private listeners = new Set<() => void>();
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private pendingSave?: ReturnType<typeof controllerTimers.setTimeout>;
  private lastWrite?: Promise<void>;
  private disposed = false;
  saveFailed = false;
  graphVersion = 0;
  usageVersion = 0;

  constructor(
    readonly chat: Chat,
    private readonly store: { save(chat: Chat): Promise<void> },
    public timeoutMs = defaultGenerationMinutes * 60_000,
    private readonly globalLimit = 2,
  ) {}

  get busy() { return this.active.size > 0; }
  get isDisposed() { return this.disposed; }
  get hasCapacity() { return !this.disposed && this.active.size < this.globalLimit; }
  get root() { return this.branch(this.chat.conversation.rootBranchId)!; }
  get selected() { return this.branch(this.chat.ui.activation.at(-1) ?? "") ?? this.root; }

  branch(id: string) { return this.chat.branches.find(branch => branch.id === id); }
  isBusy(branch: Branch) { return this.active.has(branch.id); }
  canStart(branch: Branch) {
    return this.hasCapacity && !branch.archived && !this.isBusy(branch);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  addAuxiliaryUsage(event: UsageEvent) {
    if (this.hasRequest(event.requestId)) return false;
    const events = this.chat.auxiliaryUsage ??= [];
    events.push(event);
    this.usageChanged();
    return true;
  }

  private hasRequest(id: string) {
    return this.chat.auxiliaryUsage?.some(item => item.requestId === id)
      || this.chat.branches.some(branch => branch.turns.some(turn => turn.assistant.requestId === id));
  }

  finishAuxiliaryUsage(event: UsageEvent, dispatched: boolean) {
    if (!dispatched) this.chat.auxiliaryUsage = this.chat.auxiliaryUsage?.filter(item => item !== event);
    this.usageChanged();
    return this.flush();
  }

  private usageChanged() {
    this.usageVersion++;
    this.scheduleSave();
    this.notify();
  }

  setDraft(draft: string, branch = this.root) {
    if (this.disposed || branch.archived || branch.draft === draft) return;
    branch.draft = draft;
    this.scheduleSave();
    this.notify();
  }

  setContext(branch: Branch, context: ContextSettings) {
    if (this.disposed || branch.archived) return;
    const pinsChanged = JSON.stringify(branch.context?.pins ?? []) !== JSON.stringify(context.pins)
      || context.pins.some(pin => !!pin.memoryId) &&
        (branch.context?.mode !== context.mode || JSON.stringify(branch.context?.excluded) !== JSON.stringify(context.excluded));
    branch.context = context;
    if (pinsChanged) this.graphChanged();
    else { this.scheduleSave(); this.notify(); }
  }

  setMemoryPin(branch: Branch, note: { id: string; path: string }, attached: boolean) {
    if (this.disposed || branch.archived || !this.chat.branches.includes(branch)) return;
    const settings = branch.context ?? defaultContext;
    const pins = settings.pins.filter(pin => pin.memoryId !== note.id && pin.path !== note.path);
    if (attached && pins.length >= contextLimits.pins) throw new Error("Too many pins");
    if (attached) pins.push({ path: note.path, memoryId: note.id });
    if (JSON.stringify(pins) === JSON.stringify(settings.pins)) return;
    branch.context = { ...settings, pins, excluded: settings.excluded.filter(id => id !== "memory:" + note.id) };
    this.graphChanged();
  }

  setMemoryPosition(id: string, position: Point) {
    if (this.disposed) return;
    (this.chat.ui.memoryNodes ??= {})[id] = position;
    this.graphChanged();
  }

  setProject(id?: string) {
    if (this.disposed || this.chat.conversation.projectId === id) return;
    this.chat.conversation.projectId = id;
    this.scheduleSave();
    this.notify();
  }

  setSummary(branch: Branch, summary?: Summary) {
    if (this.disposed || branch.archived) return;
    branch.summary = summary;
    this.scheduleSave();
    this.notify();
  }

  noteRenamed(oldPath: string, path: string) {
    let updated = false;
    for (const branch of this.chat.branches) {
      const settings = branch.context;
      if (!settings) continue;
      const pins = settings.pins.map(pin => {
        const moved = movedPath(pin.path, oldPath, path);
        return moved !== pin.path && scopedPath(moved) ? { ...pin, path: moved } : pin;
      });
      const excluded = settings.excluded.map(id => {
        if (!id.startsWith("note:")) return id;
        const moved = "note:" + movedPath(id.slice(5), oldPath, path);
        return scopedPath(moved.slice(5)) ? moved : id;
      });
      if (pins.some((pin, index) => pin !== settings.pins[index])
        || excluded.some((id, index) => id !== settings.excluded[index])) {
        branch.context = { ...settings, pins, excluded };
        updated = true;
      }
    }
    if (updated) {
      this.scheduleSave();
      this.notify();
    }
  }

  activate(branch: Branch) {
    if (this.disposed || this.selected === branch) return;
    this.chat.ui.activation = this.chat.ui.activation.filter(id => id !== branch.id).concat(branch.id);
    this.notify();
    return this.flush();
  }

  closeTab(branch: Branch) {
    const tabs = this.chat.ui.activation.filter(id => id !== branch.id);
    if (tabs.length === this.chat.ui.activation.length) return;
    this.chat.ui.activation = tabs.length ? tabs : [this.root.id];
    this.scheduleSave();
    this.notify();
  }

  fork(parent: Branch, messageId: string, options?: Parameters<typeof forkBranch>[3]) {
    if (this.disposed) throw new Error("Chat controller closed");
    const branch = forkBranch(this.chat, parent, messageId, options);
    this.graphVersion++;
    void this.activate(branch);
    return branch;
  }

  rename(branch: Branch, title: string) {
    const normalized = title.trim().replace(/\s+/gu, " ").slice(0, 100);
    if (!normalized || normalized === branch.title) return;
    branch.title = normalized;
    this.graphChanged();
  }

  archive(branch: Branch, archived: boolean) {
    if (branch === this.root || branch.archived === archived) return;
    branch.archived = archived;
    if (archived) {
      const wasSelected = this.selected === branch;
      const activation = this.chat.ui.activation.filter(id => id !== branch.id);
      if (wasSelected) {
        const parent = this.branch(branch.parentId ?? "");
        const fallback = parent && !parent.archived ? parent : this.root;
        if (!activation.length) activation.push(fallback.id);
      }
      this.chat.ui.activation = activation;
    }
    this.graphChanged();
    if (!archived) void this.activate(branch);
  }

  merge(target: Branch, source: Branch, messageId: string, snapshot: string, mode?: "path", nextTurn = false) {
    const merge = mergeSnapshot(this.chat, target, source, messageId, snapshot, mode, nextTurn);
    this.graphChanged();
    return merge;
  }

  setContextLink(branch: Branch, link: string, attached: boolean) {
    if (this.disposed || branch.archived || !this.chat.branches.includes(branch)) return;
    if (link === "parent") {
      if (!branch.parentId) return;
      branch.detachedParent = !attached || undefined;
    } else {
      const merge = branch.merges.find(item => item.id === link);
      if (!merge) return;
      merge.detached = !attached || undefined;
    }
    this.graphChanged();
  }

  setScroll(branch: Branch, scroll?: Scroll) {
    if (this.disposed) return;
    const old = this.chat.ui.scroll[branch.id];
    if (old?.messageId === scroll?.messageId && old?.offset === scroll?.offset && old?.top === scroll?.top) return;
    if (scroll) this.chat.ui.scroll[branch.id] = scroll;
    else delete this.chat.ui.scroll[branch.id];
    this.scheduleSave();
  }

  setNode(branch: Branch, layout: NodeLayout) {
    this.chat.ui.nodes[branch.id] = layout;
    this.graphChanged();
  }

  addDocument(path: string, position: Point, vaultNote?: true, summaryOf?: string) {
    if (this.disposed || !contextDocumentPath(path)) throw new Error("Invalid document path");
    const documents = this.chat.ui.documents ??= [];
    const existing = documents.find(document => document.path === path);
    if (existing) return existing;
    if (documents.length >= maxDocuments) throw new Error("Too many document nodes");
    if (summaryOf && (!/\.md$/iu.test(path) || !documents.some(document => document.id === summaryOf && !document.summaryOf)
      || documents.some(document => document.summaryOf === summaryOf))) throw new Error("Invalid document summary");
    const node = { id: randomUUID(), path, ...position, ...(vaultNote ? { vaultNote } : {}), ...(summaryOf ? { summaryOf } : {}) };
    documents.push(node);
    this.graphChanged();
    return node;
  }

  setDocumentPosition(document: ContextDocument, position: Point) {
    if (this.disposed || !this.chat.ui.documents?.includes(document)) return;
    Object.assign(document, position);
    this.graphChanged();
  }

  setDocumentLink(branch: Branch, id: string, attached: boolean) {
    if (this.disposed || branch.archived || !this.chat.branches.includes(branch)
      || !this.chat.ui.documents?.some(document => document.id === id)) return;
    const links = branch.documents ?? [];
    if (attached === links.includes(id)) return;
    if (attached && links.length >= contextLimits.pins) throw new Error("Too many document links");
    branch.documents = attached ? [...links, id] : links.filter(link => link !== id);
    this.graphChanged();
  }

  useDocumentSummary(branch: Branch, original: ContextDocument, summary: ContextDocument) {
    if (this.disposed || branch.archived || !this.chat.branches.includes(branch) || summary.summaryOf !== original.id
      || !this.chat.ui.documents?.includes(summary)) return;
    const links = branch.documents ?? [];
    if (!links.includes(original.id)) { this.setDocumentLink(branch, summary.id, true); return; }
    branch.documents = [...new Set(links.map(id => id === original.id ? summary.id : id))];
    if (branch.context) branch.context.excluded = branch.context.excluded.filter(id => id !== documentSourceId(original.id));
    this.graphChanged();
  }

  removeDocument(document: ContextDocument) {
    if (this.disposed || !this.chat.ui.documents?.includes(document)) return;
    this.chat.ui.documents = this.chat.ui.documents.filter(item => item !== document);
    for (const item of this.chat.ui.documents) if (item.summaryOf === document.id) delete item.summaryOf;
    for (const branch of this.chat.branches) {
      branch.documents = branch.documents?.filter(id => id !== document.id);
      if (branch.context?.excluded.includes(documentSourceId(document.id))) {
        branch.context.excluded = branch.context.excluded.filter(id => id !== documentSourceId(document.id));
      }
    }
    this.graphChanged();
  }

  documentRenamed(oldPath: string, path: string, folder: string) {
    if (this.disposed) return;
    const documents = this.chat.ui.documents ?? [];
    const occupied = new Set(documents.map(document => document.path));
    let changed = false;
    for (const document of documents) {
      const moved = movedPath(document.path, oldPath, path);
      if (moved !== document.path && (document.vaultNote ? /\.md$/iu.test(moved) : inside(moved, folder)) && contextDocumentPath(moved) && !occupied.has(moved)) {
        occupied.delete(document.path);
        document.path = moved;
        occupied.add(moved);
        changed = true;
      }
    }
    if (changed) this.graphChanged();
  }

  moveGraph(branch: Branch | undefined, position: NodeLayout | undefined, messages: Record<string, Point>) {
    if (this.disposed) return;
    if (branch && position) this.chat.ui.nodes[branch.id] = position;
    Object.assign(this.chat.ui.messageNodes ??= {}, messages);
    this.graphChanged();
  }

  setMessageNode(id: string, position: Point) {
    if (this.disposed) return;
    (this.chat.ui.messageNodes ??= {})[id] = position;
    this.graphChanged();
  }

  hideRootOnGraph(hidden: boolean) {
    if (this.disposed) return;
    this.chat.ui.hideRootOnGraph = hidden || undefined;
    this.graphChanged();
  }

  setCamera(camera: Camera) {
    this.chat.ui.camera = camera;
    this.scheduleSave();
  }

  private graphChanged() {
    this.graphVersion++;
    this.scheduleSave();
    this.notify();
  }

  private scheduleSave() {
    this.pendingSave ??= controllerTimers.setTimeout(() => { void this.flush(); }, 200);
  }

  async flush(): Promise<boolean> {
    controllerTimers.clearTimeout(this.pendingSave);
    this.pendingSave = undefined;
    try {
      const write = this.lastWrite = this.store.save(this.chat);
      await write;
      if (this.saveFailed) {
        this.saveFailed = false;
        this.notify();
      }
      return true;
    } catch {
      this.saveFailed = true;
      this.notify();
      return false;
    }
  }

  cancel(branch = this.root) {
    this.active.get(branch.id)?.abort.abort("cancelled");
  }

  async dispose() {
    this.disposed = true;
    this.listeners.clear();
    const runs = [...this.active.values()];
    for (const run of runs) run.abort.abort("interrupted");
    if (runs.length) await Promise.all(runs.map(run => run.done));
    if (this.pendingSave) await this.flush();
    await this.lastWrite?.catch(() => undefined);
  }

  async send(provider: Provider, model: string, retry?: Turn, branch = this.root, prepared?: Request,
    onProjectMemory?: (suggestion: MemorySuggestion) => void, position?: Point) {
    if (!this.canStart(branch)) return;
    const original = retry && branch.turns.includes(retry) && retry.assistant.status !== "complete"
      ? retry : undefined;
    if (retry && !original) return;
    const content = (original?.user.content ?? branch.draft).trim();
    if (!content || !model) return;
    if (prepared && (prepared.messages.at(-1)?.content !== content || prepared.model !== model
      || this.hasRequest(prepared.requestId))) return;
    const messages = prepared?.messages ?? [...resolveMessages(this.chat, branch), { role: "user" as const, content }];
    const started = Date.now();
    const requestId = prepared?.requestId ?? randomUUID();
    const request = prepared ?? { requestId, model, mode: "chat", messages } satisfies Request;
    const turn: Turn = {
      user: { id: randomUUID(), role: "user", content, createdAt: started,
        ...(branch.forkKind === "revision" && !branch.turns.length ? { revisionOf: branch.anchor?.messageId } : {}) },
      assistant: { id: randomUUID(), role: "assistant", content: "", createdAt: started,
        status: "streaming", requestId, provider: provider.id, model, usageAttempt: { dispatched: false } },
    };
    const active = new AbortController();
    let settled!: () => void;
    const done = new Promise<void>(resolve => { settled = resolve; });
    const answer = turn.assistant;
    this.active.set(branch.id, { abort: active, done });
    branch.turns.push(turn);
    if (position) (this.chat.ui.messageNodes ??= {})[turn.user.id] = position;
    this.graphVersion++;
    if (!original) branch.draft = "";
    this.notify();
    let memory: MemorySuggestion | undefined;
    let iterator: AsyncIterator<StreamEvent> | undefined;
    const timeoutMs = this.timeoutMs;
    let timeout: ReturnType<typeof controllerTimers.setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      if (!(await this.flush())) throw new ProviderError("storageWrite");
      active.signal.throwIfAborted();
      if (timeoutMs > 0) timeout = controllerTimers.setTimeout(() => active.abort("timeout"), timeoutMs);
      const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(new DOMException("Generation aborted", "AbortError"));
        active.signal.addEventListener("abort", abort, { once: true });
      });
      answer.usageAttempt = { dispatched: true, estimate: { input: estimateInput(request) } };
      this.usageChanged();
      iterator = provider.stream(request, active.signal)[Symbol.asyncIterator]();
      while (true) {
        const result = await Promise.race([iterator.next(), aborted]);
        active.signal.throwIfAborted();
        if (result.done) throw new ProviderError("provider");
        const event = result.value;
        if (event.type === "error") throw new ProviderError(event.code);
        if (event.type === "complete") {
          answer.status = "complete";
          break;
        }
        if (event.type === "project-memory") {
          if (provider.id === "codex" && !request.purpose && request.autoProjectMemory && codexCanWrite(request.permission)) memory = event.suggestion;
          continue;
        }
        if (event.type === "usage") answer.usage = event.usage;
        if (event.type === "delta") answer.content += event.text;
        this.scheduleSave();
        this.notify();
      }
    } catch (error) {
      const reason: unknown = active.signal.reason;
      if (reason === "cancelled" || reason === "interrupted") {
        answer.status = reason;
      } else {
        answer.status = "error";
        const code: ErrorCode = reason === "timeout" ? "timeout" : error instanceof ProviderError ? error.code : "provider";
        answer.error = code;
      }
    } finally {
      controllerTimers.clearTimeout(timeout);
      if (abort) active.signal.removeEventListener("abort", abort);
      active.abort();
      if (iterator?.return) void Promise.resolve().then(() => iterator?.return?.()).catch(() => undefined);
      if (answer.usageAttempt?.estimate && answer.content) answer.usageAttempt.estimate.output = estimate(answer.content);
      const saved = await this.flush();
      this.active.delete(branch.id);
      this.graphVersion++;
      this.usageVersion++;
      settled();
      this.notify();
      if (saved && answer.status === "complete" && memory) onProjectMemory?.(memory);
    }
    return turn;
  }
}
