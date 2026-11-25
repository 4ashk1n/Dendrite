import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { newChat, parseChat, record } from "./domain.ts";
import type { Chat } from "./domain.ts";

export function folderParts(folder: string): string[] {
  const parts = folder.trim().split("/");
  if (parts.some(part => !part.trim() || part !== part.trim() || /[<>:"|?*\\]/u.test(part)
    || [...part].some(char => char.charCodeAt(0) < 32) || /[. ]$/u.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)
    || part.toLowerCase() === ".obsidian")) {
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

  constructor(private readonly vault: string, folder: string) {
    this.parts = folderParts(folder);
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

  async load(): Promise<Chat> {
    await this.pending;
    const dir = await this.directory(false);
    if (!dir) return newChat();
    const path = join(dir, "chat.json");
    const info = await stat(path);
    if (!info) return newChat();
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Unsafe storage file");
    const chat = parseChat(await readFile(path, "utf8"));
    let changed = false;
    for (const { assistant } of chat.branch.turns) {
      if (assistant.status !== "streaming") continue;
      assistant.status = "interrupted";
      changed = true;
    }
    if (changed) await this.save(chat);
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
    });
    this.pending = write.catch(() => undefined);
    return write;
  }
}
