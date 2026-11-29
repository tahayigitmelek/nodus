import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { extractNodusRulesBlock, getAdr, listAdrs } from "./adr.js";
import { nowIso, readIfExists, writeAtomic } from "../core/fsutil.js";
import { gitChangedFiles, gitHead, isGitRepo } from "../core/git.js";
import { replaceGeneratedSection, upsertMarkdownSection } from "../core/markdown.js";
import type { NodusStore } from "../core/store.js";
import type { AuditFinding } from "../core/types.js";

export interface RulesConfig {
  layers: Record<string, string[]>;
  forbid: Array<{ from: string; to: string; raw: string }>;
}

export interface RuleViolation {
  fromLayer: string;
  toLayer: string;
  fromFile: string;
  toFile: string;
  line: number;
  specifier: string;
}

export interface RulesAuditResult {
  checked_files: number;
  violations: RuleViolation[];
  rules_defined: boolean;
}

export function globToRegex(glob: string): RegExp {
  const norm = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < norm.length) {
    if (norm[i] === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 3;
      } else {
        re += ".*";
        i += 2;
      }
    } else if (norm[i] === "*") {
      re += "[^/]*";
      i++;
    } else if (norm[i] === "?") {
      re += "[^/]";
      i++;
    } else {
      re += norm[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
      i++;
    }
  }
  re += "$";
  return new RegExp(re);
}

export function matchAnyGlob(relPath: string, globs: string[]): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  return globs.some((g) => globToRegex(g).test(norm));
}

export function parseNodusRules(archContent: string): RulesConfig {
  const raw = extractNodusRulesBlock(archContent);
  if (!raw) return { layers: {}, forbid: [] };
  const parsed = (YAML.parse(raw) ?? {}) as { layers?: Record<string, string[]>; forbid?: string[] };
  const layers: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(parsed.layers ?? {})) {
    if (Array.isArray(v)) layers[k] = v.map(String);
  }
  const forbid: Array<{ from: string; to: string; raw: string }> = [];
  for (const item of parsed.forbid ?? []) {
    const m = /^([a-zA-Z0-9_-]+)\s*->\s*([a-zA-Z0-9_-]+)$/.exec(String(item).trim());
    if (m) forbid.push({ from: m[1], to: m[2], raw: String(item).trim() });
  }
  return { layers, forbid };
}

interface TsPaths {
  baseUrl: string;
  paths: Array<{ prefix: string; suffix: string; targets: string[] }>;
}

function loadTsPaths(root: string): TsPaths | undefined {
  const raw = readIfExists(path.join(root, "tsconfig.json"));
  if (!raw) return undefined;
  try {
    // Strip simple // and /* */ comments for tsconfig.json
    const stripped = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const parsed = JSON.parse(stripped) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    const co = parsed.compilerOptions;
    if (!co?.paths && !co?.baseUrl) return undefined;
    const baseUrl = path.resolve(root, co.baseUrl ?? ".");
    const paths: TsPaths["paths"] = [];
    for (const [pat, targets] of Object.entries(co.paths ?? {})) {
      const star = pat.indexOf("*");
      const prefix = star >= 0 ? pat.slice(0, star) : pat;
      const suffix = star >= 0 ? pat.slice(star + 1) : "";
      paths.push({ prefix, suffix, targets });
    }
    return { baseUrl, paths };
  } catch {
    return undefined;
  }
}

const JS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function resolveJsFile(candidate: string): string | undefined {
  const tryExts = (base: string): string | undefined => {
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const ext of JS_EXTS) {
      if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
    }
    if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
      for (const ext of JS_EXTS) {
        const idx = path.join(base, "index" + ext);
        if (fs.existsSync(idx)) return idx;
      }
    }
    return undefined;
  };

  // Handle TypeScript ESM `.js` -> `.ts`/`.tsx` mapping
  if (candidate.endsWith(".js") || candidate.endsWith(".mjs") || candidate.endsWith(".cjs")) {
    const stem = candidate.replace(/\.(m|c)?js$/, "");
    const hit = tryExts(stem);
    if (hit) return hit;
  }
  return tryExts(candidate);
}

