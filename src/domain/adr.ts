import fs from "node:fs";
import path from "node:path";
import { readIfExists, sha256, todayIso, writeAtomic } from "../core/fsutil.js";
import { nextId } from "../core/ids.js";
import { parseFrontmatter, serializeAdr } from "../core/markdown.js";
import type { NodusStore } from "../core/store.js";
import type { Adr, AdrFrontmatter, AdrStatus, ApprovalRecord } from "../core/types.js";

const RULES_FENCE_RE = /```nodus-rules\n([\s\S]*?)```/;

export function extractNodusRulesBlock(archContent: string): string | undefined {
  const m = RULES_FENCE_RE.exec(archContent);
  return m ? m[1].trimEnd() : undefined;
}

export function replaceNodusRulesBlock(archContent: string, newRules: string): string {
  const block = `\`\`\`nodus-rules\n${newRules.trimEnd()}\n\`\`\``;
  if (RULES_FENCE_RE.test(archContent)) {
    return archContent.replace(RULES_FENCE_RE, block);
  }
  return archContent.trimEnd() + `\n\n## Dependency Rules\n\n${block}\n`;
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "decision"
  );
}

export function listAdrs(store: NodusStore): Adr[] {
  const dir = store.p("decisions");
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^ADR-\d+.*\.md$/.test(f))
    .sort();
  const out: Adr[] = [];
  for (const f of files) {
    const full = path.join(dir, f);
    const raw = readIfExists(full);
    if (!raw) continue;
    try {
      const { frontmatter, body } = parseFrontmatter(raw);
      out.push({ frontmatter, body, file: full, raw });
    } catch {
      // Unparseable ADR frontmatter will be reported by nodus_sync
    }
  }
  return out;
}

export function getAdr(store: NodusStore, id: string): Adr | undefined {
  return listAdrs(store).find((a) => a.frontmatter.id === id);
}

export function proposeAdr(
  store: NodusStore,
  agent: string,
  input: {
    title: string;
    context: string;
    decision: string;
    consequences?: string;
    alternatives?: string;
    supersedes?: string;
    depends_on?: string[];
    conflicts_with?: string[];
    affects?: string[];
    affects_architecture?: boolean;
    proposed_rules?: string;
  },
): Adr {
  store.ensureExists();
  return store.withLock(() => {
    const id = nextId(store.nodusDir, "ADR");
    const slug = slugify(input.title);
    const file = store.p("decisions", `${id}-${slug}.md`);

    let rulesBase: string | undefined;
    if (input.proposed_rules !== undefined) {
      const archRaw = readIfExists(store.p("ARCHITECTURE.md")) ?? "";
      const currentRules = extractNodusRulesBlock(archRaw) ?? "";
      rulesBase = sha256(currentRules);
    }

    const fm: AdrFrontmatter = {
      id,
      title: input.title.trim(),
      status: "proposed",
      date: todayIso(),
      deciders: [agent],
      supersedes: input.supersedes?.trim() || undefined,
      depends_on: input.depends_on ?? [],
      conflicts_with: input.conflicts_with ?? [],
      affects: input.affects ?? [],
      affects_architecture: input.affects_architecture,
      rules_base: rulesBase,
    };

    const sections = [
      `# ${id}: ${fm.title}`,
      `## Context\n\n${input.context.trim()}`,
      `## Decision\n\n${input.decision.trim()}`,
      `## Consequences\n\n${(input.consequences ?? "_TBD_").trim()}`,
      `## Alternatives\n\n${(input.alternatives ?? "_None documented._").trim()}`,
    ];
    if (input.proposed_rules !== undefined) {
      sections.push(`## Proposed rules\n\n\`\`\`nodus-rules\n${input.proposed_rules.trimEnd()}\n\`\`\``);
    }
    const body = sections.join("\n\n") + "\n";
    const raw = serializeAdr(fm, body);
    writeAtomic(file, raw);
    store.appendChangelog(agent, "nodus_adr_propose", id, fm.title);
    return { frontmatter: fm, body, file, raw };
  });
}

export function commentAdr(store: NodusStore, agent: string, id: string, comment: string): Adr {
  store.ensureExists();
  return store.withLock(() => {
    const adr = getAdr(store, id);
    if (!adr) throw new Error(`nodus: ADR ${id} not found`);
    const entry = `- ${todayIso()} (${agent}): ${comment.trim()}`;
    let nextBody = adr.body;
    if (/^## Discussion\b/m.test(nextBody)) {
      nextBody = nextBody.trimEnd() + "\n" + entry + "\n";
    } else {
      nextBody = nextBody.trimEnd() + `\n\n## Discussion\n\n${entry}\n`;
    }
    const raw = serializeAdr(adr.frontmatter, nextBody);
    writeAtomic(adr.file, raw);
    store.appendChangelog(agent, "nodus_adr_comment", id, comment.trim().slice(0, 80));
    return { ...adr, body: nextBody, raw };
  });
}

