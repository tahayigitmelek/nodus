import YAML from "yaml";
import type { AdrFrontmatter, MdBlock } from "./types.js";

const HEADING_RE = /^##\s+([A-Z]+-\d+)\s*(?:·|-|:|\s)\s*(.*)$/;
const TOP_HEADING_RE = /^#\s+(.+)$/;
const META_LINE_RE = /^-\s+([a-zA-Z0-9_]+):\s*(.*)$/;

export interface ParsedBlocksFile {
  preamble: string;
  blocks: Array<{ block: MdBlock; section?: string }>;
  unparseable: Array<{ line: number; heading: string; reason: string }>;
}

/**
 * Parse a Markdown file containing `## <ID> · <Title>` blocks and optional `# Section` headings.
 * Preserves exact body text byte-for-byte.
 */
export function parseBlocksFile(content: string): ParsedBlocksFile {
  const lines = content.split("\n");
  const blocks: Array<{ block: MdBlock; section?: string }> = [];
  const unparseable: Array<{ line: number; heading: string; reason: string }> = [];

  let preambleLines: string[] = [];
  let inPreamble = true;
  let currentSection: string | undefined;

  let curId: string | undefined;
  let curTitle = "";
  let curSection: string | undefined;
  let curMeta: Record<string, string> = {};
  let curBodyLines: string[] = [];
  let readingMeta = false;
  let curStartLine = 0;

  const flush = () => {
    if (!curId) return;
    // Trim leading single blank line between meta and body only when serializing?
    // No: keep body exact as-is (strip trailing newline only if joining).
    blocks.push({
      section: curSection,
      block: {
        id: curId,
        title: curTitle,
        meta: curMeta,
        body: curBodyLines.join("\n").replace(/^\n+/, "").replace(/\n+$/, ""),
      },
    });
    curId = undefined;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const topMatch = TOP_HEADING_RE.exec(line);
    if (topMatch) {
      flush();
      inPreamble = false;
      currentSection = topMatch[1].trim();
      continue;
    }

    if (line.startsWith("## ")) {
      const hMatch = HEADING_RE.exec(line);
      if (hMatch) {
        flush();
        inPreamble = false;
        curId = hMatch[1].trim();
        curTitle = hMatch[2].trim();
        curSection = currentSection;
        curMeta = {};
        curBodyLines = [];
        readingMeta = true;
        curStartLine = i + 1;
        continue;
      } else if (/^##\s+[A-Z]+-/.test(line)) {
        flush();
        inPreamble = false;
        unparseable.push({
          line: i + 1,
          heading: line,
          reason: "Heading starts with an ID-like prefix but does not match `## ID · Title`",
        });
        continue;
      }
    }

    if (inPreamble) {
      preambleLines.push(line);
      continue;
    }

    if (!curId) {
      // Text under a `# Section` before any `## ID` block
      continue;
    }

    if (readingMeta) {
      const mMatch = META_LINE_RE.exec(line);
      if (mMatch) {
        curMeta[mMatch[1]] = mMatch[2].trim();
        continue;
      }
      if (line.trim() === "" && Object.keys(curMeta).length === 0) {
        continue;
      }
      readingMeta = false;
      if (line.trim() === "" && curBodyLines.length === 0) {
        continue;
      }
    }

    curBodyLines.push(line);
  }
  flush();

  void curStartLine;

  return {
    preamble: preambleLines.join("\n").replace(/\n+$/, ""),
    blocks,
    unparseable,
  };
}

export function formatBlock(block: MdBlock, metaOrder?: string[]): string {
  const keys = metaOrder
    ? [
        ...metaOrder.filter((k) => block.meta[k] !== undefined && block.meta[k] !== ""),
        ...Object.keys(block.meta).filter(
          (k) => !metaOrder.includes(k) && block.meta[k] !== undefined && block.meta[k] !== "",
        ),
      ]
    : Object.keys(block.meta).filter((k) => block.meta[k] !== undefined && block.meta[k] !== "");

  const header = `## ${block.id} · ${block.title}`;
  const metaLines = keys.map((k) => `- ${k}: ${block.meta[k]}`);
  const parts = [header, ...metaLines];
  if (block.body) {
    parts.push("", block.body);
  }
  return parts.join("\n");
}

