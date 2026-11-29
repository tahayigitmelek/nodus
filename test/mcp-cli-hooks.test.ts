import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runHook } from "../src/interfaces/hooks.js";
import { hooksConfig } from "../src/interfaces/hooksconfig.js";
import { createNodusMcpServer } from "../src/interfaces/mcp.js";
import { appendSnippet } from "../src/interfaces/snippet.js";
import { NodusStore } from "../src/core/store.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodus-e2e-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("MCP server, hooks, snippets & CLI", () => {
  it("runs MCP tools end-to-end and does NOT expose any ADR approve/reject tool", async () => {
    const root = makeTmp();
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "mcp-demo" }));

    const server = createNodusMcpServer(root);
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain("nodus_init");
    expect(names).toContain("nodus_scan");
    expect(names).toContain("nodus_adr_propose");
    expect(names.some((n) => /approve|reject/.test(n))).toBe(false);

    const initRes = await client.callTool({ name: "nodus_init", arguments: {} });
    const initText = (initRes.content as Array<{ text: string }>)[0].text;
    expect(JSON.parse(initText).scan.name).toBe("mcp-demo");

    await client.callTool({ name: "nodus_milestone_add", arguments: { title: "M1", status: "active" } });
    const tRes = await client.callTool({
      name: "nodus_task_add",
      arguments: { title: "Wire MCP", milestone: "M-01", priority: "high" },
    });
    const task = JSON.parse((tRes.content as Array<{ text: string }>)[0].text);
    expect(task.id).toBe("T-001");

    await client.callTool({ name: "nodus_task_start", arguments: { id: "T-001" } });
    await client.callTool({ name: "nodus_task_complete", arguments: { id: "T-001" } });

    const statusRes = await client.callTool({ name: "nodus_status", arguments: {} });
    const status = JSON.parse((statusRes.content as Array<{ text: string }>)[0].text);
    expect(status.tasks.done).toBe(1);
    expect(status.sync.ok).toBe(true);

    await client.close();
    await server.close();
  });

  it("handles session-start, pre-tool-use, and session-end hooks across host formats", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init({ name: "HookApp" });

    const startRes = runHook("session-start", {
      root,
      agent: "claude",
      format: "claude",
      stdinText: JSON.stringify({ session_id: "claude-s1" }),
    });
    expect(startRes.code).toBe(0);
    expect(JSON.parse(startRes.stdout).hookSpecificOutput.additionalContext).toContain("# nodus brief");

    const denyClaude = runHook("pre-tool-use", {
      root,
      format: "claude",
      stdinText: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "nodusctl adr approve ADR-0001 --by claude" },
      }),
    });
    expect(JSON.parse(denyClaude.stdout).hookSpecificOutput.permissionDecision).toBe("deny");

    const denyAgy = runHook("pre-tool-use", {
      root,
      format: "antigravity",
      stdinText: JSON.stringify({
        tool_name: "write_to_file",
        tool_input: { TargetFile: "/repo/.nodus/decisions/APPROVALS.md", CodeContent: "x" },
      }),
    });
    expect(denyAgy.code).toBe(2);

    const endRes = runHook("session-end", {
      root,
      agent: "claude",
      stdinText: JSON.stringify({ session_id: "claude-s1" }),
    });
    expect(endRes.code).toBe(0);
  });

  it("generates host hooks configs and appends AGENTS.md snippet idempotently", () => {
    expect(JSON.parse(hooksConfig("codex", "/bin/nodusctl")).hooks.PreToolUse).toBeTruthy();
    expect(JSON.parse(hooksConfig("antigravity", "/bin/nodusctl")).nodus.SessionStart).toBeTruthy();
    expect(JSON.parse(hooksConfig("gemini", "/bin/nodusctl")).hooks.BeforeTool).toBeTruthy();

    const root = makeTmp();
    const agentsFile = path.join(root, "AGENTS.md");
    expect(appendSnippet(agentsFile)).toContain("Added");
    expect(appendSnippet(agentsFile)).toContain("already has");
  });

  it("runs built CLI commands and refuses non-TTY adr approve", () => {
    const cli = path.resolve(process.cwd(), "dist/nodusctl.mjs");
    if (!fs.existsSync(cli)) return;
    const root = makeTmp();

    execFileSync(process.execPath, [cli, "init", "--root", root, "--name", "CliProj"], { encoding: "utf8" });
    const scanOut = execFileSync(process.execPath, [cli, "scan", "--root", root], { encoding: "utf8" });
    expect(JSON.parse(scanOut).is_git).toBe(false);

    // Non-TTY adr approve must fail
    let failed = false;
    try {
      execFileSync(process.execPath, [cli, "adr", "approve", "ADR-0001", "--by", "agent", "--root", root], {
        stdio: "pipe",
      });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});
