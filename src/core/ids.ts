import fs from "node:fs";
import path from "node:path";
import { readIfExists, writeAtomic } from "./fsutil.js";

export type IdPrefix = "T" | "U" | "M" | "R" | "ADR" | "B" | "D";

const PAD_WIDTH: Record<IdPrefix, number> = {
  T: 3,
  U: 3,
  M: 2,
  R: 3,
  ADR: 4,
  B: 3,
  D: 3,
};

export function formatId(prefix: IdPrefix, num: number): string {
  return `${prefix}-${String(num).padStart(PAD_WIDTH[prefix], "0")}`;
}

export function scanMaxId(nodusDir: string, prefix: IdPrefix): number {
  const re = new RegExp(`\\b${prefix}-(\\d+)\\b`, "g");
  let max = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".runtime" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".md")) {
        const text = readIfExists(full) ?? "";
        for (const m of text.matchAll(re)) {
          const n = Number(m[1]);
          if (n > max) max = n;
        }
        const fm = new RegExp(`^${prefix}-(\\d+)`).exec(entry.name);
        if (fm) {
          const n = Number(fm[1]);
          if (n > max) max = n;
        }
      }
    }
  };
  walk(nodusDir);
  return max;
}

export function nextId(nodusDir: string, prefix: IdPrefix): string {
  return formatId(prefix, scanMaxId(nodusDir, prefix) + 1);
}

export function prefixOf(id: string): IdPrefix | undefined {
  const m = /^(T|U|M|R|ADR|B|D)-\d+$/.exec(id.trim());
  return m ? (m[1] as IdPrefix) : undefined;
}

/**
 * Renumber an ID (typically a duplicate from parallel git branches) to the next free ID
 * and rewrite all references across `.nodus/`.
 * If `targetFile` is specified, only the occurrence's definition in that file is renumbered
 * (plus references in that file and unambiguous references); otherwise the newer/second definition is moved.
 */
export function renumberId(
  nodusDir: string,
  oldId: string,
  targetFile?: string,
): { oldId: string; newId: string; updatedFiles: string[] } {
  const prefix = prefixOf(oldId);
  if (!prefix) throw new Error(`nodus: invalid ID "${oldId}"`);
  const replacement = nextId(nodusDir, prefix);
  const updatedFiles: string[] = [];
  const wordRe = new RegExp(`\\b${oldId}\\b`, "g");

  const mdFiles: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".runtime") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) mdFiles.push(full);
    }
  };
  walk(nodusDir);
  mdFiles.sort();

  if (targetFile) {
    const absTarget = path.isAbsolute(targetFile) ? targetFile : path.resolve(path.dirname(nodusDir), targetFile);
    const content = readIfExists(absTarget);
    if (content === undefined) throw new Error(`nodus: file not found: ${targetFile}`);
    const nextContent = content.replace(wordRe, replacement);
    if (nextContent !== content) {
      writeAtomic(absTarget, nextContent);
      updatedFiles.push(path.relative(nodusDir, absTarget));
    }
    // If targetFile is an ADR file named ADR-xxxx-slug.md, rename it too
    const base = path.basename(absTarget);
    if (base.startsWith(`${oldId}-`)) {
      const renamed = path.join(path.dirname(absTarget), base.replace(oldId, replacement));
      fs.renameSync(absTarget, renamed);
    }
    return { oldId, newId: replacement, updatedFiles };
  }

  // Without targetFile: find all definitions (`## <ID> ·` or ADR filename/frontmatter) and keep the first, renumber the second+
  const defRe = new RegExp(`^(##\\s+${oldId}\\b)`, "m");
  let seenFirstDef = false;

  for (const file of mdFiles) {
    const content = readIfExists(file);
    if (!content) continue;
    let nextContent = content;

    // Count definitions in this file (for block files like TASKS.md where duplicate might be in the same file)
    const lines = content.split("\n");
    let modified = false;
    for (let i = 0; i < lines.length; i++) {
      if (defRe.test(lines[i])) {
        if (!seenFirstDef) {
          seenFirstDef = true;
        } else {
          lines[i] = lines[i].replace(wordRe, replacement);
          modified = true;
        }
      }
    }
    if (modified) {
      nextContent = lines.join("\n");
    } else if (seenFirstDef && wordRe.test(content)) {
      // Rewrite references in other files only if we actually renumbered something, or if it's an ADR duplicate
      if (path.basename(file).startsWith(`${oldId}-`)) {
        nextContent = content.replace(wordRe, replacement);
        const renamed = path.join(path.dirname(file), path.basename(file).replace(oldId, replacement));
        writeAtomic(file, nextContent);
        fs.renameSync(file, renamed);
        updatedFiles.push(path.relative(nodusDir, renamed));
        continue;
      }
    }

    if (nextContent !== content) {
      writeAtomic(file, nextContent);
      updatedFiles.push(path.relative(nodusDir, file));
    }
  }

  if (updatedFiles.length === 0) {
    throw new Error(`nodus: no duplicate definition of ${oldId} found to renumber (pass --file to target a specific file)`);
  }

  return { oldId, newId: replacement, updatedFiles };
}