/**
 * Replace or insert content inside `<!-- nodus:begin <name> -->` ... `<!-- nodus:end <name> -->`.
 * Never touches text outside the markers.
 */
export function replaceGeneratedSection(content: string, name: string, body: string): string {
  const begin = `<!-- nodus:begin ${name} -->`;
  const end = `<!-- nodus:end ${name} -->`;
  const block = `${begin}\n${body.trimEnd()}\n${end}`;
  const startIdx = content.indexOf(begin);
  const endIdx = content.indexOf(end);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return content.slice(0, startIdx) + block + content.slice(endIdx + end.length);
  }
  const sep = content.trimEnd().length > 0 ? "\n\n" : "";
  return content.trimEnd() + sep + block + "\n";
}

export function readGeneratedSection(content: string, name: string): string | undefined {
  const begin = `<!-- nodus:begin ${name} -->`;
  const end = `<!-- nodus:end ${name} -->`;
  const startIdx = content.indexOf(begin);
  const endIdx = content.indexOf(end);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return undefined;
  return content.slice(startIdx + begin.length, endIdx).trim();
}

export function parseCsvList(value?: string): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatCsvList(items: string[]): string {
  return items.filter(Boolean).join(", ");
}

/** Parse YAML frontmatter from an ADR file. */
export function parseFrontmatter(raw: string): { frontmatter: AdrFrontmatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) {
    throw new Error("nodus: ADR file is missing YAML frontmatter");
  }
  const parsed = (YAML.parse(match[1]) ?? {}) as Record<string, unknown>;
  const asArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? parseCsvList(v) : [];

  const fm: AdrFrontmatter = {
    id: String(parsed.id ?? ""),
    title: String(parsed.title ?? ""),
    status: (parsed.status as AdrFrontmatter["status"]) ?? "proposed",
    date: String(parsed.date ?? ""),
    deciders: asArr(parsed.deciders),
    supersedes: parsed.supersedes ? String(parsed.supersedes) : undefined,
    superseded_by: parsed.superseded_by ? String(parsed.superseded_by) : undefined,
    depends_on: asArr(parsed.depends_on),
    conflicts_with: asArr(parsed.conflicts_with),
    affects: asArr(parsed.affects),
    affects_architecture:
      parsed.affects_architecture === undefined ? undefined : Boolean(parsed.affects_architecture),
    rules_base: parsed.rules_base ? String(parsed.rules_base) : undefined,
  };
  return { frontmatter: fm, body: match[2] };
}

export function serializeAdr(fm: AdrFrontmatter, body: string): string {
  const clean: Record<string, unknown> = {
    id: fm.id,
    title: fm.title,
    status: fm.status,
    date: fm.date,
    deciders: fm.deciders,
  };
  if (fm.supersedes) clean.supersedes = fm.supersedes;
  if (fm.superseded_by) clean.superseded_by = fm.superseded_by;
  if (fm.depends_on.length) clean.depends_on = fm.depends_on;
  if (fm.conflicts_with.length) clean.conflicts_with = fm.conflicts_with;
  if (fm.affects.length) clean.affects = fm.affects;
  if (fm.affects_architecture !== undefined) clean.affects_architecture = fm.affects_architecture;
  if (fm.rules_base) clean.rules_base = fm.rules_base;

  const yamlStr = YAML.stringify(clean).trimEnd();
  return `---\n${yamlStr}\n---\n\n${body.replace(/^\n+/, "")}`;
}

/** Update or insert a named `## <Heading>` section inside a plain Markdown document (like PROJECT.md or ARCHITECTURE.md). */
export function upsertMarkdownSection(content: string, sectionTitle: string, body: string): string {
  const lines = content.split("\n");
  const target = `## ${sectionTitle.trim()}`;
  const startIdx = lines.findIndex((l) => l.trim() === target);
  const newBlock = `${target}\n\n${body.trim()}`;

  if (startIdx === -1) {
    const sep = content.trimEnd().length > 0 ? "\n\n" : "";
    return content.trimEnd() + sep + newBlock + "\n";
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  const before = lines.slice(0, startIdx).join("\n").trimEnd();
  const after = lines.slice(endIdx).join("\n").replace(/^\n+/, "");
  const parts = [before, newBlock, after].filter((p) => p.length > 0);
  return parts.join("\n\n") + "\n";
}
