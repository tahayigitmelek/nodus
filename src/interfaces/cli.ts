import fs from "node:fs";
import readline from "node:readline/promises";
import { decideAdr } from "../domain/adr.js";
import { runRulesAudit } from "../domain/audit.js";
import { buildBrief } from "../domain/brief.js";
import { runHook, type HookFormat } from "./hooks.js";
import { hooksConfig, hooksConfigHint, type HooksHost } from "./hooksconfig.js";
import { renumberId } from "../core/ids.js";
import { runMcpServer } from "./mcp.js";
import { applyScanToInit, scanProject } from "../domain/scan.js";
import { appendSnippet, instructionFiles, SNIPPET } from "./snippet.js";
import { NodusStore } from "../core/store.js";
import { runSync } from "../domain/sync.js";
import { startUiServer } from "./ui.js";

function parseArgs(argv: string[]): { positionals: string[]; flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

async function promptConfirm(id: string, action: "approve" | "reject"): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `nodus: \`nodusctl adr ${action}\` requires an interactive TTY (refused in non-interactive/agent shell).`,
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Type "${id}" to confirm ${action}: `);
    if (answer.trim() !== id) {
      throw new Error(`nodus: confirmation mismatch ("${answer.trim()}" !== "${id}"); aborted.`);
    }
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];
  const root = typeof flags.root === "string" ? flags.root : process.cwd();
  const store = new NodusStore(root);

  if (!cmd || cmd === "help" || flags.help) {
    console.log(`nodusctl — persistent project memory & architecture governance

Commands:
  mcp                                   Run stdio MCP server
  init [--name ...] [--scan]            Initialize .nodus/ (scans existing project by default)
  scan                                  Scan existing project stack and structure
  brief                                 Print token-bounded project brief
  status                                Print sync and project summary
  sync                                  Reconcile derived Markdown & lint references
  audit                                 Run deterministic JS/TS & Python layer audit (exit 1 on violations)
  renumber <ID> [--file <path>]         Renumber a duplicate ID and update references
  adr approve|reject <ID> --by <name>   Human-only ADR decision (requires interactive TTY)
  ui [--open] [--port <n>]              Start or reuse local web UI
  hooks-config <codex|antigravity|gemini> Print hooks JSON snippet
  snippet [--write]                     Print or append AGENTS.md protocol snippet`);
    return;
  }

  if (cmd === "mcp") {
    await runMcpServer(root);
    return;
  }

  if (cmd === "init") {
    const shouldScan = flags["no-scan"] !== true;
    const scan = shouldScan ? scanProject(root) : undefined;
    const res = store.init({
      name: typeof flags.name === "string" ? flags.name : scan?.name,
      description: typeof flags.description === "string" ? flags.description : scan?.description,
    });
    if (scan && !res.alreadyInitialized) {
      applyScanToInit(store, "cli", scan);
    }
    console.log(JSON.stringify({ ...res, scan }, null, 2));
    return;
  }

  if (cmd === "scan") {
    console.log(JSON.stringify(scanProject(root), null, 2));
    return;
  }

  if (cmd === "brief") {
    console.log(buildBrief(store));
    return;
  }

  if (cmd === "status" || cmd === "sync") {
    const rep = runSync(store, { readOnly: cmd === "status" });
    console.log(JSON.stringify(rep, null, 2));
    if (!rep.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "audit") {
    const res = runRulesAudit(store);
    console.log(JSON.stringify(res, null, 2));
    if (res.violations.length > 0) process.exitCode = 1;
    return;
  }

  if (cmd === "renumber") {
    const id = positionals[1];
    if (!id) throw new Error("nodus: usage: nodusctl renumber <ID> [--file <path>]");
    store.ensureExists();
    const res = store.withLock(() =>
      renumberId(store.nodusDir, id, typeof flags.file === "string" ? flags.file : undefined),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "adr") {
    const sub = positionals[1];
    const id = positionals[2];
    if ((sub !== "approve" && sub !== "reject") || !id) {
      throw new Error("nodus: usage: nodusctl adr approve|reject <ID> --by <name> [--note ...]");
    }
    const approver = typeof flags.by === "string" ? flags.by.trim() : "";
    if (!approver) throw new Error("nodus: --by <name> is required");
    await promptConfirm(id, sub);
    const adr = decideAdr(store, {
      id,
      decision: sub === "approve" ? "accepted" : "rejected",
      approver,
      channel: "cli",
      note: typeof flags.note === "string" ? flags.note : undefined,
    });
    console.log(`${adr.frontmatter.id} -> ${adr.frontmatter.status} (by ${approver})`);
    return;
  }

  if (cmd === "ui") {
    const port = typeof flags.port === "string" ? Number(flags.port) : undefined;
    const ui = await startUiServer(store, { port, open: Boolean(flags.open) });
    console.log(ui.url);
    if (!ui.reused) {
      // Keep process alive while server runs
      await new Promise(() => {});
    }
    return;
  }

  if (cmd === "hook") {
    const hookName = positionals[1] ?? "";
    const stdinText = fs.readFileSync(0, "utf8");
    const res = runHook(hookName, {
      root,
      agent: typeof flags.agent === "string" ? flags.agent : undefined,
      format: (typeof flags.format === "string" ? flags.format : "claude") as HookFormat,
      stdinText,
    });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    process.exitCode = res.code;
    return;
  }

  if (cmd === "hooks-config") {
    const host = positionals[1] as HooksHost | undefined;
    if (host !== "codex" && host !== "antigravity" && host !== "gemini") {
      throw new Error("nodus: usage: nodusctl hooks-config <codex|antigravity|gemini>");
    }
    console.error(hooksConfigHint(host));
    console.log(hooksConfig(host, process.argv[1] ?? "nodusctl"));
    return;
  }

  if (cmd === "snippet") {
    if (flags.write) {
      const files = instructionFiles(root, positionals.slice(1));
      for (const f of files) console.log(appendSnippet(f));
    } else {
      console.log(SNIPPET);
    }
    return;
  }

  throw new Error(`nodus: unknown command "${cmd}"`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
