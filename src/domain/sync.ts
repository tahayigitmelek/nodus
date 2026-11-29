import fs from "node:fs";
import path from "node:path";
import { listAdrs, readApprovalLedger } from "./adr.js";
import { readIfExists, sha256, writeAtomic } from "../core/fsutil.js";
import { parseBlocksFile, parseFrontmatter, replaceGeneratedSection } from "../core/markdown.js";
import { autoCloseStaleSessions } from "./sessions.js";
import { NodusStore, renderTasksFile } from "../core/store.js";
import type { SyncReport } from "../core/types.js";

function findCycles(edges: Map<string, string[]>): string[][] {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const cycles: string[][] = [];

  const dfs = (node: string, pathArr: string[]) => {
    visited.add(node);
    stack.add(node);
    for (const next of edges.get(node) ?? []) {
      if (!visited.has(next)) {
        dfs(next, [...pathArr, next]);
      } else if (stack.has(next)) {
        const idx = pathArr.indexOf(next);
        cycles.push(pathArr.slice(idx).concat(next));
      }
    }
    stack.delete(node);
  };

  for (const node of edges.keys()) {
    if (!visited.has(node)) dfs(node, [node]);
  }
  return cycles;
}

export function runSync(store: NodusStore, opts: { readOnly?: boolean } = {}): SyncReport {
  store.ensureExists();
  return store.withLock(() => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const regenerated: string[] = [];

    // 1. Auto-close sessions older than 24h
    const autoClosed = opts.readOnly ? [] : autoCloseStaleSessions(store);

    // 2. Parse block files and check unparseable blocks & duplicate IDs
    const blockFiles = [
      "planning/TASKS.md",
      "planning/BACKLOG.md",
      "planning/ROADMAP.md",
      "REQUIREMENTS.md",
      "progress/BLOCKERS.md",
      "reports/TECHNICAL_DEBT.md",
    ];

    const seenIds = new Map<string, string[]>();
    for (const rel of blockFiles) {
      const raw = readIfExists(store.p(rel));
      if (!raw) continue;
      const parsed = parseBlocksFile(raw);
      for (const u of parsed.unparseable) {
        errors.push(`${rel}:${u.line}: unparseable block "${u.heading}" (${u.reason})`);
      }
      for (const { block } of parsed.blocks) {
        const list = seenIds.get(block.id) ?? [];
        list.push(rel);
        seenIds.set(block.id, list);
      }
    }

    // Check ADR files for unparseable frontmatter & duplicate IDs
    const adrsDir = store.p("decisions");
    if (fs.existsSync(adrsDir)) {
      for (const f of fs.readdirSync(adrsDir).filter((x) => /^ADR-\d+.*\.md$/.test(x))) {
        const raw = readIfExists(path.join(adrsDir, f)) ?? "";
        try {
          const { frontmatter } = parseFrontmatter(raw);
          const list = seenIds.get(frontmatter.id) ?? [];
          list.push(`decisions/${f}`);
          seenIds.set(frontmatter.id, list);
        } catch {
          errors.push(`decisions/${f}: unparseable YAML frontmatter`);
        }
      }
    }

    for (const [id, locs] of seenIds) {
      if (locs.length > 1) {
        errors.push(`duplicate ID ${id} found in: ${locs.join(", ")} (run \`nodusctl renumber ${id}\`)`);
      }
    }

    // 3. Reconcile derived files (unless readOnly)
    const tasksRaw = readIfExists(store.p("planning/TASKS.md")) ?? "";
    const tasksParsed = parseBlocksFile(tasksRaw);
    const tasks = store.listTasks();
    const backlog = store.listBacklog();
    const milestones = store.listMilestones();
    const adrs = listAdrs(store);

    if (!opts.readOnly) {
      const nextTasksRaw = renderTasksFile(tasksParsed.preamble, tasks);
      if (nextTasksRaw !== tasksRaw) {
        writeAtomic(store.p("planning/TASKS.md"), nextTasksRaw);
        regenerated.push("planning/TASKS.md");
      }

      store.regenerateCompleted(tasks);
      regenerated.push("progress/COMPLETED.md");

      const roadmapFile = store.p("planning/ROADMAP.md");
      const roadmapRaw = readIfExists(roadmapFile);
      if (roadmapRaw !== undefined) {
        const nextRoadmap = replaceGeneratedSection(
          roadmapRaw,
          "roadmap-table",
          store.renderRoadmapTable(milestones, tasks),
        );
        if (nextRoadmap !== roadmapRaw) {
          writeAtomic(roadmapFile, nextRoadmap);
          regenerated.push("planning/ROADMAP.md");
        }
      }

      store.regenerateProgressSummary();
      regenerated.push("progress/PROGRESS.md");
    }

    // 4. Reference checks for tasks & backlog
    const allTaskIds = new Set([...tasks.map((t) => t.id), ...backlog.map((t) => t.id)]);
    const milestoneIds = new Set(milestones.map((m) => m.id));
    const adrIds = new Set(adrs.map((a) => a.frontmatter.id));

    for (const t of [...tasks, ...backlog]) {
      for (const dep of t.depends_on) {
        if (!allTaskIds.has(dep)) errors.push(`${t.id}: broken depends_on reference "${dep}"`);
      }
      if (t.milestone && !milestoneIds.has(t.milestone)) {
        errors.push(`${t.id}: broken milestone reference "${t.milestone}"`);
      }
      for (const a of t.adrs) {
        if (!adrIds.has(a)) errors.push(`${t.id}: broken ADR reference "${a}"`);
      }
    }

    // Task dependency cycles
    const taskEdges = new Map<string, string[]>(tasks.map((t) => [t.id, t.depends_on]));
    for (const cycle of findCycles(taskEdges)) {
      errors.push(`task dependency cycle: ${cycle.join(" -> ")}`);
    }

    // 5. ADR checks: references, cycles, conflicts, approvals, affects overlap, architecture ref
    const adrMap = new Map(adrs.map((a) => [a.frontmatter.id, a]));
    const adrEdges = new Map<string, string[]>();
    const ledger = readApprovalLedger(store);
    const archRaw = readIfExists(store.p("ARCHITECTURE.md")) ?? "";

    for (const a of adrs) {
      const fm = a.frontmatter;
      adrEdges.set(fm.id, fm.depends_on);

      for (const dep of fm.depends_on) {
        if (!adrMap.has(dep)) errors.push(`${fm.id}: broken depends_on ADR "${dep}"`);
      }
      for (const conf of fm.conflicts_with) {
        if (!adrMap.has(conf)) errors.push(`${fm.id}: broken conflicts_with ADR "${conf}"`);
        else if (fm.status === "accepted" && adrMap.get(conf)?.frontmatter.status === "accepted") {
          errors.push(`${fm.id} and ${conf} are both accepted but marked conflicts_with`);
        }
      }
      if (fm.supersedes && !adrMap.has(fm.supersedes)) {
        errors.push(`${fm.id}: broken supersedes reference "${fm.supersedes}"`);
      }

      if (fm.status === "accepted" || fm.status === "rejected") {
        const rec = [...ledger].reverse().find((r) => r.adr_id === fm.id && r.decision === fm.status);
        if (!rec) {
          errors.push(`${fm.id}: status is "${fm.status}" without a matching record in APPROVALS.md`);
        } else {
          const currentHash = sha256(a.raw);
          if (rec.hash !== currentHash) {
            warnings.push(`${fm.id}: ADR content changed after ${fm.status} approval`);
          }
        }
      }

      if (fm.status === "accepted" && fm.affects_architecture && !archRaw.includes(fm.id)) {
        warnings.push(`${fm.id}: accepted with affects_architecture=true but not referenced in ARCHITECTURE.md`);
      }
    }

    for (const cycle of findCycles(adrEdges)) {
      errors.push(`ADR dependency cycle: ${cycle.join(" -> ")}`);
    }

    // Overlapping `affects` paths between accepted ADRs
    const acceptedAdrs = adrs.filter((a) => a.frontmatter.status === "accepted" && a.frontmatter.affects.length > 0);
    for (let i = 0; i < acceptedAdrs.length; i++) {
      for (let j = i + 1; j < acceptedAdrs.length; j++) {
        const a = acceptedAdrs[i];
        const b = acceptedAdrs[j];
        const overlap = a.frontmatter.affects.filter((p) => b.frontmatter.affects.includes(p));
        if (overlap.length) {
          warnings.push(
            `${a.frontmatter.id} and ${b.frontmatter.id} overlap on affected paths: ${overlap.join(", ")}`,
          );
        }
      }
    }

    return {
      ok: errors.length === 0,
      regenerated,
      errors,
      warnings,
      auto_closed_sessions: autoClosed,
    };
  });
}
