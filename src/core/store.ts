import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig, DEFAULT_CONFIG } from "./config.js";
import { nowIso, readIfExists, todayIso, withMutex, writeAtomic } from "./fsutil.js";
import { nextId } from "./ids.js";
import {
  formatBlock,
  formatCsvList,
  parseBlocksFile,
  parseCsvList,
  replaceGeneratedSection,
  upsertMarkdownSection,
} from "./markdown.js";
import type {
  Blocker,
  BlockerStatus,
  DebtItem,
  DebtStatus,
  MdBlock,
  Milestone,
  MilestoneStatus,
  NodusConfig,
  Priority,
  Requirement,
  RequirementStatus,
  Task,
  TaskStatus,
} from "./types.js";

const TASK_META_ORDER = ["status", "priority", "milestone", "owner", "depends_on", "adrs", "created", "updated"];
const MILESTONE_META_ORDER = ["status", "target_date", "created", "updated"];
const REQ_META_ORDER = ["status", "priority", "milestone", "created", "updated"];
const BLOCKER_META_ORDER = ["status", "severity", "tasks", "owner", "created", "resolved"];
const DEBT_META_ORDER = ["status", "severity", "area", "tasks", "created", "resolved"];

export class NodusStore {
  readonly root: string;
  readonly nodusDir: string;
  readonly runtimeDir: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    this.nodusDir = path.join(this.root, ".nodus");
    this.runtimeDir = path.join(this.nodusDir, ".runtime");
  }

  exists(): boolean {
    return fs.existsSync(this.nodusDir);
  }

  ensureExists(): void {
    if (!this.exists()) {
      throw new Error(`nodus: not initialized in ${this.root} (run nodus_init or nodusctl init)`);
    }
  }

  config(): NodusConfig {
    return loadConfig(this.nodusDir);
  }

  p(...parts: string[]): string {
    return path.join(this.nodusDir, ...parts);
  }

  withLock<T>(fn: () => T): T {
    return withMutex(this.runtimeDir, fn);
  }

  init(opts: { name?: string; description?: string } = {}): { created: string[]; alreadyInitialized: boolean } {
    const already = this.exists();
    const projectName = opts.name?.trim() || path.basename(this.root);
    const desc = opts.description?.trim() || "Describe the project goals, scope, and key constraints here.";
    const created: string[] = [];

    const ensureFile = (rel: string, content: string) => {
      const full = this.p(rel);
      if (!fs.existsSync(full)) {
        writeAtomic(full, content);
        created.push(rel);
      }
    };

    fs.mkdirSync(this.runtimeDir, { recursive: true });
    fs.mkdirSync(this.p("decisions"), { recursive: true });
    fs.mkdirSync(this.p("sessions"), { recursive: true });

    ensureFile(".gitignore", ".runtime/\n");
    if (!fs.existsSync(this.p("config.yaml"))) {
      saveConfig(this.nodusDir, structuredClone(DEFAULT_CONFIG));
      created.push("config.yaml");
    }

    ensureFile(
      "PROJECT.md",
      `# ${projectName}\n\n## Overview\n\n${desc}\n\n## Tech Stack\n\n- Language / Runtime:\n- Framework:\n- Storage:\n\n## Conventions\n\n- Document architectural changes via ADRs before modifying architecture rules.\n`,
    );

    ensureFile(
      "REQUIREMENTS.md",
      `# Requirements\n\nFunctional and non-functional requirements tracked as \`R-xxx\` blocks.\n`,
    );

    ensureFile(
      "ARCHITECTURE.md",
      `# Architecture\n\n## Overview\n\nDescribe the high-level system boundaries and module responsibilities.\n\n## Dependency Rules\n\n\`\`\`nodus-rules\nlayers: {}\nforbid: []\n\`\`\`\n`,
    );

    ensureFile(
      "planning/ROADMAP.md",
      `# Roadmap\n\n<!-- nodus:begin roadmap-table -->\n_No milestones yet._\n<!-- nodus:end roadmap-table -->\n`,
    );

    ensureFile("planning/TASKS.md", `# Tasks\n\n# Done\n`);
    ensureFile("planning/BACKLOG.md", `# Backlog\n\nFuture ideas and unscheduled work items.\n`);

    ensureFile(
      "progress/PROGRESS.md",
      `# Progress\n\n<!-- nodus:begin progress-summary -->\n_No tasks recorded yet._\n<!-- nodus:end progress-summary -->\n\n## Notes\n`,
    );

    ensureFile(
      "progress/COMPLETED.md",
      `# Completed Tasks\n\n<!-- nodus:begin completed-tasks -->\n_No completed tasks yet._\n<!-- nodus:end completed-tasks -->\n`,
    );

    ensureFile(
      "progress/CHANGELOG.md",
      `# Changelog\n\n<!-- nodus:begin changelog -->\n<!-- nodus:end changelog -->\n`,
    );

    ensureFile("progress/BLOCKERS.md", `# Blockers\n`);
    ensureFile("decisions/APPROVALS.md", `# ADR Approvals\n\nHuman approval ledger. Do not edit manually.\n`);
    ensureFile("reports/TECHNICAL_DEBT.md", `# Technical Debt\n`);
    ensureFile(
      "reports/ARCHITECTURE_AUDIT.md",
      `# Architecture Audit\n\n_No audit run yet._\n`,
    );

    return { created, alreadyInitialized: already };
  }

  appendChangelog(agent: string, tool: string, entityId: string, summary: string): void {
    const file = this.p("progress/CHANGELOG.md");
    const raw = readIfExists(file) ?? "# Changelog\n\n<!-- nodus:begin changelog -->\n<!-- nodus:end changelog -->\n";
    const line = `- ${nowIso().slice(0, 16).replace("T", " ")} | ${agent} | ${tool} | ${entityId} | ${summary.replace(/\s+/g, " ").trim()}`;
    const begin = "<!-- nodus:begin changelog -->";
    const end = "<!-- nodus:end changelog -->";
    const sIdx = raw.indexOf(begin);
    const eIdx = raw.indexOf(end);
    let existing = "";
    if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
      existing = raw.slice(sIdx + begin.length, eIdx).trim();
    }
    const nextBody = existing ? `${existing}\n${line}` : line;
    writeAtomic(file, replaceGeneratedSection(raw, "changelog", nextBody));
  }

  // --- Project ---

  updateProjectSection(agent: string, section: string, content: string): void {
    this.ensureExists();
    this.withLock(() => {
      const file = this.p("PROJECT.md");
      const raw = readIfExists(file) ?? "# Project\n";
      writeAtomic(file, upsertMarkdownSection(raw, section, content));
      this.appendChangelog(agent, "nodus_project_update", "PROJECT", `Updated section "${section}"`);
    });
  }

  // --- Requirements ---

  listRequirements(): Requirement[] {
    const raw = readIfExists(this.p("REQUIREMENTS.md")) ?? "";
    return parseBlocksFile(raw).blocks.map(({ block }) => blockToRequirement(block));
  }

  addRequirement(
    agent: string,
    input: { title: string; priority?: Priority; status?: RequirementStatus; milestone?: string; body?: string },
  ): Requirement {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("REQUIREMENTS.md");
      const raw = readIfExists(file) ?? "# Requirements\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, "R");
      const today = todayIso();
      const req: Requirement = {
        id,
        title: input.title.trim(),
        status: input.status ?? "active",
        priority: input.priority ?? "medium",
        milestone: input.milestone?.trim() || undefined,
        created: today,
        updated: today,
        body: (input.body ?? "").trim(),
      };
      const blocks = [...parsed.blocks.map((b) => b.block), requirementToBlock(req)];
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Requirements", blocks, REQ_META_ORDER));
      this.appendChangelog(agent, "nodus_requirement_add", id, req.title);
      return req;
    });
  }

  updateRequirement(
    agent: string,
    id: string,
    patch: { title?: string; status?: RequirementStatus; priority?: Priority; milestone?: string; body?: string },
  ): Requirement {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("REQUIREMENTS.md");
      const raw = readIfExists(file) ?? "";
      const parsed = parseBlocksFile(raw);
      const entry = parsed.blocks.find((b) => b.block.id === id);
      if (!entry) throw new Error(`nodus: requirement ${id} not found`);
      const req = blockToRequirement(entry.block);
      if (patch.title !== undefined) req.title = patch.title.trim();
      if (patch.status !== undefined) req.status = patch.status;
      if (patch.priority !== undefined) req.priority = patch.priority;
      if (patch.milestone !== undefined) req.milestone = patch.milestone.trim() || undefined;
      if (patch.body !== undefined) req.body = patch.body.trim();
      req.updated = todayIso();
      const updated = parsed.blocks.map((b) => (b.block.id === id ? requirementToBlock(req) : b.block));
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Requirements", updated, REQ_META_ORDER));
      this.appendChangelog(agent, "nodus_requirement_update", id, `status=${req.status}`);
      return req;
    });
  }

  // --- Milestones / Roadmap ---

  listMilestones(): Milestone[] {
    const raw = readIfExists(this.p("planning/ROADMAP.md")) ?? "";
    return parseBlocksFile(raw).blocks.map(({ block }) => blockToMilestone(block));
  }

  addMilestone(
    agent: string,
    input: { title: string; status?: MilestoneStatus; target_date?: string; body?: string },
  ): Milestone {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/ROADMAP.md");
      const raw = readIfExists(file) ?? "# Roadmap\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, "M");
      const today = todayIso();
      const m: Milestone = {
        id,
        title: input.title.trim(),
        status: input.status ?? "planned",
        target_date: input.target_date?.trim() || undefined,
        created: today,
        updated: today,
        body: (input.body ?? "").trim(),
      };
      const blocks = [...parsed.blocks.map((b) => b.block), milestoneToBlock(m)];
      const rendered = this.renderRoadmapContent(parsed.preamble, blocks);
      writeAtomic(file, rendered);
      this.appendChangelog(agent, "nodus_milestone_add", id, m.title);
      return m;
    });
  }

  updateMilestone(
    agent: string,
    id: string,
    patch: { title?: string; status?: MilestoneStatus; target_date?: string; body?: string },
  ): Milestone {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/ROADMAP.md");
      const raw = readIfExists(file) ?? "";
      const parsed = parseBlocksFile(raw);
      const entry = parsed.blocks.find((b) => b.block.id === id);
      if (!entry) throw new Error(`nodus: milestone ${id} not found`);
      const m = blockToMilestone(entry.block);
      if (patch.title !== undefined) m.title = patch.title.trim();
      if (patch.status !== undefined) m.status = patch.status;
      if (patch.target_date !== undefined) m.target_date = patch.target_date.trim() || undefined;
      if (patch.body !== undefined) m.body = patch.body.trim();
      m.updated = todayIso();
      const blocks = parsed.blocks.map((b) => (b.block.id === id ? milestoneToBlock(m) : b.block));
      writeAtomic(file, this.renderRoadmapContent(parsed.preamble, blocks));
      this.appendChangelog(agent, "nodus_milestone_update", id, `status=${m.status}`);
      return m;
    });
  }

  renderRoadmapTable(milestones: Milestone[], tasks: Task[]): string {
    if (!milestones.length) return "_No milestones yet._";
    const rows = [
      "| ID | Title | Status | Target | Progress |",
      "|---|---|---|---|---|",
      ...milestones.map((m) => {
        const mTasks = tasks.filter((t) => t.milestone === m.id && t.status !== "cancelled");
        const done = mTasks.filter((t) => t.status === "done").length;
        const pct = mTasks.length ? `${done}/${mTasks.length} (${Math.round((done / mTasks.length) * 100)}%)` : "0/0";
        return `| ${m.id} | ${m.title} | ${m.status} | ${m.target_date ?? "-"} | ${pct} |`;
      }),
    ];
    return rows.join("\n");
  }

  private renderRoadmapContent(preamble: string, blocks: MdBlock[]): string {
    const tasks = this.listTasks();
    const milestones = blocks.map(blockToMilestone);
    const basePreamble = replaceGeneratedSection(
      preamble || "# Roadmap",
      "roadmap-table",
      this.renderRoadmapTable(milestones, tasks),
    );
    return renderSimpleBlocksFile(basePreamble.trimEnd(), blocks, MILESTONE_META_ORDER);
  }

  // --- Tasks & Backlog ---

  listTasks(filters: { status?: TaskStatus; milestone?: string; ready?: boolean; owner?: string } = {}): Task[] {
    const raw = readIfExists(this.p("planning/TASKS.md")) ?? "";
    const all = parseBlocksFile(raw).blocks.map(({ block }) => blockToTask(block));
    return filterTasks(all, all, filters);
  }

  listBacklog(): Task[] {
    const raw = readIfExists(this.p("planning/BACKLOG.md")) ?? "";
    return parseBlocksFile(raw).blocks.map(({ block }) => blockToTask(block));
  }

  getTask(id: string): Task | undefined {
    return this.listTasks().find((t) => t.id === id) ?? this.listBacklog().find((t) => t.id === id);
  }

  unmetDependencies(task: Task, allTasks?: Task[]): string[] {
    const all = allTasks ?? this.listTasks();
    const byId = new Map(all.map((t) => [t.id, t]));
    return task.depends_on.filter((depId) => byId.get(depId)?.status !== "done");
  }

  isTaskReady(task: Task, allTasks?: Task[]): boolean {
    return task.status === "todo" && this.unmetDependencies(task, allTasks).length === 0;
  }

  addTask(
    agent: string,
    input: {
      title: string;
      status?: Exclude<TaskStatus, "backlog">;
      priority?: Priority;
      milestone?: string;
      owner?: string;
      depends_on?: string[];
      adrs?: string[];
      body?: string;
      prefix?: "T" | "U";
    },
  ): Task {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/TASKS.md");
      const raw = readIfExists(file) ?? "# Tasks\n\n# Done\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, input.prefix ?? "T");
      const today = todayIso();
      const task: Task = {
        id,
        title: input.title.trim(),
        status: input.status ?? "todo",
        priority: input.priority ?? "medium",
        milestone: input.milestone?.trim() || undefined,
        owner: input.owner?.trim() || undefined,
        depends_on: input.depends_on ?? [],
        adrs: input.adrs ?? [],
        created: today,
        updated: today,
        body: (input.body ?? "").trim(),
      };
      const tasks = [...parsed.blocks.map((b) => blockToTask(b.block)), task];
      writeAtomic(file, renderTasksFile(parsed.preamble, tasks));
      this.appendChangelog(agent, "nodus_task_add", id, task.title);
      return task;
    });
  }

  updateTask(
    agent: string,
    id: string,
    patch: {
      title?: string;
      status?: TaskStatus;
      priority?: Priority;
      milestone?: string;
      owner?: string;
      depends_on?: string[];
      adrs?: string[];
      body?: string;
    },
  ): { task: Task; commit_trailer: string } {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/TASKS.md");
      const raw = readIfExists(file) ?? "# Tasks\n\n# Done\n";
      const parsed = parseBlocksFile(raw);
      const tasks = parsed.blocks.map((b) => blockToTask(b.block));
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new Error(`nodus: task ${id} not found in TASKS.md`);
      const t = { ...tasks[idx] };
      if (patch.title !== undefined) t.title = patch.title.trim();
      if (patch.status !== undefined) t.status = patch.status;
      if (patch.priority !== undefined) t.priority = patch.priority;
      if (patch.milestone !== undefined) t.milestone = patch.milestone.trim() || undefined;
      if (patch.owner !== undefined) t.owner = patch.owner.trim() || undefined;
      if (patch.depends_on !== undefined) t.depends_on = patch.depends_on;
      if (patch.adrs !== undefined) t.adrs = patch.adrs;
      if (patch.body !== undefined) t.body = patch.body.trim();
      t.updated = todayIso();
      tasks[idx] = t;
      writeAtomic(file, renderTasksFile(parsed.preamble, tasks));
      this.appendChangelog(agent, "nodus_task_update", id, `status=${t.status}`);
      return { task: t, commit_trailer: `Nodus-Task: ${id}` };
    });
  }

  startTask(agent: string, id: string): { task: Task; commit_trailer: string } {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/TASKS.md");
      const raw = readIfExists(file) ?? "# Tasks\n\n# Done\n";
      const parsed = parseBlocksFile(raw);
      const tasks = parsed.blocks.map((b) => blockToTask(b.block));
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new Error(`nodus: task ${id} not found in TASKS.md`);
      const t = { ...tasks[idx] };
      const unmet = this.unmetDependencies(t, tasks);
      if (unmet.length) {
        throw new Error(`nodus: cannot start ${id}; unmet dependencies: ${unmet.join(", ")}`);
      }
      t.status = "in_progress";
      t.owner = agent;
      t.updated = todayIso();
      tasks[idx] = t;
      writeAtomic(file, renderTasksFile(parsed.preamble, tasks));
      this.appendChangelog(agent, "nodus_task_start", id, `started by ${agent}`);
      return { task: t, commit_trailer: `Nodus-Task: ${id}` };
    });
  }

  completeTask(agent: string, id: string): { task: Task; commit_trailer: string } {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/TASKS.md");
      const raw = readIfExists(file) ?? "# Tasks\n\n# Done\n";
      const parsed = parseBlocksFile(raw);
      const tasks = parsed.blocks.map((b) => blockToTask(b.block));
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new Error(`nodus: task ${id} not found in TASKS.md`);
      const t = { ...tasks[idx] };
      t.status = "done";
      if (!t.owner) t.owner = agent;
      t.updated = todayIso();
      tasks[idx] = t;
      writeAtomic(file, renderTasksFile(parsed.preamble, tasks));
      this.regenerateCompleted(tasks);
      this.appendChangelog(agent, "nodus_task_complete", id, t.title);
      return { task: t, commit_trailer: `Nodus-Task: ${id}` };
    });
  }

  regenerateCompleted(tasks?: Task[]): void {
    const all = tasks ?? this.listTasks();
    const done = all.filter((t) => t.status === "done");
    const file = this.p("progress/COMPLETED.md");
    const raw =
      readIfExists(file) ??
      "# Completed Tasks\n\n<!-- nodus:begin completed-tasks -->\n<!-- nodus:end completed-tasks -->\n";
    const body = done.length
      ? [
          "| ID | Title | Completed | Owner | Milestone |",
          "|---|---|---|---|---|",
          ...done.map((t) => `| ${t.id} | ${t.title} | ${t.updated} | ${t.owner ?? "-"} | ${t.milestone ?? "-"} |`),
        ].join("\n")
      : "_No completed tasks yet._";
    writeAtomic(file, replaceGeneratedSection(raw, "completed-tasks", body));
  }

  addBacklog(
    agent: string,
    input: { title: string; priority?: Priority; milestone?: string; adrs?: string[]; body?: string },
  ): Task {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("planning/BACKLOG.md");
      const raw = readIfExists(file) ?? "# Backlog\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, "T");
      const today = todayIso();
      const item: Task = {
        id,
        title: input.title.trim(),
        status: "backlog",
        priority: input.priority ?? "medium",
        milestone: input.milestone?.trim() || undefined,
        depends_on: [],
        adrs: input.adrs ?? [],
        created: today,
        updated: today,
        body: (input.body ?? "").trim(),
      };
      const blocks = [...parsed.blocks.map((b) => b.block), taskToBlock(item)];
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Backlog", blocks, TASK_META_ORDER));
      this.appendChangelog(agent, "nodus_backlog_add", id, item.title);
      return item;
    });
  }

  promoteBacklog(agent: string, id: string, milestone?: string): Task {
    this.ensureExists();
    return this.withLock(() => {
      const backlogFile = this.p("planning/BACKLOG.md");
      const bRaw = readIfExists(backlogFile) ?? "";
      const bParsed = parseBlocksFile(bRaw);
      const idx = bParsed.blocks.findIndex((b) => b.block.id === id);
      if (idx === -1) throw new Error(`nodus: backlog item ${id} not found in BACKLOG.md`);
      const promoted = blockToTask(bParsed.blocks[idx].block);
      promoted.status = "todo";
      if (milestone !== undefined) promoted.milestone = milestone.trim() || undefined;
      promoted.updated = todayIso();

      const remaining = bParsed.blocks.filter((_, i) => i !== idx).map((b) => b.block);
      writeAtomic(backlogFile, renderSimpleBlocksFile(bParsed.preamble || "# Backlog", remaining, TASK_META_ORDER));

      const tasksFile = this.p("planning/TASKS.md");
      const tRaw = readIfExists(tasksFile) ?? "# Tasks\n\n# Done\n";
      const tParsed = parseBlocksFile(tRaw);
      const tasks = [...tParsed.blocks.map((b) => blockToTask(b.block)), promoted];
      writeAtomic(tasksFile, renderTasksFile(tParsed.preamble, tasks));

      this.appendChangelog(agent, "nodus_backlog_promote", id, promoted.title);
      return promoted;
    });
  }

  // --- Blockers, Tech Debt, Progress Notes ---

  listBlockers(): Blocker[] {
    const raw = readIfExists(this.p("progress/BLOCKERS.md")) ?? "";
    return parseBlocksFile(raw).blocks.map(({ block }) => blockToBlocker(block));
  }

  addBlocker(
    agent: string,
    input: { title: string; severity?: Priority; tasks?: string[]; body?: string },
  ): Blocker {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("progress/BLOCKERS.md");
      const raw = readIfExists(file) ?? "# Blockers\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, "B");
      const b: Blocker = {
        id,
        title: input.title.trim(),
        status: "open",
        severity: input.severity ?? "high",
        tasks: input.tasks ?? [],
        owner: agent,
        created: todayIso(),
        body: (input.body ?? "").trim(),
      };
      const blocks = [...parsed.blocks.map((x) => x.block), blockerToBlock(b)];
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Blockers", blocks, BLOCKER_META_ORDER));
      this.appendChangelog(agent, "nodus_blocker_add", id, b.title);
      return b;
    });
  }

  resolveBlocker(agent: string, id: string, note?: string): Blocker {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("progress/BLOCKERS.md");
      const raw = readIfExists(file) ?? "";
      const parsed = parseBlocksFile(raw);
      const entry = parsed.blocks.find((x) => x.block.id === id);
      if (!entry) throw new Error(`nodus: blocker ${id} not found`);
      const b = blockToBlocker(entry.block);
      b.status = "resolved";
      b.resolved = todayIso();
      if (note?.trim()) {
        b.body = b.body ? `${b.body}\n\nResolved (${todayIso()} by ${agent}): ${note.trim()}` : `Resolved: ${note.trim()}`;
      }
      const blocks = parsed.blocks.map((x) => (x.block.id === id ? blockerToBlock(b) : x.block));
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Blockers", blocks, BLOCKER_META_ORDER));
      this.appendChangelog(agent, "nodus_blocker_resolve", id, b.title);
      return b;
    });
  }

  listDebt(): DebtItem[] {
    const raw = readIfExists(this.p("reports/TECHNICAL_DEBT.md")) ?? "";
    return parseBlocksFile(raw).blocks.map(({ block }) => blockToDebt(block));
  }

  addDebt(
    agent: string,
    input: { title: string; severity?: Priority; area?: string; tasks?: string[]; body?: string },
  ): DebtItem {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("reports/TECHNICAL_DEBT.md");
      const raw = readIfExists(file) ?? "# Technical Debt\n";
      const parsed = parseBlocksFile(raw);
      const id = nextId(this.nodusDir, "D");
      const d: DebtItem = {
        id,
        title: input.title.trim(),
        status: "open",
        severity: input.severity ?? "medium",
        area: input.area?.trim() || undefined,
        tasks: input.tasks ?? [],
        created: todayIso(),
        body: (input.body ?? "").trim(),
      };
      const blocks = [...parsed.blocks.map((x) => x.block), debtToBlock(d)];
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Technical Debt", blocks, DEBT_META_ORDER));
      this.appendChangelog(agent, "nodus_debt_add", id, d.title);
      return d;
    });
  }

  resolveDebt(agent: string, id: string, note?: string): DebtItem {
    this.ensureExists();
    return this.withLock(() => {
      const file = this.p("reports/TECHNICAL_DEBT.md");
      const raw = readIfExists(file) ?? "";
      const parsed = parseBlocksFile(raw);
      const entry = parsed.blocks.find((x) => x.block.id === id);
      if (!entry) throw new Error(`nodus: tech debt ${id} not found`);
      const d = blockToDebt(entry.block);
      d.status = "resolved";
      d.resolved = todayIso();
      if (note?.trim()) {
        d.body = d.body ? `${d.body}\n\nResolved (${todayIso()} by ${agent}): ${note.trim()}` : `Resolved: ${note.trim()}`;
      }
      const blocks = parsed.blocks.map((x) => (x.block.id === id ? debtToBlock(d) : x.block));
      writeAtomic(file, renderSimpleBlocksFile(parsed.preamble || "# Technical Debt", blocks, DEBT_META_ORDER));
      this.appendChangelog(agent, "nodus_debt_resolve", id, d.title);
      return d;
    });
  }

  addProgressNote(agent: string, note: string): void {
    this.ensureExists();
    this.withLock(() => {
      const file = this.p("progress/PROGRESS.md");
      const raw = readIfExists(file) ?? "# Progress\n\n## Notes\n";
      const entry = `- ${todayIso()} (${agent}): ${note.trim()}`;
      writeAtomic(file, raw.trimEnd() + "\n" + entry + "\n");
      this.appendChangelog(agent, "nodus_progress_note", "PROGRESS", note.trim().slice(0, 80));
    });
  }

  regenerateProgressSummary(): void {
    const tasks = this.listTasks();
    const milestones = this.listMilestones();
    const blockers = this.listBlockers().filter((b) => b.status === "open");
    const debt = this.listDebt().filter((d) => d.status === "open");
    const counts = {
      todo: tasks.filter((t) => t.status === "todo").length,
      in_progress: tasks.filter((t) => t.status === "in_progress").length,
      blocked: tasks.filter((t) => t.status === "blocked").length,
      review: tasks.filter((t) => t.status === "review").length,
      done: tasks.filter((t) => t.status === "done").length,
    };
    const activeM = milestones.find((m) => m.status === "active");
    const lines = [
      `- Tasks: ${counts.done} done, ${counts.in_progress} in progress, ${counts.todo} todo, ${counts.review} review, ${counts.blocked} blocked`,
      `- Active milestone: ${activeM ? `${activeM.id} · ${activeM.title}` : "none"}`,
      `- Open blockers: ${blockers.length}`,
      `- Open tech debt: ${debt.length}`,
    ];
    const file = this.p("progress/PROGRESS.md");
    const raw =
      readIfExists(file) ??
      "# Progress\n\n<!-- nodus:begin progress-summary -->\n<!-- nodus:end progress-summary -->\n\n## Notes\n";
    writeAtomic(file, replaceGeneratedSection(raw, "progress-summary", lines.join("\n")));
  }
}

