import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { getFrontMatterInfo, parseYaml, stringifyYaml, TFile, TFolder } from "obsidian";
import type { App } from "obsidian";
import type { ContextSource } from "./context.ts";
import { contextLimits, inside, scopedPath } from "./context-types.ts";
import type { ContextSettings } from "./context-types.ts";
import { record } from "./domain.ts";
import { allowedMemoryTags, approvedFolders, findConcepts, isApproved, memoryHeader, memoryTags, movedPath, newMemory,
  normalizeTerm, rankMetadata, readMemoryHeader, terms } from "./memory.ts";
import type { MemoryDraft, MemoryEntry, MemoryRecord, MemorySuggestion, SourceRef } from "./memory.ts";

export type MemoryEdit = { draft: MemoryDraft; raw?: string };
export const externalNoteId = (path: string) => "note:" + path;
export const memorySourceId = (id: string) => "memory:" + id;

export class MemoryVault {
  readonly folder: string;
  private readonly agentFolder: string;
  private readonly changes = new Set<() => void>();
  private readonly recent = new Map<string, MemoryEntry>();
  private writes: Promise<unknown> = Promise.resolve();

  private readonly sharedFolder: string;
  private readonly spacesFolder: string;
  private readonly sharedAgentFolder: string;

  constructor(private readonly app: App, private readonly base: string, private readonly activeFolder: string,
    private readonly rootFolder = activeFolder, private readonly spaceId?: string) {
    this.folder = activeFolder + "/Memory";
    this.sharedFolder = rootFolder + "/Memory";
    this.spacesFolder = rootFolder + "/Spaces";
    this.sharedAgentFolder = rootFolder + "/Agent";
    this.agentFolder = activeFolder + "/Agent";
  }