function resolveJsImport(root: string, fromFile: string, spec: string, tsPaths?: TsPaths): string | undefined {
  if (spec.startsWith(".")) {
    const abs = path.resolve(path.dirname(fromFile), spec);
    const hit = resolveJsFile(abs);
    return hit ? path.relative(root, hit).replace(/\\/g, "/") : undefined;
  }
  if (tsPaths) {
    for (const rule of tsPaths.paths) {
      if (spec.startsWith(rule.prefix) && spec.endsWith(rule.suffix)) {
        const wild = spec.slice(rule.prefix.length, spec.length - rule.suffix.length);
        for (const t of rule.targets) {
          const targetRel = t.replace("*", wild);
          const abs = path.resolve(tsPaths.baseUrl, targetRel);
          const hit = resolveJsFile(abs);
          if (hit) return path.relative(root, hit).replace(/\\/g, "/");
        }
      }
    }
    const baseHit = resolveJsFile(path.resolve(tsPaths.baseUrl, spec));
    if (baseHit) return path.relative(root, baseHit).replace(/\\/g, "/");
  }
  return undefined;
}

function resolvePyImport(root: string, fromFile: string, moduleSpec: string, dots: number): string | undefined {
  const baseDir = dots > 0 ? path.dirname(fromFile) : root;
  let dir = baseDir;
  for (let i = 1; i < dots; i++) dir = path.dirname(dir);
  const parts = moduleSpec ? moduleSpec.split(".").filter(Boolean) : [];
  const candidate = path.join(dir, ...parts);
  if (fs.existsSync(candidate + ".py")) return path.relative(root, candidate + ".py").replace(/\\/g, "/");
  if (fs.existsSync(path.join(candidate, "__init__.py"))) {
    return path.relative(root, path.join(candidate, "__init__.py")).replace(/\\/g, "/");
  }
  return undefined;
}

function extractJsImports(content: string): Array<{ line: number; spec: string }> {
  const results: Array<{ line: number; spec: string }> = [];
  const lines = content.split("\n");
  const patterns = [
    /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/,
    /require\s*\(\s*["']([^"']+)["']\s*\)/,
  ];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith("//")) continue;
    for (const re of patterns) {
      const m = re.exec(line);
      if (m) results.push({ line: i + 1, spec: m[1] });
    }
  }
  return results;
}

function extractPyImports(content: string): Array<{ line: number; spec: string; dots: number }> {
  const results: Array<{ line: number; spec: string; dots: number }> = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#")) continue;
    const fromM = /^from\s+(\.*)([a-zA-Z0-9_.]*)\s+import\b/.exec(line);
    if (fromM) {
      results.push({ line: i + 1, spec: fromM[2], dots: fromM[1].length });
      continue;
    }
    const impM = /^import\s+([a-zA-Z0-9_.,\s]+)/.exec(line);
    if (impM) {
      for (const mod of impM[1].split(",")) {
        const clean = mod.trim().split(/\s+as\s+/)[0]?.trim();
        if (clean) results.push({ line: i + 1, spec: clean, dots: 0 });
      }
    }
  }
  return results;
}

function collectSourceFiles(root: string, ignore: string[], langs: Set<string>): string[] {
  const out: string[] = [];
  const exts = new Set<string>();
  if (langs.has("js")) {
    exts.add(".js");
    exts.add(".jsx");
    exts.add(".mjs");
    exts.add(".cjs");
  }
  if (langs.has("ts")) {
    exts.add(".ts");
    exts.add(".tsx");
    exts.add(".mts");
    exts.add(".cts");
  }
  if (langs.has("python")) exts.add(".py");

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (matchAnyGlob(rel, ignore) || matchAnyGlob(rel + "/", ignore)) continue;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".nodus") continue;
        walk(full);
      } else if (exts.has(path.extname(entry.name))) {
        out.push(rel);
      }
    }
  };
  walk(root);
  return out.sort();
}

