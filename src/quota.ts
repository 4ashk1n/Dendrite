import type { Provider } from "./provider.ts";
import type { QuotaSnapshot } from "./usage.ts";

export class QuotaMonitor {
  snapshot: QuotaSnapshot = { state: "unsupported" };
  private operation?: AbortController;
  private key = "";
  private refreshAt = 0;

  constructor(private readonly changed: () => void, private readonly now = Date.now) {}

  async refresh(provider: Provider, online: boolean, authorized: boolean) {
    const supported = provider.id !== "mock" && provider.capabilities().quota && !!provider.getQuota;
    const blocked = !supported ? "unsupported" : !online ? "offline"
      : !authorized ? "unauthorized" : undefined;
    const key = provider.id + ":" + (blocked ?? "available");
    if (this.key === key && this.now() < this.refreshAt) return;
    this.key = key;
    this.refreshAt = this.now() + 60_000;
    this.operation?.abort();
    if (blocked) {
      this.operation = undefined;
      if (this.snapshot.state !== blocked) {
        this.snapshot = { state: blocked };
        this.changed();
      }
      return;
    }
    const operation = this.operation = new AbortController();
    const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(7_000)]);
    this.snapshot = { state: "loading" };
    this.changed();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => {
        const reason: unknown = signal.reason;
        reject(reason instanceof Error ? reason : new DOMException("Operation aborted", "AbortError"));
      };
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const snapshot = await Promise.race([provider.getQuota!(signal), cancelled]);
      if (this.operation === operation) this.snapshot = snapshot;
    } catch {
      if (this.operation === operation) this.snapshot = { state: "error" };
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.operation === operation) {
        this.operation = undefined;
        this.changed();
      }
    }
  }

  dispose() {
    const operation = this.operation;
    this.operation = undefined;
    operation?.abort();
  }
}
