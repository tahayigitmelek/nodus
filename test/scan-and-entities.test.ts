import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyScanToInit, scanProject } from "../src/domain/scan.js";
import { autoCloseStaleSessions, listSessions, startSession } from "../src/domain/sessions.js";
import { NodusStore } from "../src/core/store.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodus-scan-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Project scanner & remaining store entities", () => {
  it("scans an existing TS + Python project and populates PROJECT.md on init", () => {
    const root = makeTmp();
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "billing-svc",
        description: "Handles invoices",
        dependencies: { express: "^5.0.0" },
        devDependencies: { typescript: "^5.9.0", vitest: "^3.0.0" },
      }),
    );
    fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
    fs.writeFileSync(path.join(root, "pyproject.toml"), "[project]\ndependencies = ['fastapi', 'pytest']\n");
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "index.ts"), "export {};\n");

    const scan = scanProject(root);
    expect(scan.name).toBe("billing-svc");
    expect(scan.description).toBe("Handles invoices");
    expect(scan.languages).toEqual(["js", "ts", "python"]);
    expect(scan.frameworks).toContain("express");
    expect(scan.frameworks).toContain("fastapi");
    expect(scan.test_runners).toEqual(["vitest", "pytest"]);
    expect(scan.top_dirs).toContain("src");
    expect(scan.entry_points).toContain("index.ts");

    const store = new NodusStore(root);
    store.init({ name: scan.name, description: scan.description });
    applyScanToInit(store, "claude", scan);

    const proj = fs.readFileSync(store.p("PROJECT.md"), "utf8");
    expect(proj).toContain("billing-svc");
    expect(proj).toContain("express, fastapi");
    expect(proj).toContain("vitest, pytest");
  });

  it("manages requirements, milestones, blockers, tech debt, and progress notes", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    const m = store.addMilestone("claude", { title: "v1 Launch", status: "active", target_date: "2026-12-31" });
    expect(m.id).toBe("M-01");
    store.updateMilestone("claude", m.id, { body: "Ship MVP" });
    expect(store.listMilestones()[0].body).toBe("Ship MVP");

    const r = store.addRequirement("claude", { title: "OAuth2 Login", priority: "high", milestone: m.id });
    expect(r.id).toBe("R-001");
    store.updateRequirement("claude", r.id, { status: "done" });
    expect(store.listRequirements()[0].status).toBe("done");

    const b = store.addBlocker("claude", { title: "Missing staging key", severity: "critical" });
    expect(b.id).toBe("B-001");
    store.resolveBlocker("claude", b.id, "Added to vault");
    expect(store.listBlockers()[0].status).toBe("resolved");

    const d = store.addDebt("codex", { title: "Refactor legacy parser", area: "src/parser" });
    expect(d.id).toBe("D-001");
    store.resolveDebt("codex", d.id, "Replaced with AST");
    expect(store.listDebt()[0].status).toBe("resolved");

    store.addProgressNote("claude", "Auth module passed integration tests");
    store.regenerateProgressSummary();
    const prog = fs.readFileSync(store.p("progress/PROGRESS.md"), "utf8");
    expect(prog).toContain("Auth module passed integration tests");
    expect(prog).toContain("M-01 · v1 Launch");
  });

  it("auto-closes open sessions older than 24h", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    const s = startSession(store, { agent: "claude", session_key: "old-key" });
    const file = store.p("sessions", s.filename);
    const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(s.started, oldDate));

    const closed = autoCloseStaleSessions(store);
    expect(closed).toEqual([s.filename]);
    expect(listSessions(store)[0].status).toBe("auto-closed");
  });
});