// --- Mapping helpers ---

export function filterTasks(
  tasks: Task[],
  allTasks: Task[],
  filters: { status?: TaskStatus; milestone?: string; ready?: boolean; owner?: string },
): Task[] {
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  return tasks.filter((t) => {
    if (filters.status && t.status !== filters.status) return false;
    if (filters.milestone && t.milestone !== filters.milestone) return false;
    if (filters.owner && t.owner !== filters.owner) return false;
    if (filters.ready) {
      if (t.status !== "todo") return false;
      if (t.depends_on.some((d) => byId.get(d)?.status !== "done")) return false;
    }
    return true;
  });
}

function renderSimpleBlocksFile(preamble: string, blocks: MdBlock[], metaOrder: string[]): string {
  const parts = [preamble.trimEnd(), ...blocks.map((b) => formatBlock(b, metaOrder))];
  return parts.filter(Boolean).join("\n\n") + "\n";
}

export function renderTasksFile(preamble: string, tasks: Task[]): string {
  const active = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
  const finished = tasks.filter((t) => t.status === "done" || t.status === "cancelled");
  const parts: string[] = [preamble.trimEnd() || "# Tasks"];
  for (const t of active) parts.push(formatBlock(taskToBlock(t), TASK_META_ORDER));
  parts.push("# Done");
  for (const t of finished) parts.push(formatBlock(taskToBlock(t), TASK_META_ORDER));
  return parts.join("\n\n") + "\n";
}

