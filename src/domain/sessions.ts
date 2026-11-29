import fs from "node:fs";
import path from "node:path";
import { nowIso, readIfExists, writeAtomic } from "../core/fsutil.js";
import { gitChangedFiles, gitCommitsBetween, gitHead, isGitRepo } from "../core/git.js";
import { resolveSessionKey } from "../core/identity.js";
import type { NodusStore } from "../core/store.js";
import type { SessionRecord, SessionStatus } from "../core/types.js";

const ATTACH_WINDOW_MS = 10 * 60 * 1000;

function formatSessionMarkdown(s: SessionRecord): string {
  const lines = [
    `# Session: ${s.filename}`,
    "",
    `- agent: ${s.agent}`,
    `- session_key: ${s.session_key}`,
    `- status: ${s.status}`,
    `- started: ${s.started}`,
  ];
  if (s.ended) lines.push(`- ended: ${s.ended}`);
  if (s.goal) lines.push(`- goal: ${s.goal}`);
  if (s.task_ids.length) lines.push(`- task_ids: ${s.task_ids.join(", ")}`);
  if (s.start_head) lines.push(`- start_head: ${s.start_head}`);
  if (s.end_head) lines.push(`- end_head: ${s.end_head}`);

  const listSec = (title: string, items: string[]) => {
    lines.push("", `## ${title}`, "");
    if (items.length) for (const i of items) lines.push(`- ${i}`);
    else lines.push("_None._");
  };

  lines.push("", "## Summary", "", s.summary || "_In progress._");
  listSec("Completed", s.completed);
  listSec("Decisions", s.decisions);
  listSec("Pending", s.pending);
  listSec("Modified Files", s.files);
  listSec("Commits", s.commits);
  if (s.notes) lines.push("", "## Notes", "", s.notes);

  return lines.join("\n") + "\n";
}

export function parseSessionMarkdown(filename: string, raw: string): SessionRecord {
  const meta: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const m = /^-\s+([a-z_]+):\s*(.*)$/.exec(line);
    if (m && !line.startsWith("- ")) continue;
    if (m && Object.keys(meta).length < 12 && !raw.slice(0, raw.indexOf(line)).includes("## Summary")) {
      meta[m[1]] = m[2].trim();
    }
  }

  const section = (title: string): string => {
    const re = new RegExp(`^## ${title}\\s*\\n([\\s\\S]*?)(?=^## |\\Z)`, "m");
    const m = re.exec(raw);
    return m ? m[1].trim() : "";
  };

  const listSec = (title: string): string[] => {
    const body = section(title);
    if (!body || body === "_None._") return [];
    return body
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim());
  };

  const summaryRaw = section("Summary");
  return {
    filename,
    agent: meta.agent || "unknown",
    session_key: meta.session_key || filename,
    status: (meta.status as SessionStatus) || "open",
    started: meta.started || "",
    ended: meta.ended || undefined,
    goal: meta.goal || undefined,
    task_ids: meta.task_ids ? meta.task_ids.split(",").map((x) => x.trim()).filter(Boolean) : [],
    start_head: meta.start_head || undefined,
    end_head: meta.end_head || undefined,
    summary: summaryRaw && summaryRaw !== "_In progress._" ? summaryRaw : undefined,
    completed: listSec("Completed"),
    decisions: listSec("Decisions"),
    pending: listSec("Pending"),
    files: listSec("Modified Files"),
    commits: listSec("Commits"),
    notes: section("Notes") || undefined,
  };
}

export function listSessions(store: NodusStore): SessionRecord[] {
  const dir = store.p("sessions");
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith("SESSION-") && f.endsWith(".md"))
    .sort();
  return files
    .map((f) => {
      const raw = readIfExists(path.join(dir, f));
      return raw ? parseSessionMarkdown(f, raw) : undefined;
    })
    .filter((s): s is SessionRecord => !!s);
}

function findAttachableSession(
  sessions: SessionRecord[],
  agent: string,
  sessionKey: string,
  nowMs = Date.now(),
): SessionRecord | undefined {
  const open = [...sessions].reverse().filter((s) => s.status === "open");
  const byKey = open.find((s) => s.session_key === sessionKey);
  if (byKey) return byKey;

  return open.find((s) => {
    if (s.agent !== agent) return false;
    const t = Date.parse(s.started);
    return Number.isFinite(t) && nowMs - t <= ATTACH_WINDOW_MS;
  });
}