  subscribe(listener: () => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  notify() { for (const listener of this.changes) listener(); }

  whenIdle() { return this.writes; }

  indexChanged(path: string) {
    if (!this.isMemory(path)) return;
    this.recent.delete(path);
    this.notify();
  }

  handleRename(oldPath: string, newPath: string) {
    for (const [path, entry] of [...this.recent]) {
      const moved = movedPath(path, oldPath, newPath);
      if (path === moved) continue;
      this.recent.delete(path);
      if (this.isMemory(moved)) this.recent.set(moved, entry);
    }
    if (this.isMemory(oldPath) || this.isMemory(newPath)) this.notify();
  }

  private isMemory(path: string) {
    return inside(path, this.folder) || inside(path, this.sharedFolder);
  }

  records(): MemoryRecord[] {
    const own = this.app.vault.getFolderByPath(this.folder)?.children ?? [];
    const shared = this.sharedFolder === this.folder ? [] : this.app.vault.getFolderByPath(this.sharedFolder)?.children ?? [];
    const results: MemoryRecord[] = [];
    const counts = new Map<string, number>();
    for (const file of [...own, ...shared]) {
      if (!(file instanceof TFile) || file.extension !== "md") continue;
      const info = this.recent.get(file.path) ?? readMemoryHeader(this.app.metadataCache.getFileCache(file)?.frontmatter);
      if (!info || inside(file.path, this.sharedFolder) && this.sharedFolder !== this.folder && info.kind !== "global") continue;
      counts.set(info.id, (counts.get(info.id) ?? 0) + 1);
      results.push({ ...info, path: file.path });
    }
    return results.filter(item => counts.get(item.id) === 1).sort((a, b) => a.title.localeCompare(b.title));
  }

  graphRecords(): MemoryRecord[] {
    const records = this.records();
    const byPath = new Map(records.map(entry => [entry.path, entry.id]));
    return records.map(entry => {
      const file = this.app.vault.getFileByPath(entry.path);
      const metadata = file && this.app.metadataCache.getFileCache(file);
      const links = new Set(entry.links);
      for (const link of [...metadata?.links ?? [], ...metadata?.frontmatterLinks ?? []]) {
        const path = this.app.metadataCache.getFirstLinkpathDest(link.link.split("#")[0], entry.path)?.path;
        const id = path && byPath.get(path);
        if (id && id !== entry.id) links.add(id);
      }
      return { ...entry, links: [...links] };
    });
  }

  linkNotes(sourceId: string, targetId: string) {
    return this.serial(async () => {
      if (sourceId === targetId || !this.byId(targetId)) return;
      const edit = await this.edit(sourceId);
      if (edit.draft.links.includes(targetId)) return;
      await this.persist({ ...edit, draft: { ...edit.draft, links: [...edit.draft.links, targetId] } });
    });
  }

  syncProjectLinks() {
    return this.serial(async () => {
      const entries = this.records();
      const byId = new Map(entries.map(entry => [entry.id, entry]));
      for (const note of entries) {
        const project = note.projectId && byId.get(note.projectId);
        if (!project || note.related.includes(this.wikiLink(project))) continue;
        await this.persist(await this.edit(note.id));
      }
    });
  }

  byId(id: string) { return this.records().find(entry => entry.id === id); }

  async edit(id: string): Promise<MemoryEdit> {
    const managed = this.byId(id);
    if (!managed) throw new Error("Memory record unavailable");
    const file = await this.readable(managed.path);
    const raw = await this.app.vault.read(file);
    const { frontmatter, contentStart } = getFrontMatterInfo(raw);
    const entry = readMemoryHeader(parseYaml(frontmatter));
    if (!entry || entry.id !== id) throw new Error("Memory changed");
    return { draft: { ...entry, body: raw.slice(contentStart) }, raw };
  }

  async importNote(path: string): Promise<string> {
    const file = await this.readable(path);
    const raw = await this.app.vault.read(file);
    return raw.slice(getFrontMatterInfo(raw).contentStart).trim();
  }

  save(edit: MemoryEdit): Promise<MemoryRecord> {
    return this.serial(() => this.persist(edit));
  }

  appendProject(projectId: string | undefined, fallbackTitle: string, content: string, source: SourceRef): Promise<MemoryRecord> {
    return this.serial(async () => {
      const project = this.findProject(projectId, fallbackTitle);
      const edit = project ? await this.edit(project.id) : { draft: newMemory("project", fallbackTitle) };
      const body = edit.draft.body.replace(/\r\n/gu, "\n").trim();
      const note = content.replace(/\r\n/gu, "\n").trim();
      if (!note) throw new Error("Empty project memory");
      const exists = ("\n\n" + body + "\n\n").includes("\n\n" + note + "\n\n");
      const sources = edit.draft.sources;
      const linked = sources.some(item => item.branchId === source.branchId && item.messageId === source.messageId);
      if (project && exists && linked) return project;
      return this.persist({ ...edit, draft: { ...edit.draft,
        body: (exists ? body : [body, note].filter(Boolean).join("\n\n")) + "\n",
        sources: linked ? sources : [...sources, source],
      } });
    });
  }

  recordExplanation(projectId: string | undefined, fallbackTitle: string, proposal: MemorySuggestion, source: SourceRef) {
    return this.serial(async () => {
      const project = this.findProject(projectId, fallbackTitle)
        ?? await this.persist({ draft: newMemory("project", fallbackTitle) });
      const existing = this.records().filter(item => item.kind === "entry" && item.projectId === project.id);
      if (existing.some(item => item.sources.some(ref => ref.branchId === source.branchId && ref.messageId === source.messageId))) {
        return project;
      }
      for (const entry of existing.filter(item => normalizeTerm(item.title) === normalizeTerm(proposal.title))) {
        if ((await this.edit(entry.id)).draft.body.trim() === proposal.body) return project;
      }
      await this.persist({ draft: { ...newMemory("entry", proposal.title), projectId: project.id,
        body: proposal.body + "\n", tags: proposal.tags, sources: [source] } });
      return project;
    });
  }

  private findProject(id: string | undefined, fallbackTitle: string) {
    const projects = this.records().filter(item => item.kind === "project");
    if (id !== undefined) {
      const project = projects.find(item => item.id === id);
      if (!project) throw new Error("Project unavailable");
      return project;
    }
    return projects.find(item => normalizeTerm(item.title) === normalizeTerm(fallbackTitle));
  }

  async trash(id: string, raw: string) {
    return this.serial(async () => {
      const entry = this.byId(id);
      if (!entry) return;
      const file = await this.readable(entry.path);
      if (await this.app.vault.read(file) !== raw) throw new Error("Memory changed");
      await this.app.fileManager.trashFile(file);
      this.recent.delete(entry.path);
      this.notify();
    });
  }

  folders(settings: ContextSettings, projectId?: string) {
    const projectFolders = projectId ? this.byId(projectId)?.folders ?? [] : [];
    return [...new Set([...settings.folders, ...projectFolders])];
  }

  noteChoices(settings: ContextSettings, projectId?: string) {
    return this.metadataIn(this.folders(settings, projectId)).map(item => item.path);
  }

  async contextSources(prompt: string, settings: ContextSettings, projectId?: string): Promise<ContextSource[]> {
    if (settings.mode === "isolated" || settings.mode === "minimal") return [];
    const entries = this.records();
    const byId = new Map(entries.map(item => [item.id, item]));
    const folders = this.folders(settings, projectId);
    const readers = new Map<string, () => Promise<ContextSource>>();
    const schedule = (kind: ContextSource["kind"], id: string, label: string, read?: () => Promise<string>) => {
      if (readers.has(id)) return;
      readers.set(id, async () => {
        if (settings.excluded.includes(id)) return { kind, id, label };
        try {
          return { kind, id, label, text: read ? await read() : undefined };
        } catch {
          return { kind, id, label };
        }
      });
    };
    const managed = (kind: ContextSource["kind"], entry: MemoryRecord) =>
      schedule(kind, memorySourceId(entry.id), entry.path, async () => (await this.edit(entry.id)).draft.body.trim());
    for (const pin of settings.pins) {
      const entry = pin.memoryId ? byId.get(pin.memoryId) : entries.find(item => item.path === pin.path);
      if (entry) managed("pin", entry);
      else if (pin.memoryId) schedule("pin", memorySourceId(pin.memoryId), pin.path);
      else schedule("pin", externalNoteId(pin.path), pin.path,
        isApproved(pin.path, folders) ? () => this.importNote(pin.path) : undefined);
    }
    if (settings.mode === "smart" || settings.mode === "linked") {
      for (const entry of entries.filter(item => item.kind === "global").slice(0, 8)) managed("global", entry);
    }
    if (settings.mode === "smart") {
      const query = new Set(terms(prompt).filter(word => word.length > 2));
      for (const entry of entries.filter(item => item.kind === "project" && item.id === projectId)) managed("project", entry);
      const tags = (projectId ? byId.get(projectId)?.tags : undefined) ?? [];
      for (const entry of entries.filter(item => item.kind === "entry" && item.projectId === projectId
        && [item.title, ...allowedMemoryTags(item.tags, tags)].flatMap(terms).some(word => query.has(word))).slice(0, 5)) {
        managed("project", entry);
      }
      for (const note of rankMetadata(prompt, this.metadataIn(folders), folders)) {
        if (!entries.some(entry => entry.path === note.path)) schedule("retrieved", externalNoteId(note.path), note.path,
          () => this.importNote(note.path));
      }
    }
    const results: ContextSource[] = [];
    for (const read of readers.values()) results.push(await read());
    return results;
  }

  private metadataIn(folders: string[]) {
    const files = [];
    const todo = [...folders].reverse();
    const visited = new Set<string>();
    const paths = new Set<string>();
    while (todo.length && visited.size < 1_000 && files.length < contextLimits.candidates) {
      const path = todo.pop()!;
      if (visited.has(path)) continue;
      visited.add(path);
      if (path === this.agentFolder || inside(path, this.agentFolder)
        || path === this.sharedAgentFolder || inside(path, this.sharedAgentFolder)) continue;
      if (path === this.spacesFolder || inside(path, this.spacesFolder) &&
        path !== this.activeFolder && !inside(path, this.activeFolder)) continue;
      if (this.activeFolder !== this.rootFolder && [this.sharedFolder, this.rootFolder + "/Sources"].some(folder =>
        path === folder || inside(path, folder))) continue;
      const folder = this.app.vault.getFolderByPath(path);
      for (const item of folder?.children ?? []) {
        if (item.path === this.agentFolder) continue;
        if (item instanceof TFolder && isApproved(item.path, folders)) todo.push(item.path);
        if (!(item instanceof TFile) || item.extension !== "md" || !isApproved(item.path, folders) || paths.has(item.path)) continue;
        paths.add(item.path);
        const metadata = this.app.metadataCache.getFileCache(item);
        const aliases: unknown = metadata?.frontmatter?.aliases;
        const title: unknown = metadata?.frontmatter?.title;
        files.push({ path: item.path, keywords: [item.basename, item.path, typeof title === "string" ? title : "",
          ...(Array.isArray(aliases) ? aliases.filter(value => typeof value === "string") : typeof aliases === "string" ? [aliases] : []),
          ...(metadata?.tags ?? []).map(value => value.tag), ...(metadata?.links ?? []).map(value => value.link)] });
        if (files.length === contextLimits.candidates) break;
      }
    }
    return files;
  }

  private wikiLink(entry: MemoryRecord) {
    return "[[" + entry.path.replace(/\.md$/u, "") + "]]";
  }

  private async persist(edit: MemoryEdit): Promise<MemoryRecord> {
    const { draft, raw } = edit;
    const title = draft.title.trim().replace(/\s+/gu, " ").slice(0, 120);
    if (!title) throw new Error("Empty memory title");
    const aliases = [...new Set(draft.aliases.map(name => name.trim()).filter(Boolean))].slice(0, 30);
    const records = this.records();
    const previous = raw && getFrontMatterInfo(raw);
    const oldHeader = previous ? record(parseYaml(previous.frontmatter)) : {};
    const oldEntry = readMemoryHeader(oldHeader);
    const oldNames = new Set(oldEntry ? [oldEntry.title, ...oldEntry.aliases].map(normalizeTerm) : []);
    if (draft.kind === "concept" && [title, ...aliases].some(name =>
      !oldNames.has(normalizeTerm(name)) && findConcepts(records, name).some(item => item.id !== draft.id))) {
      throw new Error("Duplicate concept");
    }
    const folders = approvedFolders(draft.folders);
    const related = [...new Set([...draft.links, ...(draft.projectId ? [draft.projectId] : [])])].flatMap(id => {
      const entry = records.find(item => item.id === id);
      return entry && entry.id !== draft.id ? [this.wikiLink(entry)] : [];
    });
    const project = draft.kind === "entry" && records.find(entry => entry.kind === "project" && entry.id === draft.projectId);
    if (draft.kind === "entry" && !project) throw new Error("Project unavailable");
    const tags = project ? allowedMemoryTags(draft.tags, project.tags ?? []) : memoryTags(draft.tags);
    const header = memoryHeader({ ...draft, title, aliases, folders, related, tags }, this.spaceId ?? "main");
    const old = raw === undefined ? undefined : this.byId(draft.id);
    if (raw !== undefined && !old) throw new Error("Memory record unavailable");
    const destination = draft.kind === "global" ? this.sharedFolder : this.folder;
    const path = old?.path ?? destination + "/" + draft.kind + "-" + draft.id + ".md";
    const payload = "---\n" + stringifyYaml({ ...oldHeader, ...header }).trimEnd() + "\n---\n" + draft.body;
    if (Buffer.byteLength(payload) > contextLimits.noteBytes) throw new Error("Memory note too large");
    if (old) {
      const file = await this.readable(path);
      await this.app.vault.process(file, input => {
        if (input !== raw) throw new Error("Memory changed");
        return payload;
      });
    } else {
      await this.makeFolder(destination);
      await this.app.vault.create(path, payload);
    }
    const parsed = readMemoryHeader(header)!;
    this.recent.set(path, parsed);
    this.notify();
    return { ...parsed, path };
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writes.then(action);
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async makeFolder(folder: string) {
    let path = "";
    for (const part of folder.split("/")) {
      path = path ? path + "/" + part : part;
      try {
        await this.checkPath(path, true);
      } catch (error) {
        if (record(error).code !== "ENOENT") throw error;
        await this.app.vault.createFolder(path);
        await this.checkPath(path, true);
      }
    }
  }

  private async readable(path: string): Promise<TFile> {
    if (!path.toLowerCase().endsWith(".md")) throw new Error("Expected Markdown");
    const file = this.app.vault.getFileByPath(path);
    if (!file) throw new Error("Missing file");
    const size = await this.checkPath(path, false);
    if (size > contextLimits.noteBytes) throw new Error("Note too large");
    return file;
  }

  private async checkPath(path: string, directory: boolean): Promise<number> {
    if (!scopedPath(path)) throw new Error("Invalid note path");
    let full = await realpath(this.base);
    const parts = path.split("/");
    let size = 0;
    for (const [index, part] of parts.entries()) {
      full = join(full, part);
      const stat = await lstat(full);
      const wantedDirectory = directory || index < parts.length - 1;
      if (stat.isSymbolicLink() || (wantedDirectory ? !stat.isDirectory() : !stat.isFile())) {
        throw new Error("Unsafe note path");
      }
      size = stat.size;
    }
    return size;
  }
}
