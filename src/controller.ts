import { randomUUID } from "node:crypto";
import type { Chat, ErrorCode, Turn } from "./domain.ts";
import { ProviderError } from "./provider.ts";
import type { Provider, Request, StreamEvent } from "./provider.ts";

export class ChatController {
  private listeners = new Set<() => void>();
  private active?: AbortController;
  private pendingSave?: ReturnType<typeof setTimeout>;
  private disposed = false;
  saveFailed = false;

  constructor(
    readonly chat: Chat,
    private readonly store: { save(chat: Chat): Promise<void> },
    private readonly timeoutMs = 120_000,
  ) {}

  get busy() { return !!this.active; }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  setDraft(draft: string) {
    if (this.disposed || this.chat.draft === draft) return;
    this.chat.draft = draft;
    this.scheduleSave();
    this.notify();
  }

  private scheduleSave() {
    this.pendingSave ??= setTimeout(() => { void this.flush(); }, 200);
  }

  async flush(): Promise<boolean> {
    clearTimeout(this.pendingSave);
    this.pendingSave = undefined;
    try {
      await this.store.save(this.chat);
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

  cancel() {
    this.active?.abort("cancelled");
  }

  dispose() {
    this.disposed = true;
    this.listeners.clear();
    this.active?.abort("interrupted");
    if (this.pendingSave && !this.active) void this.flush();
  }

  async send(provider: Provider, model: string, retry?: Turn) {
    if (this.busy || this.disposed) return;
    const original = retry && this.chat.branch.turns.includes(retry) && retry.assistant.status !== "complete"
      ? retry : undefined;
    if (retry && !original) return;
    const content = (original?.user.content ?? this.chat.draft).trim();
    if (!content || !model) return;
    const messages: Request["messages"] = this.chat.branch.turns.filter(turn => turn.assistant.status === "complete")
      .flatMap(turn => [
        { role: "user" as const, content: turn.user.content },
        { role: "assistant" as const, content: turn.assistant.content },
      ]);
    messages.push({ role: "user", content });
    const started = Date.now();
    const requestId = randomUUID();
    const turn: Turn = {
      user: { id: randomUUID(), role: "user", content, createdAt: started },
      assistant: { id: randomUUID(), role: "assistant", content: "", createdAt: started,
        status: "streaming", requestId, provider: provider.id, model },
    };
    const active = new AbortController();
    const answer = turn.assistant;
    this.active = active;
    this.chat.branch.turns.push(turn);
    if (!original) this.chat.draft = "";
    this.notify();
    let iterator: AsyncIterator<StreamEvent> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      if (!(await this.flush())) throw new ProviderError("storageWrite");
      active.signal.throwIfAborted();
      timeout = setTimeout(() => active.abort("timeout"), this.timeoutMs);
      const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(active.signal.reason);
        active.signal.addEventListener("abort", abort, { once: true });
      });
      iterator = provider.stream({ requestId, model, mode: "chat", messages }, active.signal)[Symbol.asyncIterator]();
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
        if (event.type === "usage") answer.usage = event.usage;
        if (event.type === "delta") answer.content += event.text;
        this.scheduleSave();
        this.notify();
      }
    } catch (error) {
      const reason = active.signal.reason;
      if (reason === "cancelled" || reason === "interrupted") {
        answer.status = reason;
      } else {
        answer.status = "error";
        const code: ErrorCode = reason === "timeout" ? "timeout" : error instanceof ProviderError ? error.code : "provider";
        answer.error = code;
      }
    } finally {
      clearTimeout(timeout);
      if (abort) active.signal.removeEventListener("abort", abort);
      active.abort();
      if (iterator?.return) void Promise.resolve().then(() => iterator?.return?.()).catch(() => undefined);
      await this.flush();
      this.active = undefined;
      this.notify();
    }
    return turn;
  }
}