export function startSession(
  store: NodusStore,
  input: {
    agent: string;
    goal?: string;
    task_ids?: string[];
    session_key?: string;
    attach_if_open?: boolean;
  },
): SessionRecord {
  store.ensureExists();
  return store.withLock(() => {
    const key = resolveSessionKey(input.agent, input.session_key);
    const existing = listSessions(store);
    const attach = input.attach_if_open !== false ? findAttachableSession(existing, input.agent, key) : undefined;

    if (attach) {
      let changed = false;
      if (input.goal && !attach.goal) {
        attach.goal = input.goal.trim();
        changed = true;
      }
      if (input.task_ids?.length) {
        attach.task_ids = [...new Set([...attach.task_ids, ...input.task_ids])];
        changed = true;
      }
      if (changed) {
        writeAtomic(store.p("sessions", attach.filename), formatSessionMarkdown(attach));
      }
      return attach;
    }

    const now = new Date();
    const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
    let filename = `SESSION-${stamp}-${input.agent}.md`;
    let n = 1;
    while (fs.existsSync(store.p("sessions", filename))) {
      n++;
      filename = `SESSION-${stamp}-${input.agent}-${n}.md`;
    }

    const record: SessionRecord = {
      filename,
      agent: input.agent,
      session_key: key,
      status: "open",
      started: nowIso(now),
      goal: input.goal?.trim() || undefined,
      task_ids: input.task_ids ?? [],
      start_head: isGitRepo(store.root) ? gitHead(store.root) : undefined,
      completed: [],
      decisions: [],
      pending: [],
      files: [],
      commits: [],
    };
    writeAtomic(store.p("sessions", filename), formatSessionMarkdown(record));
    store.appendChangelog(input.agent, "nodus_session_start", filename, record.goal ?? "session started");
    return record;
  });
}

export function endSession(
  store: NodusStore,
  input: {
    agent: string;
    session_id?: string;
    session_key?: string;
    summary?: string;
    completed?: string[];
    decisions?: string[];
    pending?: string[];
    notes?: string;
    auto_closed?: boolean;
  },
): SessionRecord | undefined {
  store.ensureExists();
  return store.withLock(() => {
    const sessions = listSessions(store);
    let target: SessionRecord | undefined;
    if (input.session_id) {
      target = sessions.find((s) => s.filename === input.session_id || s.filename.startsWith(input.session_id!));
    } else {
      const key = resolveSessionKey(input.agent, input.session_key);
      target = findAttachableSession(sessions, input.agent, key);
    }

    if (!target) {
      if (input.auto_closed) return undefined;
      throw new Error("nodus: no open session found to end");
    }

    const endHead = isGitRepo(store.root) ? gitHead(store.root) : undefined;
    const files = isGitRepo(store.root) ? gitChangedFiles(store.root, target.start_head) : [];
    const commits = isGitRepo(store.root) ? gitCommitsBetween(store.root, target.start_head, endHead) : [];

    target.status = input.auto_closed ? "auto-closed" : "closed";
    target.ended = nowIso();
    target.end_head = endHead;
    target.files = files;
    target.commits = commits;
    if (input.summary !== undefined) target.summary = input.summary.trim();
    else if (input.auto_closed && !target.summary) target.summary = "Auto-closed by session hook (git changes recorded).";
    if (input.completed !== undefined) target.completed = input.completed;
    if (input.decisions !== undefined) target.decisions = input.decisions;
    if (input.pending !== undefined) target.pending = input.pending;
    if (input.notes !== undefined) target.notes = input.notes.trim() || undefined;

    writeAtomic(store.p("sessions", target.filename), formatSessionMarkdown(target));
    store.appendChangelog(
      input.agent,
      input.auto_closed ? "hook_session_end" : "nodus_session_end",
      target.filename,
      (target.summary ?? target.status).slice(0, 80),
    );
    return target;
  });
}

export function autoCloseStaleSessions(store: NodusStore, maxAgeMs = 24 * 60 * 60 * 1000): string[] {
  const now = Date.now();
  const closed: string[] = [];
  for (const s of listSessions(store)) {
    if (s.status !== "open") continue;
    const startedMs = Date.parse(s.started);
    if (Number.isFinite(startedMs) && now - startedMs > maxAgeMs) {
      s.status = "auto-closed";
      s.ended = nowIso();
      s.summary = s.summary ?? "Auto-closed after 24h by nodus_sync.";
      writeAtomic(store.p("sessions", s.filename), formatSessionMarkdown(s));
      closed.push(s.filename);
    }
  }
  return closed;
}
