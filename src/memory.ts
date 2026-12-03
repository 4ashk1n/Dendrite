import { randomUUID } from "node:crypto";
import { inside, scopedPath, contextLimits } from "./context-types.ts";
import { isId } from "./domain.ts";

export const agentMemoryFile = "MEMORY.md";
export const memoryKinds = ["global", "project", "concept", "entry"] as const;
export const knowledgeStatuses = ["unspecified", "unknown", "learning", "known"] as const;
export type MemoryKind = typeof memoryKinds[number];
export type KnowledgeStatus = typeof knowledgeStatuses[number];
export type SourceRef = { branchId: string; messageId?: string };
export type MemoryEntry = {
  id: string; kind: MemoryKind; title: string; aliases: string[];
  status: KnowledgeStatus; links: string[]; folders: string[];
  sources: SourceRef[]; importedFrom?: string; related: string[];
  projectId?: string; tags?: string[];
  undo?: { status: KnowledgeStatus; sources: SourceRef[] };
};
export type MemoryRecord = MemoryEntry & { path: string };
export type MemoryDraft = MemoryEntry & { body: string };

const asMap = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((item): item is string => typeof item === "string") : [];
const isStatus = (value: unknown): value is KnowledgeStatus =>
  knowledgeStatuses.some(status => value === status);

export function memoryTags(values: unknown): string[] {
  const tags = new Map<string, string>();
  for (const raw of strings(values)) {
    const tag = raw.normalize("NFKC").trim().replace(/^#/u, "").replace(/\s+/gu, " ");
    if (tag.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+/-]*$/u.test(tag)) continue;
    const key = tag.toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
    if (tags.size === 24) break;
  }
  return [...tags.values()];
}

export function allowedMemoryTags(values: unknown, catalog: readonly string[]) {
  const requested = new Set(memoryTags(values).map(tag => tag.toLowerCase()));
  return catalog.filter(tag => requested.has(tag.toLowerCase()));
}

export type MemorySuggestion = { title: string; body: string; tags: string[] };

export function memorySuggestion(value: unknown): MemorySuggestion | undefined {
  const proposal = asMap(value);
  const title = projectMemorySuggestion(proposal.title);
  const body = projectMemorySuggestion(proposal.body);
  if (!title || title.length > 120 || !body) return;
  return { title, body, tags: memoryTags(proposal.tags) };
}

export function explanationRequest(prompt: string) {
  return /^(?:(?:пожалуйста[, ]*|please\s+))?(?:(?:объясни(?:те)?|разъясни(?:те)?|расскажи(?:те)?\s+(?:про|о)|что\s+такое|как\s+работает|почему)(?=\s|[?!,:]|$)|(?:explain|what\s+(?:is|are)|how\s+does|why)\b)/iu.test(prompt.trim());
}

export function replyMemory(prompt: string, answer: string, catalog: readonly string[], copyMarkdown = false): MemorySuggestion | undefined {
  const plain = (text: string) => text.replace(/```[\s\S]*?```/gu, " ").replace(/!?\[([^\]]+)\]\([^\n)]*\)/gu, "$1")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[*_`<>#]/gu, "").replace(/\s+/gu, " ").trim();
  const clip = (text: string, length: number) => {
    const chars = Array.from(text);
    return chars.length > length ? chars.slice(0, length - 1).join("").trimEnd() + "…" : text;
  };
  const introduction = /^(?:это\s+|(?:this|that)\s+is\s+)?\*\*([^*\r\n]{2,120})\*\*(?=[.!:\s]|$)/iu.exec(answer.trim());
  const title = clip(plain(introduction?.[1] ?? prompt), 100);
  const body = clip(copyMarkdown ? answer.trim() : plain(answer), copyMarkdown ? 6_000 : 290);
  if (!title || !body || !copyMarkdown && (!projectMemorySuggestion(title) || !projectMemorySuggestion(body))) return;
  const words = terms(prompt + " " + answer.slice(0, 4_000));
  const tags = catalog.filter(tag => {
    const label = terms(tag);
    return label.length > 0 && words.some((_, index) => label.every((term, offset) => {
      const word = words[index + offset];
      return word === term || !!word && /[а-яё]/iu.test(term) && term.length >= 7 && word.length >= 7
        && term.slice(0, -2) === word.slice(0, -2);
    }));
  });
  return { title, body, tags };
}

export function projectMemorySuggestion(value: unknown) {
  if (typeof value !== "string") return;
  const text = value.trim();
  if (!text || text.length > 600 || /[\p{Cc}\p{Cf}<>]/u.test(text) || /\[\[|\]\(|https?:\/\//iu.test(text)
    || /^(?:[#>]|[-*+] |`{3}|\d+\.\s)/u.test(text)) return;
  return text;
}

export function projectMemoryCommand(draft: string): string | undefined {
  const text = draft.trim();
  const command = /^(?:(?:пожалуйста[,]?\s+)?(?:запиши|сохрани|добавь|запомни)\s+в\s+память\s+проекта|(?:please\s+)?(?:save|record|add)\s+to\s+(?:the\s+)?project\s+memory)(?=\s|[:,]|$)[\s:,]*/iu;
  const prefix = command.exec(text);
  if (!prefix) return;
  const note = text.slice(prefix[0].length).replace(/^(?:что|that)(?=\s)\s+/iu, "").trim();
  if (note) return note;
}

export function normalizeTerm(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/gu, " ");
}

