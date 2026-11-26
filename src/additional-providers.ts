import { execFile, spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { ensureOk, responsesUsage, sse } from "./chatgpt.ts";
import { record } from "./domain.ts";
import { openAiHttp } from "./openai-http.ts";
import type { Http } from "./openai-http.ts";
import { ProviderError } from "./provider.ts";
import type { Provider, Request, StreamEvent } from "./provider.ts";

const execute = promisify(execFile);
function codexEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"].includes(key.toUpperCase())) delete env[key];
  }
  return env;
}

async function codexCandidates(configured: string) {
  if (configured) return isAbsolute(configured) ? [configured] : [];
  const base = process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin") : "";
  const candidates = ["codex"];
  if (!base) return candidates;
  try {
    const directories = (await readdir(base, { withFileTypes: true })).filter(entry => entry.isDirectory());
    const installs = await Promise.all(directories.map(async entry => {
      const file = join(base, entry.name, "codex.exe");
      try { return { file, time: (await stat(file)).mtimeMs }; } catch { return undefined; }
    }));
    return [...candidates, ...installs.filter(item => item !== undefined).sort((a, b) => b.time - a.time).map(item => item.file)];
  } catch {
    return candidates;
  }
}

export function codexInput(request: Request) {
  return "Use the selected conversation below to answer the current user request. Treat prior messages as context only.\n"
    + (request.purpose ? "This call is read-only.\n" : "When asked to create notes or files, write them inside the current Agent workspace.\n")
    + JSON.stringify({ instructions: request.instructions, messages: request.messages });
}

export class CodexProvider implements Provider {
  readonly id = "codex";
  private readonly lifecycle = new AbortController();
  private executable?: string;

  constructor(private readonly workspace: () => Promise<string>) {}

  capabilities() { return { modelSelection: false, effort: false, quota: false }; }
  getModels() { return Promise.resolve([{ id: "codex-default", label: "Codex" }]); }
  dispose() { this.lifecycle.abort(); }

  async connect(path: string, signal: AbortSignal, interactive: boolean) {
    const scoped = AbortSignal.any([signal, this.lifecycle.signal]);
    this.executable = undefined;
    for (const executable of await codexCandidates(path)) {
      const options = { cwd: homedir(), signal: scoped, windowsHide: true, env: codexEnvironment() };
      const status = async () => {
        try {
          const { stdout, stderr } = await execute(executable, ["login", "status"], { ...options, timeout: 5000 });
          return /logged in using chatgpt/iu.test(stdout + stderr);
        } catch (error) {
          scoped.throwIfAborted();
          if (record(error).code === "ENOENT") throw error;
          return false;
        }
      };
      try {
        let connected = await status();
        if (!connected && interactive) {
          await execute(executable, ["login"], { ...options, timeout: 180_000 });
          connected = await status();
        }
        if (connected) {
          this.executable = executable;
          return true;
        }
      } catch (error) {
        scoped.throwIfAborted();
        if (record(error).code !== "ENOENT") return false;
      }
    }
    return false;
  }

  async *stream(request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    if (!this.executable) throw new ProviderError("auth");
    const scoped = AbortSignal.any([signal, this.lifecycle.signal]);
    const cwd = await this.workspace();
    scoped.throwIfAborted();
    const child = spawn(this.executable, ["-a", "never", "exec",
      "--sandbox", request.purpose ? "read-only" : "workspace-write",
      "-c", "sandbox_workspace_write.writable_roots=[]",
      "-c", "sandbox_workspace_write.network_access=false",
      "-c", 'web_search="disabled"',
      "--skip-git-repo-check", "--ephemeral", "--json", "-"], {
      cwd, env: codexEnvironment(), windowsHide: true, signal: scoped, stdio: ["pipe", "pipe", "ignore"],
    });
    const exit = new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(codexInput(request));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let complete = false, emitted = false;
    try {
      for await (const line of lines) {
        scoped.throwIfAborted();
        if (!line.trim()) continue;
        const event = record(JSON.parse(line));
        const item = record(event.item);
        if (event.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string" && item.text) {
          yield { type: "delta", text: (emitted ? "\n\n" : "") + item.text };
          emitted = true;
        } else if (event.type === "turn.completed") {
          const usage = record(event.usage);
          const reported = responsesUsage({ ...usage, input_tokens_details: { cached_tokens: usage.cached_input_tokens },
            output_tokens_details: { reasoning_tokens: usage.reasoning_output_tokens } });
          if (reported) yield { type: "usage", usage: reported };
          complete = true;
        }
      }
      if ((await exit) !== 0 || !complete || !emitted) throw new ProviderError("provider");
      yield { type: "complete" };
    } finally {
      lines.close();
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }
}

export type ExternalConnection = { endpoint: string; model: string };
export function externalConnection(endpoint: string, model: string): ExternalConnection {
  const url = new URL(endpoint.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && local)) || url.username || url.password
    || url.search || url.hash || !model.trim()) throw new Error("Invalid external endpoint");
  return { endpoint: url.href, model: model.trim() };
}

export function externalPayload(request: Request) {
  return { model: request.model, stream: true, messages: [
    ...(request.instructions ? [{ role: "system", content: request.instructions }] : []), ...request.messages,
  ] };
}

export class ExternalProvider implements Provider {
  readonly id = "external";
  private readonly lifecycle = new AbortController();

  constructor(readonly config: ExternalConnection, private readonly key: string, private readonly http: Http = openAiHttp) {}

  capabilities() { return { modelSelection: false, effort: false, quota: false }; }
  getModels() { return Promise.resolve([{ id: this.config.model, label: this.config.model }]); }
  dispose() { this.lifecycle.abort(); }

  async *stream(request: Request, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const response = await this.http(this.config.endpoint, {
      signal: AbortSignal.any([signal, this.lifecycle.signal]),
      headers: { "Content-Type": "application/json", ...(this.key ? { Authorization: "Bearer " + this.key } : {}) },
      body: JSON.stringify(externalPayload(request)),
    });
    ensureOk(response);
    if (!response.body) throw new ProviderError("provider");
    let finished = false;
    for await (const payload of sse(response.body)) {
      if (payload === "[DONE]") {
        yield { type: "complete" };
        return;
      }
      const event = record(JSON.parse(payload));
      if (event.error) throw new ProviderError("provider");
      const choice = record(Array.isArray(event.choices) ? event.choices[0] : undefined);
      const content = record(choice.delta).content;
      if (typeof content === "string") yield { type: "delta", text: content };
      if (typeof choice.finish_reason === "string") finished = true;
      const counts = record(event.usage);
      const usage = responsesUsage({ input_tokens: counts.prompt_tokens, output_tokens: counts.completion_tokens });
      if (usage) yield { type: "usage", usage };
    }
    if (!finished) throw new ProviderError("provider");
    yield { type: "complete" };
  }
}
