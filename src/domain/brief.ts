import { listAdrs } from "./adr.js";
import { readIfExists } from "../core/fsutil.js";
import { listSessions } from "./sessions.js";
import { NodusStore } from "../core/store.js";
import { runSync } from "./sync.js";
import type { Priority } from "../core/types.js";

const PRIORITY_RANK: Record<Priority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function projectOneLiner(nodusDir: NodusStore): string {
  const raw = readIfExists(nodusDir.p("PROJECT.md")) ?? "";
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  return lines[0] ?? "No project description yet.";
}

/**
 * Generate a compact, token-bounded brief for an agent starting a session.
 * Priority order per Spec 7.9:
 * 1. project one-liner
 * 2. active milestone and progress
 * 3. ready tasks (top N by priority)
 * 4. in-progress tasks and owners
 * 5. open blockers
 * 6. ADRs awaiting approval
 * 7. last 3 accepted ADR titles
 * 8. last session summary
 * 9. sync/audit warnings
 */
export function buildBrief(store: NodusStore): string {
  if (!store.exists()) {
    return "nodus is not initialized in this project. Run `nodus_init` or `nodusctl init` to set up `.nodus/`.";
  }

  const config = store.config();
  const maxChars = Math.max(400, (config.brief_token_budget || 1500) * 4);

  const tasks = store.listTasks();
  const milestones = store.listMilestones();
  const blockers = store.listBlockers().filter((b) => b.status === "open");
  const adrs = listAdrs(store);
  const sessions = listSessions(store);
  const sync = runSync(store, { readOnly: true });

  const sections: string[] = [];

  // 1. Project one-liner
  sections.push(`# nodus brief\n\n**Project:** ${projectOneLiner(store)}`);

  // 2. Active milestone & progress
  const activeM = milestones.find((m) => m.status === "active") ?? milestones.find((m) => m.status === "planned");
  if (activeM) {
    const mTasks = tasks.filter((t) => t.milestone === activeM.id && t.status !== "cancelled");
    const done = mTasks.filter((t) => t.status === "done").length;
    sections.push(
      `**Milestone (${activeM.status}):** ${activeM.id} · ${activeM.title} — ${done}/${mTasks.length} tasks done`,
    );
  }

  // 3. Ready tasks
  const ready = tasks
    .filter((t) => store.isTaskReady(t, tasks))
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
    .slice(0, 8);
  if (ready.length) {
    sections.push(
      `## Ready Tasks (${ready.length})\n` +
        ready.map((t) => `- ${t.id} [${t.priority}] ${t.title}${t.milestone ? ` (${t.milestone})` : ""}`).join("\n"),
    );
  } else {
    sections.push(`## Ready Tasks\n- None`);
  }

  // 4. In-progress tasks
  const inProg = tasks.filter((t) => t.status === "in_progress");
  if (inProg.length) {
    sections.push(
      `## In Progress (${inProg.length})\n` +
        inProg.map((t) => `- ${t.id} ${t.title} — owner: ${t.owner ?? "unassigned"}`).join("\n"),
    );
  }

  // 5. Open blockers
  if (blockers.length) {
    sections.push(
      `## Open Blockers (${blockers.length})\n` +
        blockers.map((b) => `- ${b.id} [${b.severity}] ${b.title}`).join("\n"),
    );
  }

  // 6. ADRs awaiting approval
  const proposedAdrs = adrs.filter((a) => a.frontmatter.status === "proposed");
  if (proposedAdrs.length) {
    sections.push(
      `## ADRs Awaiting Human Approval (${proposedAdrs.length})\n` +
        proposedAdrs.map((a) => `- ${a.frontmatter.id}: ${a.frontmatter.title}`).join("\n"),
    );
  }

  // 7. Last 3 accepted ADR titles
  const acceptedAdrs = adrs.filter((a) => a.frontmatter.status === "accepted").slice(-3);
  if (acceptedAdrs.length) {
    sections.push(
      `## Recent Accepted ADRs\n` + acceptedAdrs.map((a) => `- ${a.frontmatter.id}: ${a.frontmatter.title}`).join("\n"),
    );
  }

  // 8. Last session summary
  const lastClosed = [...sessions].reverse().find((s) => s.status !== "open");
  if (lastClosed) {
    sections.push(
      `## Last Session (${lastClosed.filename})\n${lastClosed.summary ?? "_No summary._"}`,
    );
  }

  // 9. Sync / audit warnings
  const issues = [...sync.errors.map((e) => `ERROR: ${e}`), ...sync.warnings.map((w) => `WARN: ${w}`)];
  if (issues.length) {
    sections.push(`## Warnings (${issues.length})\n` + issues.slice(0, 5).map((i) => `- ${i}`).join("\n"));
  }

  // Enforce token budget cleanly by dropping lower-priority sections if needed, then truncating
  let out = sections.join("\n\n");
  while (out.length > maxChars && sections.length > 3) {
    sections.pop();
    out = sections.join("\n\n") + "\n\n_(truncated to brief_token_budget)_";
  }
  if (out.length > maxChars) {
    out = out.slice(0, maxChars - 30) + "\n...(truncated)";
  }
  return out;
}