function blockToTask(b: MdBlock): Task {
  return {
    id: b.id,
    title: b.title,
    status: (b.meta.status as TaskStatus) || "todo",
    priority: (b.meta.priority as Priority) || "medium",
    milestone: b.meta.milestone || undefined,
    owner: b.meta.owner || undefined,
    depends_on: parseCsvList(b.meta.depends_on),
    adrs: parseCsvList(b.meta.adrs),
    created: b.meta.created || todayIso(),
    updated: b.meta.updated || todayIso(),
    body: b.body,
  };
}

function taskToBlock(t: Task): MdBlock {
  const meta: Record<string, string> = {
    status: t.status,
    priority: t.priority,
    created: t.created,
    updated: t.updated,
  };
  if (t.milestone) meta.milestone = t.milestone;
  if (t.owner) meta.owner = t.owner;
  if (t.depends_on.length) meta.depends_on = formatCsvList(t.depends_on);
  if (t.adrs.length) meta.adrs = formatCsvList(t.adrs);
  return { id: t.id, title: t.title, meta, body: t.body };
}

function blockToMilestone(b: MdBlock): Milestone {
  return {
    id: b.id,
    title: b.title,
    status: (b.meta.status as MilestoneStatus) || "planned",
    target_date: b.meta.target_date || undefined,
    created: b.meta.created || todayIso(),
    updated: b.meta.updated || todayIso(),
    body: b.body,
  };
}