export function runRulesAudit(store: NodusStore, opts: { writeReport?: boolean } = {}): RulesAuditResult {
  store.ensureExists();
  const config = store.config();
  const archRaw = readIfExists(store.p("ARCHITECTURE.md")) ?? "";
  const rules = parseNodusRules(archRaw);
  const rulesDefined = Object.keys(rules.layers).length > 0 && rules.forbid.length > 0;

  if (!rulesDefined) {
    if (opts.writeReport !== false) {
      writeRulesReport(store, { checked_files: 0, violations: [], rules_defined: false });
    }
    return { checked_files: 0, violations: [], rules_defined: false };
  }

  const layerOf = (relPath: string): string | undefined => {
    for (const [layer, globs] of Object.entries(rules.layers)) {
      if (matchAnyGlob(relPath, globs)) return layer;
    }
    return undefined;
  };

  const files = collectSourceFiles(store.root, config.audit.ignore, new Set(config.audit.languages));
  const tsPaths = loadTsPaths(store.root);
  const forbiddenSet = new Set(rules.forbid.map((f) => `${f.from}->${f.to}`));
  const violations: RuleViolation[] = [];

  for (const rel of files) {
    const fromLayer = layerOf(rel);
    if (!fromLayer) continue;
    const abs = path.join(store.root, rel);
    const content = readIfExists(abs);
    if (!content) continue;

    if (rel.endsWith(".py")) {
      for (const imp of extractPyImports(content)) {
        const target = resolvePyImport(store.root, abs, imp.spec, imp.dots);
        if (!target) continue;
        const toLayer = layerOf(target);
        if (toLayer && forbiddenSet.has(`${fromLayer}->${toLayer}`)) {
          violations.push({
            fromLayer,
            toLayer,
            fromFile: rel,
            toFile: target,
            line: imp.line,
            specifier: imp.dots ? ".".repeat(imp.dots) + imp.spec : imp.spec,
          });
        }
      }
    } else {
      for (const imp of extractJsImports(content)) {
        const target = resolveJsImport(store.root, abs, imp.spec, tsPaths);
        if (!target) continue;
        const toLayer = layerOf(target);
        if (toLayer && forbiddenSet.has(`${fromLayer}->${toLayer}`)) {
          violations.push({
            fromLayer,
            toLayer,
            fromFile: rel,
            toFile: target,
            line: imp.line,
            specifier: imp.spec,
          });
        }
      }
    }
  }

  const result: RulesAuditResult = {
    checked_files: files.length,
    violations,
    rules_defined: true,
  };
  if (opts.writeReport !== false) {
    writeRulesReport(store, result);
  }
  return result;
}

function writeRulesReport(store: NodusStore, res: RulesAuditResult): void {
  const file = store.p("reports/ARCHITECTURE_AUDIT.md");
  const raw = readIfExists(file) ?? "# Architecture Audit\n";
  const head = isGitRepo(store.root) ? gitHead(store.root) : undefined;
  const lines = [
    `- Checked at: ${nowIso()}`,
    `- Files scanned: ${res.checked_files}`,
    ...(head ? [`- Git HEAD: ${head}`] : []),
    `- Violations: ${res.violations.length}`,
  ];
  if (!res.rules_defined) {
    lines.push("", "_No `nodus-rules` layers/forbid rules defined in ARCHITECTURE.md._");
  } else if (res.violations.length === 0) {
    lines.push("", "No layer boundary violations found.");
  } else {
    lines.push(
      "",
      "| Rule | Source | Target | Specifier |",
      "|---|---|---|---|",
      ...res.violations.map(
        (v) => `| ${v.fromLayer} -> ${v.toLayer} | ${v.fromFile}:${v.line} | ${v.toFile} | \`${v.specifier}\` |`,
      ),
    );
  }
  writeAtomic(file, replaceGeneratedSection(raw, "rules-audit", lines.join("\n")));
}

