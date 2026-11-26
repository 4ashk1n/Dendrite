import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";

export const binaryExtensions = /\.(?:pdf|docx)$/iu;
const exec = promisify(execFile);
const xmlLimit = 2_000_000;

function xmlEntity(entity: string) {
  const names: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  if (entity[0] !== "#") return names[entity] ?? "&" + entity + ";";
  const n = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
}

/** Read a single bounded ZIP member, without extracting files or following relationships. */
export function docxText(bytes: Uint8Array) {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = zip.length - 22;
  for (; end >= Math.max(0, zip.length - 65_557); end--) {
    if (zip.readUInt32LE(end) === 0x06054b50 && end + 22 + zip.readUInt16LE(end + 20) === zip.length) break;
  }
  if (end < Math.max(0, zip.length - 65_557) || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6)) throw new Error("Invalid DOCX archive");
  const count = zip.readUInt16LE(end + 10);
  let entry = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count && entry + 46 <= end; i++) {
    if (zip.readUInt32LE(entry) !== 0x02014b50) throw new Error("Invalid DOCX directory");
    const n = zip.readUInt16LE(entry + 28), extra = zip.readUInt16LE(entry + 30), note = zip.readUInt16LE(entry + 32);
    if (entry + 46 + n + extra + note > end) throw new Error("Invalid DOCX member");
    if (zip.toString("ascii", entry + 46, entry + 46 + n) === "word/document.xml") {
      const method = zip.readUInt16LE(entry + 10), flags = zip.readUInt16LE(entry + 8), packed = zip.readUInt32LE(entry + 20);
      const size = zip.readUInt32LE(entry + 24), offset = zip.readUInt32LE(entry + 42);
      if (flags & 1 || size > xmlLimit || offset + 30 > entry || zip.readUInt32LE(offset) !== 0x04034b50) throw new Error("Invalid DOCX document");
      const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      if (start + packed > entry || (method !== 0 && method !== 8)) throw new Error("Unsupported DOCX compression");
      const raw = zip.subarray(start, start + packed);
      const xml = method === 8 ? inflateRawSync(raw, { maxOutputLength: xmlLimit }) : raw;
      if (xml.length !== size) throw new Error("Invalid DOCX length");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(xml);
      return [...text.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:(?:br|tab)(?:\s[^>]*)?\/?>/gu)]
        .map(match => match[1] === undefined ? (match[0].startsWith("<w:tab") ? "\t" : "\n")
          : match[1].replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gui, (_, entity: string) => xmlEntity(entity)))
        .join("").trim();
    }
    entry += 46 + n + extra + note;
  }
  throw new Error("DOCX document.xml missing");
}

const pdfPython = "import sys\nfrom pypdf import PdfReader\nout = bytearray()\nfor page in PdfReader(sys.argv[1], strict=False).pages[:20]:\n    text = (page.extract_text() or \"\") + \"\\n\\n\"\n    out.extend(text.encode(\"utf-8\")[:512_000 - len(out)])\n    if len(out) >= 512_000:\n        break\nsys.stdout.buffer.write(out)\n";

export async function pdfText(path: string) {
  const options = { windowsHide: true, timeout: 8_000, maxBuffer: 512_000, encoding: "utf8" } as const;
  try {
    const { stdout } = await exec("pdftotext", ["-enc", "UTF-8", "-f", "1", "-l", "20", "-nopgbrk", path, "-"], options);
    return stdout.trim();
  } catch {
    const executable = process.platform === "win32" ? "python" : "python3";
    const { stdout } = await exec(executable, ["-I", "-c", pdfPython, path], options);
    return stdout.trim();
  }
}
