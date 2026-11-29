import { execFileSync } from "node:child_process";

function git(root: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

export function gitHead(root: string): string | undefined {
  return git(root, ["rev-parse", "HEAD"]);
}

export function gitBranch(root: string): string | undefined {
  return git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

export function gitCommitsBetween(root: string, fromHead?: string, toHead?: string): string[] {
  if (!fromHead || !toHead || fromHead === toHead) return [];
  const out = git(root, ["log", "--oneline", `${fromHead}..${toHead}`]);
  return out ? out.split("\n").filter(Boolean) : [];
}

export function gitChangedFiles(root: string, sinceHead?: string): string[] {
  const files = new Set<string>();
  if (sinceHead) {
    const current = gitHead(root);
    if (current && current !== sinceHead) {
      const diff = git(root, ["diff", "--name-only", `${sinceHead}..${current}`]);
      if (diff) for (const f of diff.split("\n")) if (f) files.add(f);
    }
  }
  const status = git(root, ["status", "--porcelain"]);
  if (status) {
    for (const line of status.split("\n")) {
      if (!line) continue;
      const p = line.slice(3).trim();
      const arrow = p.indexOf(" -> ");
      files.add(arrow >= 0 ? p.slice(arrow + 4) : p);
    }
  }
  return [...files].sort();
}
