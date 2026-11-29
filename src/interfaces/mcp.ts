import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { commentAdr, getAdr, listAdrs, proposeAdr } from "../domain/adr.js";
import { getAuditContext, recordAuditReport, runRulesAudit, updateArchitectureSection } from "../domain/audit.js";
import { buildBrief } from "../domain/brief.js";
import { resolveAgent } from "../core/identity.js";
import { applyScanToInit, scanProject } from "../domain/scan.js";
import { endSession, listSessions, startSession } from "../domain/sessions.js";
import { NodusStore } from "../core/store.js";
import { runSync } from "../domain/sync.js";
import { ensureUiServerDaemon } from "./ui.js";

declare const __NODUS_VERSION__: string | undefined;
const VERSION = typeof __NODUS_VERSION__ === "string" ? __NODUS_VERSION__ : "0.1.0";

const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

const PriorityEnum = z.enum(["critical", "high", "medium", "low"]);
const TaskStatusEnum = z.enum(["backlog", "todo", "in_progress", "blocked", "review", "done", "cancelled"]);
const MilestoneStatusEnum = z.enum(["planned", "active", "completed", "cancelled"]);
const ReqStatusEnum = z.enum(["draft", "active", "done", "deprecated"]);

export function createNodusMcpServer(root: string): McpServer {
  const store = new NodusStore(root);
  const server = new McpServer({ name: "nodus", version: VERSION });

  let clientName: string | undefined;
  server.server.oninitialized = () => {
    clientName = server.server.getClientVersion()?.name;
  };
  const agent = (override?: string) => override?.trim() || resolveAgent(clientName);

  // --- Project ---
  server.tool(
    "nodus_init",
    "Initialize .nodus/ in the project root. Optionally scans existing project files (package.json, pyproject.toml, dirs) to pre-populate PROJECT.md.",
    {
      name: z.string().optional().describe("Project name"),
      description: z.string().optional().describe("Short project description"),
      scan: z.boolean().optional().describe("Scan existing codebase to populate Tech Stack (default true)"),
    },
    async (args) => {
      const shouldScan = args.scan !== false;
      const scan = shouldScan ? scanProject(root) : undefined;
      const res = store.init({
        name: args.name ?? scan?.name,
        description: args.description ?? scan?.description,
      });
      if (scan && !res.alreadyInitialized) {
        applyScanToInit(store, agent(), scan);
      }
      return ok({ ...res, scan });
    },
  );

  server.tool(
    "nodus_scan",
    "Scan the existing project (languages, frameworks, test runners, top-level dirs) to help populate PROJECT.md, ARCHITECTURE.md, and REQUIREMENTS.md.",
    {},
    async () => ok(scanProject(root)),
  );

  server.tool(
    "nodus_brief",
    "Get the token-bounded project brief (active milestone, ready tasks, blockers, pending ADRs, last session).",
    {},
    async () => ok(buildBrief(store)),
  );

  server.tool(
    "nodus_status",
    "Get project status summary: counts, active tasks, open blockers, pending ADRs, and sync health.",
    {},
    async () => {
      store.ensureExists();
      const tasks = store.listTasks();
      const milestones = store.listMilestones();
      const blockers = store.listBlockers().filter((b) => b.status === "open");
      const debt = store.listDebt().filter((d) => d.status === "open");
      const adrs = listAdrs(store);
      const sync = runSync(store, { readOnly: true });
      return ok({
        milestones: milestones.length,
        active_milestone: milestones.find((m) => m.status === "active")?.id ?? null,
        tasks: {
          total: tasks.length,
          ready: tasks.filter((t) => store.isTaskReady(t, tasks)).length,
          in_progress: tasks.filter((t) => t.status === "in_progress").length,
          blocked: tasks.filter((t) => t.status === "blocked").length,
          done: tasks.filter((t) => t.status === "done").length,
        },
        open_blockers: blockers.length,
        open_tech_debt: debt.length,
        proposed_adrs: adrs.filter((a) => a.frontmatter.status === "proposed").map((a) => a.frontmatter.id),
        sync,
      });
    },
  );

  server.tool(
    "nodus_project_update",
    "Update or insert a section in .nodus/PROJECT.md.",
    {
      section: z.string().describe("Section heading (e.g. Overview, Tech Stack, Conventions)"),
      content: z.string().describe("Markdown content for the section"),
    },
    async (args) => {
      store.updateProjectSection(agent(), args.section, args.content);
      return ok({ updated: args.section });
    },
  );

  // --- Requirements ---
  server.tool(
    "nodus_requirement_add",
    "Add a requirement (R-xxx) to .nodus/REQUIREMENTS.md.",
    {
      title: z.string(),
      priority: PriorityEnum.optional(),
      status: ReqStatusEnum.optional(),
      milestone: z.string().optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addRequirement(agent(), args)),
  );

  server.tool(
    "nodus_requirement_update",
    "Update an existing requirement in .nodus/REQUIREMENTS.md.",
    {
      id: z.string().describe("Requirement ID, e.g. R-001"),
      title: z.string().optional(),
      status: ReqStatusEnum.optional(),
      priority: PriorityEnum.optional(),
      milestone: z.string().optional(),
      body: z.string().optional(),
    },
    async ({ id, ...patch }) => ok(store.updateRequirement(agent(), id, patch)),
  );

  // --- Milestones ---
  server.tool(
    "nodus_milestone_add",
    "Add a milestone (M-xx) to .nodus/planning/ROADMAP.md.",
    {
      title: z.string(),
      status: MilestoneStatusEnum.optional(),
      target_date: z.string().optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addMilestone(agent(), args)),
  );

  server.tool(
    "nodus_milestone_update",
    "Update an existing milestone in .nodus/planning/ROADMAP.md.",
    {
      id: z.string().describe("Milestone ID, e.g. M-01"),
      title: z.string().optional(),
      status: MilestoneStatusEnum.optional(),
      target_date: z.string().optional(),
      body: z.string().optional(),
    },
    async ({ id, ...patch }) => ok(store.updateMilestone(agent(), id, patch)),
  );

  // --- Tasks & Backlog ---
  server.tool(
    "nodus_task_add",
    "Add a new task (T-xxx) to .nodus/planning/TASKS.md.",
    {
      title: z.string(),
      status: z.enum(["todo", "in_progress", "blocked", "review", "done", "cancelled"]).optional(),
      priority: PriorityEnum.optional(),
      milestone: z.string().optional(),
      owner: z.string().optional(),
      depends_on: z.array(z.string()).optional(),
      adrs: z.array(z.string()).optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addTask(agent(), args)),
  );

  server.tool(
    "nodus_task_update",
    "Update a task in TASKS.md. Returns the task and suggested Nodus-Task git commit trailer.",
    {
      id: z.string().describe("Task ID, e.g. T-001"),
      title: z.string().optional(),
      status: TaskStatusEnum.optional(),
      priority: PriorityEnum.optional(),
      milestone: z.string().optional(),
      owner: z.string().optional(),
      depends_on: z.array(z.string()).optional(),
      adrs: z.array(z.string()).optional(),
      body: z.string().optional(),
    },
    async ({ id, ...patch }) => ok(store.updateTask(agent(), id, patch)),
  );

  server.tool(
    "nodus_task_get",
    "Get full details of a task or backlog item by ID.",
    { id: z.string() },
    async ({ id }) => {
      store.ensureExists();
      const t = store.getTask(id);
      if (!t) throw new Error(`nodus: task ${id} not found`);
      return ok(t);
    },
  );

  server.tool(
    "nodus_task_list",
    "List tasks from TASKS.md with optional filters (status, milestone, ready, owner).",
    {
      status: TaskStatusEnum.optional(),
      milestone: z.string().optional(),
      ready: z.boolean().optional().describe("Only tasks with status=todo and all depends_on done"),
      owner: z.string().optional(),
    },
    async (args) => {
      store.ensureExists();
      return ok(store.listTasks(args));
    },
  );

  server.tool(
    "nodus_task_start",
    "Start a task: sets owner to caller and status to in_progress. Refuses if depends_on tasks are not done.",
    { id: z.string() },
    async ({ id }) => ok(store.startTask(agent(), id)),
  );

  server.tool(
    "nodus_task_complete",
    "Mark a task done, move it under # Done in TASKS.md, and update COMPLETED.md & CHANGELOG.md.",
    { id: z.string() },
    async ({ id }) => ok(store.completeTask(agent(), id)),
  );

  server.tool(
    "nodus_backlog_add",
    "Add an item to .nodus/planning/BACKLOG.md.",
    {
      title: z.string(),
      priority: PriorityEnum.optional(),
      milestone: z.string().optional(),
      adrs: z.array(z.string()).optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addBacklog(agent(), args)),
  );

  server.tool(
    "nodus_backlog_promote",
    "Promote a backlog item from BACKLOG.md to TASKS.md as todo.",
    {
      id: z.string(),
      milestone: z.string().optional(),
    },
    async ({ id, milestone }) => ok(store.promoteBacklog(agent(), id, milestone)),
  );

  // --- ADRs (propose, list, get, comment ONLY — humans approve/reject via CLI or UI) ---
  server.tool(
    "nodus_adr_propose",
    "Propose a new ADR (always status=proposed; only humans approve via CLI or UI).",
    {
      title: z.string(),
      context: z.string(),
      decision: z.string(),
      consequences: z.string().optional(),
      alternatives: z.string().optional(),
      supersedes: z.string().optional(),
      depends_on: z.array(z.string()).optional(),
      conflicts_with: z.array(z.string()).optional(),
      affects: z.array(z.string()).optional(),
      affects_architecture: z.boolean().optional(),
      proposed_rules: z.string().optional().describe("Full replacement nodus-rules YAML block for ARCHITECTURE.md"),
    },
    async (args) => ok(proposeAdr(store, agent(), args).frontmatter),
  );

  server.tool(
    "nodus_adr_list",
    "List ADRs with optional status filter.",
    { status: z.enum(["proposed", "accepted", "rejected", "superseded", "deprecated"]).optional() },
    async ({ status }) => {
      store.ensureExists();
      const all = listAdrs(store).map((a) => a.frontmatter);
      return ok(status ? all.filter((f) => f.status === status) : all);
    },
  );

  server.tool(
    "nodus_adr_get",
    "Get full ADR frontmatter and body by ID.",
    { id: z.string() },
    async ({ id }) => {
      store.ensureExists();
      const adr = getAdr(store, id);
      if (!adr) throw new Error(`nodus: ADR ${id} not found`);
      return ok({ frontmatter: adr.frontmatter, body: adr.body });
    },
  );

  server.tool(
    "nodus_adr_comment",
    "Add a comment to an ADR's Discussion section.",
    { id: z.string(), comment: z.string() },
    async ({ id, comment }) => ok(commentAdr(store, agent(), id, comment).frontmatter),
  );

  // --- Progress, Blockers, Tech Debt ---
  server.tool(
    "nodus_blocker_add",
    "Record an open blocker (B-xxx) in .nodus/progress/BLOCKERS.md.",
    {
      title: z.string(),
      severity: PriorityEnum.optional(),
      tasks: z.array(z.string()).optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addBlocker(agent(), args)),
  );

  server.tool(
    "nodus_blocker_resolve",
    "Mark a blocker resolved.",
    { id: z.string(), note: z.string().optional() },
    async ({ id, note }) => ok(store.resolveBlocker(agent(), id, note)),
  );

  server.tool(
    "nodus_debt_add",
    "Record a technical debt item (D-xxx) in .nodus/reports/TECHNICAL_DEBT.md.",
    {
      title: z.string(),
      severity: PriorityEnum.optional(),
      area: z.string().optional(),
      tasks: z.array(z.string()).optional(),
      body: z.string().optional(),
    },
    async (args) => ok(store.addDebt(agent(), args)),
  );

  server.tool(
    "nodus_debt_resolve",
    "Mark a technical debt item resolved.",
    { id: z.string(), note: z.string().optional() },
    async ({ id, note }) => ok(store.resolveDebt(agent(), id, note)),
  );

  server.tool(
    "nodus_progress_note",
    "Append a progress note to .nodus/progress/PROGRESS.md.",
    { note: z.string() },
    async ({ note }) => {
      store.addProgressNote(agent(), note);
      return ok({ recorded: true });
    },
  );

  // --- Sessions ---
  server.tool(
    "nodus_session_start",
    "Start (or attach to) an agent session file and return the project brief.",
    {
      agent: z.string().optional(),
      goal: z.string().optional(),
      task_ids: z.array(z.string()).optional(),
    },
    async (args) => {
      const session = startSession(store, {
        agent: agent(args.agent),
        goal: args.goal,
        task_ids: args.task_ids,
      });
      return ok({ session, brief: buildBrief(store) });
    },
  );

  server.tool(
    "nodus_session_end",
    "Close the current (or specified) agent session with summary, completed items, decisions, and pending work. Git files and commits are added automatically.",
    {
      session_id: z.string().optional(),
      summary: z.string(),
      completed: z.array(z.string()).default([]),
      decisions: z.array(z.string()).default([]),
      pending: z.array(z.string()).default([]),
      notes: z.string().optional(),
    },
    async (args) =>
      ok(
        endSession(store, {
          agent: agent(),
          session_id: args.session_id,
          summary: args.summary,
          completed: args.completed,
          decisions: args.decisions,
          pending: args.pending,
          notes: args.notes,
        }),
      ),
  );

  server.tool(
    "nodus_session_list",
    "List recent agent sessions.",
    { limit: z.number().int().positive().optional() },
    async ({ limit }) => {
      store.ensureExists();
      const all = [...listSessions(store)].reverse();
      return ok(limit ? all.slice(0, limit) : all);
    },
  );

  // --- Audit & Architecture ---
  server.tool(
    "nodus_audit_rules",
    "Run deterministic JS/TS and Python import-graph layer checks against ARCHITECTURE.md nodus-rules.",
    {},
    async () => ok(runRulesAudit(store)),
  );

  server.tool(
    "nodus_audit_context",
    "Get bounded context (ARCHITECTURE.md, accepted ADRs, file tree, changed files) for a semantic architecture audit.",
    {},
    async () => ok(getAuditContext(store)),
  );

  server.tool(
    "nodus_audit_report",
    "Record semantic architecture audit findings to .nodus/reports/ARCHITECTURE_AUDIT.md.",
    {
      findings: z.array(
        z.object({
          severity: z.enum(["error", "warning", "info"]),
          rule_or_adr: z.string(),
          evidence: z.array(z.string()).default([]),
          suggestion: z.string(),
        }),
      ),
    },
    async ({ findings }) => {
      recordAuditReport(store, agent(), findings);
      return ok({ recorded: findings.length });
    },
  );

  server.tool(
    "nodus_architecture_update",
    "Update a prose section in ARCHITECTURE.md (gated on an accepted ADR; cannot edit nodus-rules directly).",
    {
      adr_id: z.string(),
      section: z.string(),
      content: z.string(),
    },
    async (args) => {
      updateArchitectureSection(store, agent(), args);
      return ok({ updated: args.section, adr_id: args.adr_id });
    },
  );

  // --- Sync & UI ---
  server.tool(
    "nodus_sync",
    "Reconcile derived Markdown sections (COMPLETED.md, ROADMAP table, PROGRESS summary) and lint references, duplicates, and ADR approvals.",
    {},
    async () => ok(runSync(store)),
  );

  server.tool(
    "nodus_ui",
    "Start or reuse the local nodus web UI server and return its URL.",
    { open: z.boolean().optional() },
    async ({ open }) => {
      const ui = await ensureUiServerDaemon(store, { open });
      return ok({ url: ui.url, port: ui.port, reused: ui.reused });
    },
  );

  return server;
}

export async function runMcpServer(root: string): Promise<void> {
  const server = createNodusMcpServer(root);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
