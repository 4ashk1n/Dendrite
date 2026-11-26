const fenceLanguages = new Set([
  "bash", "c", "cpp", "cs", "css", "diff", "go", "html", "java", "javascript", "js",
  "json", "kotlin", "latex", "lua", "markdown", "php", "powershell", "python", "py",
  "ruby", "rust", "sh", "sql", "swift", "text", "ts", "tsx", "typescript", "xml", "yaml",
]);

export function safeMarkdown(markdown: string): string {
  let fence: string | undefined;
  return markdown.split(/\r\n?|\n/u).map(line => {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = undefined;
      return line;
    }
    if (match) {
      fence = match[1];
      const language = match[2].trim().toLowerCase();
      return fence + (fenceLanguages.has(language) ? language : "");
    }
    // Nested fences can invoke installed code-block processors. Keep these as text.
    if (/`{3,}|~{3,}/u.test(line)) return line.replace(/[<!`~]/gu, escapeMarkdown);
    return line.replace(/[<!]/gu, escapeMarkdown);
  }).join("\n");
}

function escapeMarkdown(char: string): string {
  return ({ "<": "&lt;", "!": "&#33;", "`": "&#96;", "~": "&#126;" })[char] ?? char;
}

/** Turn lightweight inline formatting into a readable plain-text control label. */
export function markdownLabel(text: string) {
  return text.replace(/!?\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/(\*{1,3}|_{1,3}|~~|[\x60$])(.+?)\1/gu, "$2").replace(/\s+/gu, " ").trim() || text;
}
