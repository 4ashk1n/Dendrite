import { lstat, open, realpath, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { contextDocumentPath, contextLimits, documentSourceId, inside, isConfigurationPath } from "./context-types.ts";
import type { ContextSettings } from "./context-types.ts";
import type { ContextSource } from "./context.ts";
import { binaryExtensions, docxText, pdfText } from "./document-extract.ts";
import { record } from "./domain.ts";
import type { ContextDocument } from "./domain.ts";
import type { ChatStore } from "./storage.ts";

export const documentLimit = (path: string) => binaryExtensions.test(path) ? 16_777_216 : 1_048_576;

export const documentAccept = ".md,.txt,.csv,.tsv,.json,.yaml,.yml,.xml,.log,.pdf,.docx";

export class ContextDocuments {
  readonly folder: string;
  private readonly extracted = new Map<string, { stamp: string; text: Promise<string> }>();

  constructor(private readonly base: string, folder: string, private readonly store: ChatStore, private readonly configDir?: string) {
    this.folder = folder + "/Sources";
  }

  ensure() { return this.store.documentDirectory(); }
  accepts(path: string) { return this.validPath(path) && inside(path, this.folder); }

  acceptsDocument(document: ContextDocument) {
    return this.accepts(document.path) || document.vaultNote === true && this.isVaultNote(document.path);
  }

  isVaultNote(path: string) { return this.validPath(path) && /\.md$/iu.test(path); }

  async linkVaultNote(path: string) {
    if (!this.isVaultNote(path)) throw new Error("Expected a Markdown note");
    await this.checkedPath(path);
    return path;
  }

  async addFromVault(path: string) {
    if (!this.validPath(path)) throw new Error("Unsupported context file");
    if (this.accepts(path)) {
      await this.checkedPath(path);
      return path;
    }
    const content = await this.read(path, documentLimit(path));
    return this.import(path.split("/").at(-1)!, content);
  }

  async importFile(file: Pick<File, "name" | "size" | "arrayBuffer">) {
    if (file.size > documentLimit(file.name) || !contextDocumentPath(file.name)) throw new Error("Unsupported file");
    return this.import(file.name, new Uint8Array(await file.arrayBuffer()));
  }

  async import(name: string, bytes: Uint8Array) {
    const extension = extname(name);
    if (name.includes("/") || !extension || !contextDocumentPath("file" + extension)
      || bytes.byteLength > documentLimit(name)) throw new Error("Unsupported context file");
    if (extension.toLowerCase() === ".docx") docxText(bytes);
    else if (extension.toLowerCase() === ".pdf") {
      if (!Buffer.from(bytes.subarray(0, 1_024)).includes("%PDF-")) throw new Error("Invalid PDF");
    } else if (new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\0")) throw new Error("Expected text file");
    const base = name.slice(0, -extension.length).replace(/[<>:"|?*\\]/gu, "_").trim().slice(0, 100);
    const stem = base && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(base) ? base : "document";
    const directory = await this.ensure();
    for (let n = 1; n <= 1_000; n++) {
      const file = stem + (n === 1 ? "" : " (" + n + ")") + extension;
      const target = this.folder + "/" + file;
      if (!this.accepts(target)) throw new Error("Invalid context file name");
      try {
        await writeFile(join(directory, file), bytes, { flag: "wx" });
        return target;
      } catch (error) {
        if (record(error).code !== "EEXIST") throw error;
      }
    }
    throw new Error("Too many copies");
  }

  async sources(documents: ContextDocument[], settings: ContextSettings): Promise<ContextSource[]> {
    const list: ContextSource[] = [];
    const reads = settings.mode !== "isolated" && settings.mode !== "minimal";
    const excluded = new Set(settings.excluded);
    for (const document of documents) {
      const source: ContextSource = { id: documentSourceId(document.id), kind: "document", label: document.path };
      list.push(source);
      if (!reads || excluded.has(source.id) || !this.acceptsDocument(document)) continue;
      try {
        const path = document.path;
        if (binaryExtensions.test(path)) {
          const full = await this.checkedPath(path);
          const content = await this.extract(path, full);
          const bytes = Buffer.from(content);
          if (content) {
            source.excerpted = bytes.length > contextLimits.noteBytes;
            source.text = new TextDecoder().decode(bytes.subarray(0, contextLimits.noteBytes), { stream: true })
              + (source.excerpted ? "\n\n[Document excerpt truncated]" : "");
          }
          continue;
        }
        const buffer = await this.read(document.path, contextLimits.noteBytes, true);
        const isExcerpt = buffer.length > contextLimits.noteBytes;
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, contextLimits.noteBytes), { stream: isExcerpt }).trim();
        if (text && !text.includes("\0")) {
          source.excerpted = isExcerpt;
          source.text = text + (isExcerpt ? "\n\n[Document excerpt truncated]" : "");
        }
      } catch {
        // The inspector marks missing, unsupported, or inaccessible documents as unavailable.
      }
    }
    return list;
  }

  private async extract(path: string, full: string): Promise<string> {
    const info = await lstat(full);
    if (info.size > documentLimit(path)) return "";
    const stamp = info.mtimeMs + ":" + info.size;
    const cached = this.extracted.get(path);
    if (cached?.stamp === stamp) return cached.text;
    const text = /\.docx$/iu.test(path)
      ? this.read(path, documentLimit(path)).then(docxText) : pdfText(full);
    if (this.extracted.size >= 24) this.extracted.delete(this.extracted.keys().next().value!);
    this.extracted.set(path, { stamp, text });
    try {
      return await text;
    } catch (error) {
      if (this.extracted.get(path)?.text === text) this.extracted.delete(path);
      throw error;
    }
  }

  private validPath(path: string) {
    return contextDocumentPath(path) && !isConfigurationPath(path, this.configDir);
  }

  private async checkedPath(path: string) {
    if (!this.validPath(path)) throw new Error("Invalid context path");
    let current = await realpath(this.base);
    const parts = path.split("/");
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const info = await lstat(current);
      if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
        throw new Error("Unsafe context path");
      }
    }
    return current;
  }

  private async read(path: string, length: number, excerpt = false) {
    const file = await open(await this.checkedPath(path), "r");
    try {
      if (!excerpt && (await file.stat()).size > length) throw new Error("Context file too large");
      const buffer = Buffer.alloc(length + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await file.read(buffer, total, buffer.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (!excerpt && total > length) throw new Error("Context file too large");
      return buffer.subarray(0, total);
    } finally {
      await file.close();
    }
  }
}