function milestoneToBlock(m: Milestone): MdBlock {
  const meta: Record<string, string> = {
    status: m.status,
    created: m.created,
    updated: m.updated,
  };
  if (m.target_date) meta.target_date = m.target_date;
  return { id: m.id, title: m.title, meta, body: m.body };
}

function blockToRequirement(b: MdBlock): Requirement {
  return {
    id: b.id,
    title: b.title,
    status: (b.meta.status as RequirementStatus) || "active",
    priority: (b.meta.priority as Priority) || "medium",
    milestone: b.meta.milestone || undefined,
    created: b.meta.created || todayIso(),
    updated: b.meta.updated || todayIso(),
    body: b.body,
  };
}

function requirementToBlock(r: Requirement): MdBlock {
  const meta: Record<string, string> = {
    status: r.status,
    priority: r.priority,
    created: r.created,
    updated: r.updated,
  };
  if (r.milestone) meta.milestone = r.milestone;
  return { id: r.id, title: r.title, meta, body: r.body };
}

function blockToBlocker(b: MdBlock): Blocker {
  return {
    id: b.id,
    title: b.title,
    status: (b.meta.status as BlockerStatus) || "open",
    severity: (b.meta.severity as Priority) || "high",
    tasks: parseCsvList(b.meta.tasks),
    owner: b.meta.owner || undefined,
    created: b.meta.created || todayIso(),
    resolved: b.meta.resolved || undefined,
    body: b.body,
  };
}

function blockerToBlock(b: Blocker): MdBlock {
  const meta: Record<string, string> = {
    status: b.status,
    severity: b.severity,
    created: b.created,
  };
  if (b.tasks.length) meta.tasks = formatCsvList(b.tasks);
  if (b.owner) meta.owner = b.owner;
  if (b.resolved) meta.resolved = b.resolved;
  return { id: b.id, title: b.title, meta, body: b.body };
}

function blockToDebt(b: MdBlock): DebtItem {
  return {
    id: b.id,
    title: b.title,
    status: (b.meta.status as DebtStatus) || "open",
    severity: (b.meta.severity as Priority) || "medium",
    area: b.meta.area || undefined,
    tasks: parseCsvList(b.meta.tasks),
    created: b.meta.created || todayIso(),
    resolved: b.meta.resolved || undefined,
    body: b.body,
  };
}

function debtToBlock(d: DebtItem): MdBlock {
  const meta: Record<string, string> = {
    status: d.status,
    severity: d.severity,
    created: d.created,
  };
  if (d.area) meta.area = d.area;
  if (d.tasks.length) meta.tasks = formatCsvList(d.tasks);
  if (d.resolved) meta.resolved = d.resolved;
  return { id: d.id, title: d.title, meta, body: d.body };
}