export function getAuditContext(store: NodusStore): {
  architecture_md: string;
  accepted_adrs: Array<{ id: string; title: string; affects: string[]; body: string }>;
  file_tree: string[];
  changed_since_last_audit: string[];
} {
  store.ensureExists();
  const config = store.config();
  const arch = readIfExists(store.p("ARCHITECTURE.md")) ?? "";
  const acceptedAdrs = listAdrs(store)
    .filter((a) => a.frontmatter.status === "accepted")
    .map((a) => ({
      id: a.frontmatter.id,
      title: a.frontmatter.title,
      affects: a.frontmatter.affects,
      body: a.body.slice(0, 1200),
    }));

  const fileTree = collectSourceFiles(store.root, config.audit.ignore, new Set(["js", "ts", "python"])).slice(0, 200);

  const auditRaw = readIfExists(store.p("reports/ARCHITECTURE_AUDIT.md")) ?? "";
  const lastHeadM = /- Git HEAD:\s*([a-f0-9]+)/.exec(auditRaw);
  const changed = isGitRepo(store.root) ? gitChangedFiles(store.root, lastHeadM?.[1]) : [];

  return {
    architecture_md: arch,
    accepted_adrs: acceptedAdrs,
    file_tree: fileTree,
    changed_since_last_audit: changed,
  };
}

export function recordAuditReport(store: NodusStore, agent: string, findings: AuditFinding[]): void {
  store.ensureExists();
  store.withLock(() => {
    const file = store.p("reports/ARCHITECTURE_AUDIT.md");
    const raw = readIfExists(file) ?? "# Architecture Audit\n";
    const lines = [
      `- Audited at: ${nowIso()} by ${agent}`,
      `- Findings: ${findings.length}`,
      "",
    ];
    if (findings.length === 0) {
      lines.push("No semantic drift findings reported.");
    } else {
      for (const f of findings) {
        lines.push(`### [${f.severity.toUpperCase()}] ${f.rule_or_adr}`);
        if (f.evidence.length) lines.push(`- Evidence: ${f.evidence.join(", ")}`);
        lines.push(`- Suggestion: ${f.suggestion}`, "");
      }
    }
    writeAtomic(file, replaceGeneratedSection(raw, "semantic-audit", lines.join("\n")));
    store.appendChangelog(agent, "nodus_audit_report", "AUDIT", `${findings.length} semantic finding(s)`);
  });
}

/**
 * Update a prose section in ARCHITECTURE.md, gated on an accepted ADR (Spec 7.7).
 * Agents cannot edit the `nodus-rules` block directly.
 */
export function updateArchitectureSection(
  store: NodusStore,
  agent: string,
  input: { adr_id: string; section: string; content: string },
): void {
  store.ensureExists();
  if (/```nodus-rules/.test(input.content)) {
    throw new Error("nodus: cannot modify `nodus-rules` directly; propose an ADR with `proposed_rules` instead");
  }
  store.withLock(() => {
    const adr = getAdr(store, input.adr_id);
    if (!adr) throw new Error(`nodus: ADR ${input.adr_id} not found`);
    if (adr.frontmatter.status !== "accepted") {
      throw new Error(`nodus: ADR ${input.adr_id} is "${adr.frontmatter.status}", must be "accepted" to update ARCHITECTURE.md`);
    }
    const file = store.p("ARCHITECTURE.md");
    const raw = readIfExists(file) ?? "# Architecture\n";
    const bodyWithRef = input.content.includes(input.adr_id)
      ? input.content.trim()
      : `${input.content.trim()}\n\n_Ref: ${input.adr_id}_`;
    writeAtomic(file, upsertMarkdownSection(raw, input.section, bodyWithRef));
    store.appendChangelog(agent, "nodus_architecture_update", input.adr_id, `Updated section "${input.section}"`);
  });
}
