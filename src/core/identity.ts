import { execFileSync } from "node:child_process";
import path from "node:path";

const KNOWN: Array<[RegExp, string]> = [
  [/claude/, "claude"],
  [/codex/, "codex"],
  [/antigravity|\bagy\b/, "antigravity"],
  [/gemini/, "gemini"],
  [/cursor/, "cursor"],
  [/copilot/, "copilot"],
  [/windsurf|codeium/, "windsurf"],
  [/cline/, "cline"],
  [/zed/, "zed"],
];

export function normalizeAgent(name: string): string {
  const lower = name.trim().toLowerCase();
  for (const [re, id] of KNOWN) if (re.test(lower)) return id;
  const slug = lower
    .replace(/[-_ ]?(mcp[-_ ]?client|client|cli)$/g, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "unknown";
}

export function resolveAgent(name?: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.NODUS_AGENT?.trim();
  if (fromEnv) return normalizeAgent(fromEnv);
  if (name && name.trim()) return normalizeAgent(name);
  const host = detectHost(env);
  if (host) return normalizeAgent(host);
  return "unknown";
}

const HOSTS = new Set(["claude", "codex", "agy", "antigravity", "gemini", "cursor", "windsurf", "zed", "code", "cline"]);
const RUNTIMES = new Set(["node", "bun", "deno", "python", "python3"]);

export function hostOf(command: string): string | undefined {
  if (/nodusctl|scripts\/nodus\b/.test(command)) return undefined;
  const argv = command.trim().split(/\s+/);
  let exe = path.basename(argv[0] ?? "").replace(/^-/, "").toLowerCase();
  if (RUNTIMES.has(exe)) exe = path.basename(argv[1] ?? "").replace(/\.(m?js|cjs|ts|py)$/, "").toLowerCase();
  return HOSTS.has(exe) ? exe : undefined;
}

let cachedHost: { host?: string; pid?: string } | undefined;

function detectAncestorHost(): { host?: string; pid?: string } {
  if (cachedHost !== undefined) return cachedHost;
  cachedHost = {};
  if (process.platform === "win32") return cachedHost;
  let pid = process.ppid;
  for (let i = 0; i < 12 && pid > 1; i++) {
    let line: string;
    try {
      line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return cachedHost;
    }
    const m = /^(\d+)\s+(.*)$/.exec(line);
    if (!m) return cachedHost;
    const host = hostOf(m[2]);
    if (host) {
      cachedHost = { host, pid: String(pid) };
      return cachedHost;
    }
    pid = Number(m[1]);
  }
  return cachedHost;
}

export function detectHost(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_PROJECT_DIR) return "claude";
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return "codex";
  if (env.ANTIGRAVITY_AGENT || env.AGY_SESSION) return "antigravity";
  return detectAncestorHost().host;
}

/**
 * Resolve session key per Spec 7.5:
 * NODUS_SESSION if set, else host session ID when exposed, else <agent>-<hostPid or process.pid>.
 */
export function resolveSessionKey(
  agent: string,
  explicitKey?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (explicitKey?.trim()) return explicitKey.trim();
  if (env.NODUS_SESSION?.trim()) return env.NODUS_SESSION.trim();
  const hostSession =
    env.CLAUDE_SESSION_ID?.trim() ||
    env.CODEX_THREAD_ID?.trim() ||
    env.AGY_SESSION?.trim() ||
    env.GEMINI_SESSION_ID?.trim();
  if (hostSession) return hostSession;
  const hostPid = detectAncestorHost().pid;
  return `${agent}-${hostPid ?? process.pid}`;
}
