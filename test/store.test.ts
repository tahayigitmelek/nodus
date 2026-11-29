import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renumberId } from "../src/core/ids.js";
import { NodusStore } from "../src/core/store.js";
import { runSync } from "../src/domain/sync.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodus-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("NodusStore & Markdown preservation", () => {
  it("initializes .nodus/ and preserves human body text byte-for-byte across updates", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    const init = store.init({ name: "Demo", description: "Test project" });
    expect(init.alreadyInitialized).toBe(false);
    expect(fs.existsSync(store.p(".gitignore"))).toBe(true);
    expect(store.config().contract).toBe(1);

    const t1 = store.addTask("claude", {
      title: "First task",
      priority: "high",
      body: "Human note line 1\n\n  Indented   code   here!",
    });
    expect(t1.id).toBe("T-001");

    // Human edits body directly in TASKS.md
    const tasksPath = store.p("planning/TASKS.md");
    const raw = fs.readFileSync(tasksPath, "utf8");
    const edited = raw.replace("Indented   code   here!", "Human   edited   verbatim!");
    fs.writeFileSync(tasksPath, edited);

    // Agent updates status; human body must survive verbatim
    const { task, commit_trailer } = store.updateTask("claude", "T-001", { status: "review" });
    expect(task.status).toBe("review");
    expect(commit_trailer).toBe("Nodus-Task: T-001");
    expect(fs.readFileSync(tasksPath, "utf8")).toContain("Human   edited   verbatim!");
  });

  it("enforces task dependencies on start and moves completed tasks under # Done", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    const t1 = store.addTask("claude", { title: "Base" });
    const t2 = store.addTask("claude", { title: "Dependent", depends_on: [t1.id] });

    expect(store.listTasks({ ready: true }).map((t) => t.id)).toEqual([t1.id]);
    expect(() => store.startTask("claude", t2.id)).toThrow(/unmet dependencies/);

    store.startTask("claude", t1.id);
    store.completeTask("claude", t1.id);

    expect(store.listTasks({ ready: true }).map((t) => t.id)).toEqual([t2.id]);
    expect(fs.readFileSync(store.p("progress/COMPLETED.md"), "utf8")).toContain("T-001");
    const tasksRaw = fs.readFileSync(store.p("planning/TASKS.md"), "utf8");
    expect(tasksRaw.indexOf("# Done")).toBeLessThan(tasksRaw.indexOf("## T-001"));
  });

  it("promotes backlog items and detects/renumbers duplicate IDs via sync", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();

    const b = store.addBacklog("codex", { title: "Later idea" });
    expect(b.status).toBe("backlog");
    const promoted = store.promoteBacklog("codex", b.id);
    expect(promoted.status).toBe("todo");
    expect(store.listBacklog()).toHaveLength(0);
    expect(store.listTasks()).toHaveLength(1);

    // Simulate parallel branch duplicate T-001
    const tasksPath = store.p("planning/TASKS.md");
    const raw = fs.readFileSync(tasksPath, "utf8");
    fs.writeFileSync(
      tasksPath,
      raw.replace("# Done", "## T-001 · Branch B task\n- status: todo\n- priority: low\n\n# Done"),
    );

    const sync1 = runSync(store);
    expect(sync1.ok).toBe(false);
    expect(sync1.errors.some((e) => e.includes("duplicate ID T-001"))).toBe(true);

    const renum = renumberId(store.nodusDir, "T-001");
    expect(renum.newId).toBe("T-002");
    const sync2 = runSync(store);
    expect(sync2.ok).toBe(true);
  });
});
