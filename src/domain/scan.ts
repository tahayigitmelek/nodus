import fs from "node:fs";
import path from "node:path";
import { readIfExists } from "../core/fsutil.js";
import { gitBranch, isGitRepo } from "../core/git.js";
import { NodusStore } from "../core/store.js";

export interface ProjectScan {
  name: string;
  description?: string;
  languages: Array<"js" | "ts" | "python">;
  other_languages: string[];
  frameworks: string[];
  test_runners: string[];
  package_manager?: string;
  top_dirs: string[];
  entry_points: string[];
  has_tsconfig: boolean;
  is_git: boolean;
  git_branch?: string;
}

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".nodus",
  ".shift",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
  "target",
]);

export function scanProject(root: string): ProjectScan {
  const absRoot = path.resolve(root);
  let name = path.basename(absRoot);
  let description: string | undefined;
  const languages = new Set<"js" | "ts" | "python">();
  const otherLangs = new Set<string>();
  const frameworks = new Set<string>();
  const testRunners = new Set<string>();
  let packageManager: string | undefined;

  // Inspect package.json
  const pkgRaw = readIfExists(path.join(absRoot, "package.json"));
  if (pkgRaw) {
    languages.add("js");
    try {
      const pkg = JSON.parse(pkgRaw) as {
        name?: string;
        description?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) name = pkg.name;
      if (pkg.description) description = pkg.description;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.typescript) languages.add("ts");
      for (const fw of ["react", "next", "vue", "svelte", "express", "fastify", "hono", "nestjs", "@modelcontextprotocol/sdk"]) {
        if (deps[fw]) frameworks.add(fw);
      }
      for (const tr of ["vitest", "jest", "mocha", "playwright", "cypress"]) {
        if (deps[tr]) testRunners.add(tr);
      }
    } catch {
      // ignore malformed package.json
    }
    if (fs.existsSync(path.join(absRoot, "pnpm-lock.yaml"))) packageManager = "pnpm";
    else if (fs.existsSync(path.join(absRoot, "yarn.lock"))) packageManager = "yarn";
    else if (fs.existsSync(path.join(absRoot, "bun.lockb")) || fs.existsSync(path.join(absRoot, "bun.lock"))) {
      packageManager = "bun";
    } else if (fs.existsSync(path.join(absRoot, "package-lock.json"))) packageManager = "npm";
  }

  const hasTsconfig = fs.existsSync(path.join(absRoot, "tsconfig.json"));
  if (hasTsconfig) languages.add("ts");

  // Inspect Python manifests
  if (
    fs.existsSync(path.join(absRoot, "pyproject.toml")) ||
    fs.existsSync(path.join(absRoot, "requirements.txt")) ||
    fs.existsSync(path.join(absRoot, "setup.py"))
  ) {
    languages.add("python");
    const pyproj = readIfExists(path.join(absRoot, "pyproject.toml")) ?? "";
    const reqs = readIfExists(path.join(absRoot, "requirements.txt")) ?? "";
    const combined = `${pyproj}\n${reqs}`.toLowerCase();
    for (const fw of ["fastapi", "django", "flask", "starlette"]) {
      if (combined.includes(fw)) frameworks.add(fw);
    }
    if (combined.includes("pytest")) testRunners.add("pytest");
  }

  if (fs.existsSync(path.join(absRoot, "go.mod"))) otherLangs.add("go");
  if (fs.existsSync(path.join(absRoot, "Cargo.toml"))) otherLangs.add("rust");

  // Top-level directories & entry points
  const topDirs: string[] = [];
  const entryPoints: string[] = [];
  if (fs.existsSync(absRoot)) {
    for (const entry of fs.readdirSync(absRoot, { withFileTypes: true })) {
      if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) topDirs.push(entry.name);
      else if (/^(index|main|app|server|cli)\.(ts|js|py|go|rs)$/.test(entry.name)) {
        entryPoints.push(entry.name);
      }
    }
  }

  // Fallback description from README.md first non-heading paragraph
  if (!description) {
    const readme = readIfExists(path.join(absRoot, "README.md"));
    if (readme) {
      const line = readme
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("#") && !l.startsWith("<") && !l.startsWith("![") && !l.startsWith("---"));
      if (line) description = line.slice(0, 200);
    }
  }

  // Quick source extension check in src/ if languages still empty
  if (languages.size === 0 && fs.existsSync(path.join(absRoot, "src"))) {
    for (const f of fs.readdirSync(path.join(absRoot, "src"))) {
      if (f.endsWith(".ts") || f.endsWith(".tsx")) languages.add("ts");
      else if (f.endsWith(".js") || f.endsWith(".jsx")) languages.add("js");
      else if (f.endsWith(".py")) languages.add("python");
    }
  }

  const isGit = isGitRepo(absRoot);
  return {
    name,
    description,
    languages: [...languages],
    other_languages: [...otherLangs],
    frameworks: [...frameworks],
    test_runners: [...testRunners],
    package_manager: packageManager,
    top_dirs: topDirs.sort(),
    entry_points: entryPoints.sort(),
    has_tsconfig: hasTsconfig,
    is_git: isGit,
    git_branch: isGit ? gitBranch(absRoot) : undefined,
  };
}

/**
 * Apply scan findings to freshly initialized PROJECT.md and config.yaml.
 */
export function applyScanToInit(store: NodusStore, agent: string, scan: ProjectScan): void {
  const stackLines = [
    `- Languages: ${[...scan.languages, ...scan.other_languages].join(", ") || "unspecified"}`,
    ...(scan.package_manager ? [`- Package manager: ${scan.package_manager}`] : []),
    ...(scan.frameworks.length ? [`- Frameworks / SDKs: ${scan.frameworks.join(", ")}`] : []),
    ...(scan.test_runners.length ? [`- Test runners: ${scan.test_runners.join(", ")}`] : []),
    ...(scan.top_dirs.length ? [`- Top-level directories: ${scan.top_dirs.join(", ")}`] : []),
  ];
  store.updateProjectSection(agent, "Tech Stack", stackLines.join("\n"));
}
