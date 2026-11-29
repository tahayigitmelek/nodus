import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decideAdr, getAdr, proposeAdr } from "../src/domain/adr.js";
import { runRulesAudit, updateArchitectureSection } from "../src/domain/audit.js";
import { checkPreToolUse } from "../src/interfaces/hooks.js";
import { NodusStore } from "../src/core/store.js";
import { runSync } from "../src/domain/sync.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodus-adr-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("ADR governance, hooks gate & architecture audit", () => {
  it("governs ADR approval, rules_base hash check, supersession, and APPROVALS.md verification", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    const adr1 = proposeAdr(store, "claude", {
      title: "Use layered architecture",
      context: "Need clear boundaries",
      decision: "Separate ui, domain, db",
      affects_architecture: true,
      proposed_rules: `layers:\n  ui: ["src/ui/**"]\n  domain: ["src/domain/**"]\n  db: ["src/db/**"]\nforbid:\n  - ui -> db\n`,
    });
    expect(adr1.frontmatter.status).toBe("proposed");

    // Cannot update ARCHITECTURE.md while ADR is still proposed
    expect(() =>
      updateArchitectureSection(store, "claude", {
        adr_id: adr1.frontmatter.id,
        section: "Layers",
        content: "UI must not import DB.",
      }),
    ).toThrow(/must be "accepted"/);

    // Human approves via CLI/UI path
    const accepted = decideAdr(store, {
      id: adr1.frontmatter.id,
      decision: "accepted",
      approver: "taha",
      channel: "cli",
      note: "LGTM",
    });
    expect(accepted.frontmatter.status).toBe("accepted");
    expect(fs.readFileSync(store.p("ARCHITECTURE.md"), "utf8")).toContain("ui -> db");
    expect(fs.readFileSync(store.p("decisions/APPROVALS.md"), "utf8")).toContain("sha256:");

    // Now prose update works
    updateArchitectureSection(store, "claude", {
      adr_id: adr1.frontmatter.id,
      section: "Layers",
      content: "UI must not import DB.",
    });
    expect(runSync(store).ok).toBe(true);

    // Propose superseding ADR with stale rules_base
    const adr2 = proposeAdr(store, "codex", {
      title: "Supersede layers",
      context: "Change layers",
      decision: "Allow ui -> db",
      supersedes: adr1.frontmatter.id,
      proposed_rules: `layers:\n  ui: ["src/ui/**"]\nforbid: []\n`,
    });

    // Simulate concurrent rules change in ARCHITECTURE.md
    const archPath = store.p("ARCHITECTURE.md");
    fs.writeFileSync(archPath, fs.readFileSync(archPath, "utf8").replace("ui -> db", "domain -> ui"));
    expect(() =>
      decideAdr(store, { id: adr2.frontmatter.id, decision: "accepted", approver: "taha", channel: "ui" }),
    ).toThrow(/rules changed since proposal/);
    expect(getAdr(store, adr2.frontmatter.id)?.frontmatter.status).toBe("proposed");
  });

  it("blocks agent attempts to bypass ADR approval via PreToolUse hook", () => {
    expect(
      checkPreToolUse({
        tool_name: "Bash",
        tool_input: { command: "nodusctl adr approve ADR-0001 --by claude" },
      }),
    ).toMatch(/human-only/);

    expect(
      checkPreToolUse({
        tool_name: "Write",
        tool_input: { file_path: "/proj/.nodus/decisions/APPROVALS.md", content: "fake" },
      }),
    ).toMatch(/APPROVALS\.md/);

    expect(
      checkPreToolUse({
        tool_name: "Edit",
        tool_input: {
          file_path: "/proj/.nodus/decisions/ADR-0001-foo.md",
          new_string: "status: accepted",
        },
      }),
    ).toMatch(/cannot change ADR status/);

    // Normal edits are allowed
    expect(
      checkPreToolUse({
        tool_name: "Edit",
        tool_input: { file_path: "/proj/src/index.ts", new_string: "console.log(1)" },
      }),
    ).toBeUndefined();
  });

  it("detects forbidden JS/TS (with tsconfig paths) and Python imports in runRulesAudit", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    fs.writeFileSync(
      store.p("ARCHITECTURE.md"),
      `# Architecture\n\n\`\`\`nodus-rules\nlayers:\n  ui: ["src/ui/**"]\n  db: ["src/db/**"]\nforbid:\n  - ui -> db\n\`\`\`\n`,
    );
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@db/*": ["src/db/*"] } } }),
    );
    fs.mkdirSync(path.join(root, "src/ui"), { recursive: true });
    fs.mkdirSync(path.join(root, "src/db"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/db/repo.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(root, "src/ui/view.ts"), `import { x } from "@db/repo";\nconsole.log(x);\n`);
    fs.writeFileSync(path.join(root, "src/db/models.py"), "X = 1\n");
    fs.writeFileSync(path.join(root, "src/ui/screen.py"), "from src.db.models import X\n");

    const audit = runRulesAudit(store);
    expect(audit.rules_defined).toBe(true);
    expect(audit.violations).toHaveLength(2);
    expect(audit.violations.map((v) => v.fromFile).sort()).toEqual(["src/ui/screen.py", "src/ui/view.ts"]);
  });
});
