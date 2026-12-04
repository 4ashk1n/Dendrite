import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { newChat, parseChat, record } from "./domain.ts";
import type { Chat } from "./domain.ts";
import { isConfigurationPath } from "./context-types.ts";

export function folderParts(folder: string, configDir?: string): string[] {
  const path = folder.trim();
  const parts = path.split("/");
  if (isConfigurationPath(path, configDir) || parts.some(part => !part.trim() || part !== part.trim() || /[<>:"|?*\\]/u.test(part)
    || [...part].some(char => char.charCodeAt(0) < 32) || /[. ]$/u.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))) {
    throw new Error("Invalid storage folder");
  }
  return parts;
}

async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (record(error).code !== "ENOENT") throw error;
  }
}

export class ChatStore {
  private pending: Promise<void> = Promise.resolve();
  private readonly parts: string[];

  constructor(private readonly vault: string, folder: string, private readonly configDir?: string) {
    this.parts = folderParts(folder, configDir);
  }

  private async directory(create: boolean): Promise<string | undefined> {
    let path = await realpath(this.vault);
    for (const part of this.parts) {
      path = join(path, part);
      let info = await stat(path);
      if (!info && create) {
        try {
          await mkdir(path);
        } catch (error) {
          if (record(error).code !== "EEXIST") throw error;
        }
        info = await stat(path);
      }
      if (!info) return;
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Unsafe storage directory");
    }
    return path;
  }

  get agentPath() { return [...this.parts, "Agent"].join("/"); }

  projectDirectory() { return realpath(this.vault); }

  agentDirectory() { return this.subdirectory("Agent"); }

  documentDirectory() { return this.subdirectory("Sources"); }

  private async subdirectory(name: "Agent" | "Sources"): Promise<string> {
    const nested = new ChatStore(this.vault, [...this.parts, name].join("/"), this.configDir);
    const path = await nested.directory(true);
    if (!path) throw new Error("Missing storage subdirectory");
    return path;
  }

  async load(): Promise<Chat> {
    await this.pending;
    const dir = await this.directory(false);
    if (!dir) return newChat();
    const path = join(dir, "chat.json");
    const info = await stat(path);
    if (!info) return newChat();
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Unsafe storage file");
    const raw = await readFile(path, "utf8");
    const chat = parseChat(raw);
    const migration = record(JSON.parse(raw)).schemaVersion === 1;
    if (migration) {
      const backup = join(dir, "chat.v1.json.bak");
      const existing = await stat(backup);
      if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error("Unsafe migration backup");
      if (!existing) await this.writeAtomic(dir, backup, raw);
    }
    let changed = false;
    for (const branch of chat.branches) {
      for (const { assistant } of branch.turns) {
        if (assistant.status !== "streaming") continue;
        assistant.status = "interrupted";
        changed = true;
      }
    }
    for (const event of chat.auxiliaryUsage ?? []) {
      if (event.status === "streaming") {
        event.status = "interrupted";
        changed = true;
      }
    }
    if (changed || migration) await this.save(chat);
    return chat;
  }

  save(chat: Chat): Promise<void> {
    const snapshot = JSON.stringify(chat, null, 2) + "\n";
    const write = this.pending.then(async () => {
      const directory = await this.directory(true);
      if (!directory) throw new Error("Missing storage directory");
      const path = join(directory, "chat.json");
      const existing = await stat(path);
      if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error("Unsafe storage file");
      await this.writeAtomic(directory, path, snapshot);
    });
    this.pending = write.catch(() => undefined);
    return write;
  }

  async exportCanvas(data: unknown): Promise<string> {
    const directory = await this.directory(true);
    if (!directory) throw new Error("Missing storage directory");
    const name = "Dendrite-" + randomUUID() + ".canvas";
    await this.writeAtomic(directory, join(directory, name), JSON.stringify(data, null, 2) + "\n");
    return [...this.parts, name].join("/");
  }

  private async writeAtomic(directory: string, path: string, snapshot: string) {
    const temporary = join(directory, ".chat-" + randomUUID() + ".tmp");
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(snapshot, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }
}