export function terms(text: string): string[] {
  return normalizeTerm(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function parseConceptSuggestions(text: string): string[] {
  const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, "");
  const names: unknown = JSON.parse(raw);
  if (!Array.isArray(names)) throw new Error("Invalid concept proposals");
  const found = new Map<string, string>();
  for (const name of names) {
    if (typeof name !== "string" || name.length > 120 || /[\r\n]/u.test(name)) continue;
    const key = normalizeTerm(name);
    if (key && !found.has(key)) found.set(key, name.trim());
    if (found.size >= 8) break;
  }
  return [...found.values()];
}

export function findConcepts(entries: MemoryEntry[], title: string): MemoryEntry[] {
  const key = normalizeTerm(title);
  if (!key) return [];
  return entries.filter(entry => entry.kind === "concept" &&
    [entry.title, ...entry.aliases].some(name => normalizeTerm(name) === key));
}

export function newMemory(kind: MemoryKind, title = ""): MemoryDraft {
  return { id: randomUUID(), kind, title, status: "unspecified", aliases: [], links: [],
    sources: [], folders: [], related: [], body: "" };
}

function provenance(value: unknown): SourceRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const { branchId, messageId } = asMap(item);
    return isId(branchId) && (messageId === undefined || isId(messageId))
      ? [{ branchId, ...(messageId ? { messageId } : {}) }] : [];
  });
}

export function readMemoryHeader(value: unknown): MemoryEntry | undefined {
  const fm = asMap(value);
  if (fm.dendrite_memory !== 1 || !isId(fm.dendrite_id) || typeof fm.dendrite_title !== "string"
    || !fm.dendrite_title.trim()) return;
  const kind = memoryKinds.find(item => item === fm.dendrite_kind);
  if (!kind || kind === "entry" && !isId(fm.dendrite_project)) return;
  const undo = asMap(fm.dendrite_undo);
  return {
    id: fm.dendrite_id, kind, title: fm.dendrite_title,
    ...(kind === "entry" ? { projectId: fm.dendrite_project as string, tags: memoryTags(fm.dendrite_tags) }
      : kind === "project" ? { tags: memoryTags(fm.dendrite_tags) } : {}),
    aliases: strings(fm.aliases), status: isStatus(fm.dendrite_status) ? fm.dendrite_status : "unspecified",
    links: strings(fm.dendrite_links).filter(isId), folders: strings(fm.dendrite_folders).filter(scopedPath),
    sources: provenance(fm.dendrite_sources),
    importedFrom: typeof fm.dendrite_imported === "string" ? fm.dendrite_imported : undefined,
    related: strings(fm.dendrite_related),
    undo: isStatus(undo.status) ? { status: undo.status, sources: provenance(undo.sources) } : undefined,
  };
}

export function memoryHeader(entry: MemoryEntry, spaceId?: string): Record<string, unknown> {
  return {
    dendrite_memory: 1, dendrite_id: entry.id, dendrite_kind: entry.kind,
    dendrite_title: entry.title, aliases: entry.aliases,
    ...(entry.kind === "entry" ? { dendrite_project: entry.projectId, dendrite_tags: entry.tags ?? [] }
      : entry.kind === "project" ? { dendrite_tags: entry.tags ?? [] } : {}),
    dendrite_status: entry.status, dendrite_links: entry.links, dendrite_related: entry.related,
    dendrite_folders: entry.folders, dendrite_sources: entry.sources,
    dendrite_source_links: entry.sources.map(ref => "obsidian://dendrite?branch=" + ref.branchId
      + (ref.messageId ? "&message=" + ref.messageId : "") + (spaceId ? "&space=" + spaceId : "")),
    dendrite_imported: entry.importedFrom ?? null, dendrite_undo: entry.undo ?? null,
  };
}

export function updateKnowledge(entry: MemoryEntry, status: KnowledgeStatus, source?: SourceRef): MemoryEntry {
  const added = source && !entry.sources.some(ref => ref.branchId === source.branchId && ref.messageId === source.messageId);
  if (entry.status === status && !added) return entry;
  return { ...entry, status, sources: added ? [...entry.sources, source] : entry.sources,
    undo: { status: entry.status, sources: entry.sources } };
}

export function undoKnowledge(entry: MemoryEntry): MemoryEntry {
  return entry.undo ? { ...entry, ...entry.undo, undo: undefined } : entry;
}

export function approvedFolders(paths: string[]): string[] {
  if (paths.length > contextLimits.folders || paths.some(path => !scopedPath(path))) throw new Error("Invalid folder scope");
  return [...new Set(paths)];
}

export function isApproved(path: string, folders: string[]): boolean {
  return folders.some(folder => inside(path, folder));
}

export type SearchMetadata = { path: string; keywords: string[] };
export function rankMetadata(query: string, files: SearchMetadata[], folders: string[]): SearchMetadata[] {
  const words = new Set(terms(query).slice(0, 50));
  return files.filter(item => isApproved(item.path, folders)).slice(0, contextLimits.candidates).map(item => {
    const title = new Set(item.keywords.flatMap(terms));
    const score = [...words].reduce((sum, word) => sum + Number(title.has(word)), 0);
    return { item, score };
  }).filter(result => result.score > 0)
    .sort((a, b) => b.score - a.score || a.item.path.localeCompare(b.item.path))
    .slice(0, contextLimits.retrieved).map(result => result.item);
}

export function movedPath(path: string, oldPath: string, newPath: string): string {
  return path === oldPath || path.startsWith(oldPath + "/") ? newPath + path.slice(oldPath.length) : path;
}
