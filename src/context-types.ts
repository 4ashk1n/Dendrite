export const modes = ["full", "smart", "minimal", "isolated", "manual", "linked"] as const;
export type ContextMode = typeof modes[number];
export type NotePin = { path: string; memoryId?: string };
export type Summary = { text: string; ids: string[]; digest: string };
export type ContextSettings = {
  mode: ContextMode;
  budget: number;
  reserve: number;
  folders: string[];
  pins: NotePin[];
  excluded: string[];
};

export const defaultContext: Readonly<ContextSettings> = {
  mode: "full", budget: 8192, reserve: 1024, folders: [], pins: [], excluded: [],
};

export const contextLimits = { budget: 262_144, folders: 8, pins: 20, noteBytes: 32_768, candidates: 300, retrieved: 5 };

export function isConfigurationPath(path: string, configDir?: string): boolean {
  const candidate = path.toLowerCase();
  // An old configuration folder can remain in a vault after its active location changes.
  if (candidate.split("/").includes(".obsidian")) return true;
  const config = configDir?.toLowerCase();
  return !!config && (candidate === config || candidate.startsWith(config + "/"));
}

export function scopedPath(path: string): boolean {
  if (!path || path.length > 1024 || path !== path.trim() || isConfigurationPath(path)) return false;
  return path.split("/").every(part => !!part && part.trim() === part && !/[. ]$/u.test(part)
    && !/[\\<>:*?"|]/u.test(part) && ![...part].some(char => char.charCodeAt(0) < 32)
    && ![".git", ".trash"].includes(part.toLowerCase()));
}

export function inside(path: string, folder: string): boolean {
  return scopedPath(path) && scopedPath(folder) && path.startsWith(folder + "/");
}

const documentExtensions = /\.(?:md|txt|csv|tsv|json|ya?ml|xml|log|pdf|docx)$/iu;
export const contextDocumentPath = (path: string) => scopedPath(path) && documentExtensions.test(path);
export const maxDocuments = 80;
export const documentSourceId = (id: string) => "document:" + id;