/**
 * Human-only ADR approval/rejection (called ONLY by CLI with TTY confirmation or UI with nonce).
 */
export function decideAdr(
  store: NodusStore,
  opts: {
    id: string;
    decision: "accepted" | "rejected";
    approver: string;
    channel: "cli" | "ui";
    note?: string;
  },
): Adr {
  store.ensureExists();
  return store.withLock(() => {
    const adr = getAdr(store, opts.id);
    if (!adr) throw new Error(`nodus: ADR ${opts.id} not found`);
    if (adr.frontmatter.status !== "proposed") {
      throw new Error(`nodus: ADR ${opts.id} is already "${adr.frontmatter.status}" (only "proposed" ADRs can be decided)`);
    }

    // Check Proposed rules base hash if accepting an ADR that replaces ARCHITECTURE.md rules
    const proposedRulesMatch = /## Proposed rules[\s\S]*?```nodus-rules\n([\s\S]*?)```/.exec(adr.body);
    if (opts.decision === "accepted" && proposedRulesMatch) {
      const archFile = store.p("ARCHITECTURE.md");
      const archRaw = readIfExists(archFile) ?? "";
      const currentRules = extractNodusRulesBlock(archRaw) ?? "";
      const currentHash = sha256(currentRules);
      if (adr.frontmatter.rules_base && adr.frontmatter.rules_base !== currentHash) {
        throw new Error(`nodus: rules changed since proposal, re-propose (${opts.id} stays proposed)`);
      }
      writeAtomic(archFile, replaceNodusRulesBlock(archRaw, proposedRulesMatch[1]));
    }

    const fm: AdrFrontmatter = {
      ...adr.frontmatter,
      status: opts.decision,
      date: todayIso(),
      deciders: [...new Set([...adr.frontmatter.deciders, opts.approver])],
    };

    let nextBody = adr.body;
    if (opts.note?.trim()) {
      const noteLine = `- ${todayIso()} (${opts.approver}, ${opts.decision} via ${opts.channel}): ${opts.note.trim()}`;
      if (/^## Discussion\b/m.test(nextBody)) {
        nextBody = nextBody.trimEnd() + "\n" + noteLine + "\n";
      } else {
        nextBody = nextBody.trimEnd() + `\n\n## Discussion\n\n${noteLine}\n`;
      }
    }

    const raw = serializeAdr(fm, nextBody);
    writeAtomic(adr.file, raw);

    // Handle supersession
    if (opts.decision === "accepted" && fm.supersedes) {
      const oldAdr = getAdr(store, fm.supersedes);
      if (oldAdr) {
        const oldFm: AdrFrontmatter = {
          ...oldAdr.frontmatter,
          status: "superseded" as AdrStatus,
          superseded_by: fm.id,
        };
        writeAtomic(oldAdr.file, serializeAdr(oldFm, oldAdr.body));
      }
    }

    // Record in APPROVALS.md
    const approvalsFile = store.p("decisions/APPROVALS.md");
    const appRaw = readIfExists(approvalsFile) ?? "# ADR Approvals\n\nHuman approval ledger. Do not edit manually.\n";
    const contentHash = sha256(raw);
    const notePart = opts.note?.trim() ? ` | note: ${opts.note.replace(/\s+/g, " ").trim()}` : "";
    const recordLine = `- ${todayIso()} | ${fm.id} | ${opts.decision} | ${opts.approver} | ${opts.channel} | sha256:${contentHash}${notePart}`;
    writeAtomic(approvalsFile, appRaw.trimEnd() + "\n" + recordLine + "\n");

    store.appendChangelog(opts.approver, `adr_${opts.decision}`, fm.id, `${opts.decision} via ${opts.channel}`);
    return { ...adr, frontmatter: fm, body: nextBody, raw };
  });
}

export function readApprovalLedger(store: NodusStore): ApprovalRecord[] {
  const raw = readIfExists(store.p("decisions/APPROVALS.md")) ?? "";
  const records: ApprovalRecord[] = [];
  for (const line of raw.split("\n")) {
    const m = /^-\s+(\d{4}-\d{2}-\d{2})\s*\|\s*(ADR-\d+)\s*\|\s*(accepted|rejected)\s*\|\s*([^|]+)\|\s*(cli|ui)\s*\|\s*sha256:([a-f0-9]+)(?:\s*\|\s*note:\s*(.*))?$/.exec(
      line.trim(),
    );
    if (!m) continue;
    records.push({
      date: m[1],
      adr_id: m[2],
      decision: m[3] as "accepted" | "rejected",
      approver: m[4].trim(),
      channel: m[5] as "cli" | "ui",
      hash: m[6],
      note: m[7]?.trim(),
    });
  }
  return records;
}
