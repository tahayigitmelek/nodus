import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  card,
  emptyState,
  esc,
  headerBar,
  icon,
  liveBadge,
  pixelCss,
  progressBar,
  sectionHead,
  stat,
  tag,
  type Tone,
} from "pixelkit";
import { decideAdr, listAdrs, proposeAdr } from "../domain/adr.js";
import { NODUS_ACCENT, NODUS_MARK } from "../core/brand.js";
import { buildBrief } from "../domain/brief.js";
import { readIfExists, writeAtomic } from "../core/fsutil.js";
import { nextId } from "../core/ids.js";
import { listSessions } from "../domain/sessions.js";
import { NodusStore } from "../core/store.js";
import { runSync } from "../domain/sync.js";
import type { Priority, Task, TaskStatus } from "../core/types.js";

interface UiStateFile {
  pid: number;
  port: number;
  url: string;
  started: string;
}

const IDLE_TIMEOUT_MS = 0;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function readRunningUi(store: NodusStore): UiStateFile | undefined {
  const file = store.p(".runtime/ui.json");
  const raw = readIfExists(file);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as UiStateFile;
    if (isPidAlive(parsed.pid)) return parsed;
  } catch {
    // ignore corrupt ui.json
  }
  fs.rmSync(file, { force: true });
  return undefined;
}

export function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // non-fatal
  }
}

const TONE: Record<string, Tone> = {
  in_progress: "active",
  active: "active",
  proposed: "active",
  open: "active",
  todo: "idle",
  backlog: "idle",
  planned: "idle",
  review: "active",
  done: "done",
  completed: "done",
  accepted: "done",
  closed: "done",
  resolved: "done",
  blocked: "error",
  rejected: "error",
  superseded: "idle",
  deprecated: "idle",
  cancelled: "idle",
  "auto-closed": "idle",
};

function collectNodusFiles(nodusDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".runtime") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md") || entry.name.endsWith(".yaml")) {
        out.push(path.relative(nodusDir, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(nodusDir);
  return out.sort();
}

function renderFileTree(files: string[], selectedFile: string | undefined): string {
  const rootFiles: string[] = [];
  const folders = new Map<string, string[]>();
  for (const f of files) {
    const slash = f.indexOf("/");
    if (slash === -1) {
      rootFiles.push(f);
    } else {
      const dir = f.slice(0, slash);
      const list = folders.get(dir) ?? [];
      list.push(f);
      folders.set(dir, list);
    }
  }

  const renderBtn = (f: string, label: string) =>
    `<a class="file-btn${f === selectedFile ? " active" : ""}" href="/?tab=files&file=${encodeURIComponent(f)}" title="${esc(f)}">${esc(label)}</a>`;

  const parts: string[] = [];
  if (rootFiles.length) {
    parts.push(`<details class="folder-group" open>
      <summary class="folder-summary"><span>.nodus/</span><span class="count">${rootFiles.length}</span></summary>
      <div class="folder-files">${rootFiles.map((f) => renderBtn(f, f)).join("")}</div>
    </details>`);
  }
  for (const [dir, items] of [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    parts.push(`<details class="folder-group" open>
      <summary class="folder-summary"><span>${esc(dir)}/</span><span class="count">${items.length}</span></summary>
      <div class="folder-files">${items.map((f) => renderBtn(f, f.slice(dir.length + 1))).join("")}</div>
    </details>`);
  }
  return parts.join("");
}

const EXTRA_CSS = `
.tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 16px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.tab { padding: 5px 10px; border: 1px solid var(--line); border-radius: 2px; background: var(--surface); color: var(--dim); cursor: pointer; font: 12px var(--mono); }
.tab:hover { color: var(--text); border-color: var(--text); }
.tab.active { background: var(--accent); color: var(--bg); border-color: var(--accent); font-weight: 600; }
.tab-panel { display: none; }
.tab-panel.active { display: block; }
.search-bar { display: flex; gap: 8px; align-items: center; }
.col { padding: 10px; }
.col h3 { display: flex; align-items: center; justify-content: space-between; font-size: 12px; margin-bottom: 8px; }
.col ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; max-height: 440px; overflow-y: auto; }
.task { padding: 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 2px; display: flex; flex-direction: column; gap: 3px; font-size: 12px; }
.task.active { border-color: var(--accent); }
.task.error { border-color: var(--err); }
.task-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.adr-form, .create-form { margin-top: 10px; padding: 12px; background: var(--bg); border: 1px solid var(--line); border-radius: 2px; display: grid; gap: 8px; }
.adr-form .row, .create-form .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.create-box { margin-bottom: 14px; }
.create-box > summary { cursor: pointer; font: 600 12px var(--mono); color: var(--accent); list-style: none; display: flex; align-items: center; gap: 6px; }
.create-box > summary::-webkit-details-marker { display: none; }
.create-form textarea, .create-form select, .create-form input { width: 100%; box-sizing: border-box; font: 12px var(--mono); padding: 6px 8px; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 2px; }
.create-form .row > * { flex: 1; min-width: 140px; width: auto; }
.file-grid { display: grid; grid-template-columns: 260px 1fr; gap: 12px; align-items: start; }
@media (max-width: 720px) { .file-grid { grid-template-columns: 1fr; } }
.file-list { display: flex; flex-direction: column; gap: 8px; }
.folder-group { border: 1px solid var(--line); border-radius: 2px; background: var(--surface); padding: 6px; }
.folder-summary { display: flex; justify-content: space-between; align-items: center; cursor: pointer; font: 600 12px var(--mono); color: var(--text); padding: 2px 4px; }
.folder-files { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; padding-left: 8px; border-left: 1px solid var(--line); }
.file-btn { text-align: left; padding: 5px 8px; background: var(--bg); border: 1px solid transparent; color: var(--dim); font: 12px var(--mono); cursor: pointer; border-radius: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-btn.active, .file-btn:hover { color: var(--text); border-color: var(--accent); }
.file-head { display: flex; justify-content: space-between; align-items: center; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--line); font: 12px var(--mono); }
.flash { padding: 8px 12px; margin-top: 12px; border: 1px solid var(--accent); background: var(--surface); border-radius: 2px; }
.flash.err { border-color: var(--err); color: var(--err); }
`;

export function renderUiHtml(
  store: NodusStore,
  actionNonces: Map<string, string>,
  opts: { activeTab?: string; flash?: { msg: string; err?: boolean }; selectedFile?: string } = {},
): string {
  const tasks = store.listTasks();
  const backlog = store.listBacklog();
  const milestones = store.listMilestones();
  const adrs = listAdrs(store);
  const sessions = [...listSessions(store)].reverse();
  const blockers = store.listBlockers();
  const debt = store.listDebt();
  const sync = runSync(store, { readOnly: true });
  const briefText = buildBrief(store);
  const auditMd = readIfExists(store.p("reports/ARCHITECTURE_AUDIT.md")) ?? "_No audit run yet._";
  const files = collectNodusFiles(store.nodusDir);
  const activeTab = opts.activeTab ?? "overview";

  const readyCount = tasks.filter((t) => store.isTaskReady(t, tasks)).length;
  const inProgCount = tasks.filter((t) => t.status === "in_progress").length;
  const openBlockers = blockers.filter((b) => b.status === "open");
  const proposedAdrs = adrs.filter((a) => a.frontmatter.status === "proposed");

  const statsHtml = `<div class="grid stats">
    ${stat({ label: "Ready Tasks", value: readyCount, icon: "task", tone: readyCount > 0 ? "active" : "idle" })}
    ${stat({ label: "In Progress", value: inProgCount, icon: "activity", tone: inProgCount > 0 ? "active" : "idle" })}
    ${stat({ label: "Open Blockers", value: openBlockers.length, icon: "alert", tone: openBlockers.length > 0 ? "error" : "idle" })}
    ${stat({ label: "Proposed ADRs", value: proposedAdrs.length, icon: "adr", tone: proposedAdrs.length > 0 ? "active" : "idle" })}
    ${stat({ label: "Sessions", value: sessions.length, icon: "session" })}
  </div>`;

  // Roadmap panel
  const roadmapHtml = milestones.length
    ? `<div class="grid">${milestones
        .map((m) => {
          const mTasks = tasks.filter((t) => t.milestone === m.id && t.status !== "cancelled");
          const done = mTasks.filter((t) => t.status === "done").length;
          return card({
            title: `${m.id} · ${m.title}`,
            tags: tag(m.status, TONE[m.status] ?? "idle"),
            meta: m.target_date ? `target ${m.target_date}` : undefined,
            open: m.status === "active",
            body: `${progressBar(done, mTasks.length)}${m.body ? `<p>${esc(m.body)}</p>` : ""}`,
          });
        })
        .join("")}</div>`
    : emptyState("No milestones yet", "Add one with nodus_milestone_add");

  // Tasks board + manual user task creation (U-xxx)
  const taskFormNonce = crypto.randomBytes(16).toString("hex");
  actionNonces.set("__add_task__", taskFormNonce);
  const nextUserTaskId = nextId(store.nodusDir, "U");
  const milestoneOpts = milestones
    .map((m) => `<option value="${esc(m.id)}">${esc(m.id)} · ${esc(m.title)}</option>`)
    .join("");
  const addTaskForm = `<details class="panel create-box">
    <summary>+ Add Manual Task (${esc(nextUserTaskId)})</summary>
    <form class="create-form" method="POST" action="/api/task/add">
      <input type="hidden" name="form_nonce" value="${esc(taskFormNonce)}"/>
      <div class="row">
        <input name="title" placeholder="Task title (required)" required style="flex:2;min-width:220px"/>
        <select name="priority">
          <option value="high">priority: high</option>
          <option value="medium" selected>priority: medium</option>
          <option value="low">priority: low</option>
        </select>
        <select name="status">
          <option value="todo" selected>status: todo</option>
          <option value="in_progress">status: in_progress</option>
          <option value="blocked">status: blocked</option>
        </select>
      </div>
      <div class="row">
        <select name="milestone">
          <option value="">milestone: none</option>
          ${milestoneOpts}
        </select>
        <input name="owner" data-remember="approver" placeholder="Owner (default: human)"/>
      </div>
      <textarea name="body" rows="2" placeholder="Details, acceptance criteria, or notes (optional)"></textarea>
      <div><button class="btn primary" type="submit">${icon("task", 12)} Add Task</button></div>
    </form>
  </details>`;

  const cols: TaskStatus[] = ["todo", "in_progress", "blocked", "done"];
  const taskCol = (status: TaskStatus) => {
    const items = tasks.filter((t) => t.status === status);
    const listHtml = items.length
      ? items
          .map((t: Task) => {
            const waits = store.unmetDependencies(t, tasks);
            const meta = [t.priority, t.owner ? `@${t.owner}` : "", waits.length ? `waits on ${waits.join(",")}` : ""]
              .filter(Boolean)
              .join(" · ");
            const isUserTask = t.id.startsWith("U-");
            return `<li class="task ${TONE[status] ?? "idle"}" data-search="${esc((t.id + " " + t.title + " " + (t.owner ?? "")).toLowerCase())}">
              <div class="task-head"><b>${esc(t.title)}</b>${isUserTask ? tag("user", "active") : ""}</div>
              <span class="dim">${esc(t.id)}${meta ? " · " + esc(meta) : ""}</span>
            </li>`;
          })
          .join("")
      : `<li class="dim">—</li>`;
    return `<div class="col"><h3>${tag(status, TONE[status] ?? "idle")}<span class="count">${items.length}</span></h3><ul>${listHtml}</ul></div>`;
  };
  const tasksHtml = `${addTaskForm}<div class="grid board">${cols.map(taskCol).join("")}</div>
    ${backlog.length ? `<section>${sectionHead("backlog", "Backlog", "summary", backlog.length)}<div class="grid">${backlog.map((b) => card({ title: `${b.id} · ${b.title}`, tags: tag(b.priority), body: b.body ? `<p>${esc(b.body)}</p>` : "<p class='dim'>No notes.</p>" })).join("")}</div></section>` : ""}`;

  // ADRs panel with per-action nonce & UI ADR proposal form
  const adrFormNonce = crypto.randomBytes(16).toString("hex");
  actionNonces.set("__propose_adr__", adrFormNonce);
  const nextAdrId = nextId(store.nodusDir, "ADR");
  const proposeAdrForm = `<details class="panel create-box"${adrs.length === 0 ? " open" : ""}>
    <summary>+ Propose New ADR (Next: ${esc(nextAdrId)})</summary>
    <form class="create-form" method="POST" action="/api/adr/propose">
      <input type="hidden" name="form_nonce" value="${esc(adrFormNonce)}"/>
      <div class="row">
        <input name="title" placeholder="ADR title (e.g. Use PostgreSQL for primary storage)" required style="flex:2;min-width:220px"/>
        <input name="author" data-remember="approver" placeholder="Your name (default: human)"/>
      </div>
      <textarea name="context" rows="3" placeholder="Context: What is the issue or motivation? (required)" required></textarea>
      <textarea name="decision" rows="3" placeholder="Decision: What change are we making? (required)" required></textarea>
      <div class="row">
        <textarea name="consequences" rows="2" placeholder="Consequences (optional)"></textarea>
        <textarea name="alternatives" rows="2" placeholder="Alternatives considered (optional)"></textarea>
      </div>
      <div><button class="btn primary" type="submit">${icon("adr", 12)} Propose ADR</button></div>
    </form>
  </details>`;

  const adrsListHtml = adrs.length
    ? `<div class="grid">${adrs
        .map((a) => {
          const fm = a.frontmatter;
          let approveForm = "";
          if (fm.status === "proposed") {
            const nonce = crypto.randomBytes(16).toString("hex");
            actionNonces.set(fm.id, nonce);
            approveForm = `<form class="adr-form" method="POST" action="/api/adr/decide">
              <input type="hidden" name="id" value="${esc(fm.id)}"/>
              <input type="hidden" name="nonce" value="${esc(nonce)}"/>
              <input type="hidden" name="confirm_id" value="${esc(fm.id)}"/>
              <div class="dim">Human Decision Gate · <code>${esc(fm.id)}</code>:</div>
              <div class="row">
                <input name="approver" data-remember="approver" placeholder="Your name" required style="width:160px"/>
                <input name="note" placeholder="Optional note" style="flex:1;min-width:160px"/>
              </div>
              <div class="row">
                <button class="btn primary" type="submit" name="decision" value="accepted">${icon("check", 12)} Approve</button>
                <button class="btn danger" type="submit" name="decision" value="rejected">${icon("close", 12)} Reject</button>
              </div>
            </form>`;
          }
          return card({
            title: `${fm.id}: ${fm.title}`,
            tags: tag(fm.status, TONE[fm.status] ?? "idle"),
            meta: fm.date,
            open: fm.status === "proposed",
            attrs: `data-search="${esc((fm.id + " " + fm.title + " " + fm.status).toLowerCase())}"`,
            body: `<pre>${esc(a.body)}</pre>${approveForm}`,
          });
        })
        .join("")}</div>`
    : emptyState("No ADRs yet", "Use the form above or nodus_adr_propose");
  const adrsHtml = `${proposeAdrForm}${adrsListHtml}`;

  // Sessions panel
  const sessionsHtml = sessions.length
    ? `<div class="grid">${sessions
        .map((s) =>
          card({
            title: `${s.agent} — ${s.goal || s.filename}`,
            tags: tag(s.status, TONE[s.status] ?? "idle"),
            meta: s.started.slice(0, 16).replace("T", " "),
            body: `<p>${esc(s.summary ?? "In progress.")}</p>
              ${s.files.length ? `<h4>Modified Files (${s.files.length})</h4><pre>${esc(s.files.join("\n"))}</pre>` : ""}
              ${s.commits.length ? `<h4>Commits</h4><pre>${esc(s.commits.join("\n"))}</pre>` : ""}`,
          }),
        )
        .join("")}</div>`
    : emptyState("No sessions recorded yet");

  // Blockers & Debt panel
  const blockersHtml = `<div class="grid two">
    <div>${sectionHead("blockers", "Blockers", "alert", blockers.length)}${
      blockers.length
        ? blockers.map((b) => card({ title: `${b.id} · ${b.title}`, tags: tag(b.status, TONE[b.status] ?? "idle"), body: `<p>${esc(b.body || "No details.")}</p>` })).join("")
        : emptyState("No blockers")
    }</div>
    <div>${sectionHead("debt", "Technical Debt", "debt", debt.length)}${
      debt.length
        ? debt.map((d) => card({ title: `${d.id} · ${d.title}`, tags: tag(d.status, TONE[d.status] ?? "idle"), body: `<p>${esc(d.body || "No details.")}</p>` })).join("")
        : emptyState("No tech debt items")
    }</div>
  </div>`;

  // Audit panel
  const auditHtml = `<div class="panel">
    <h4>Sync Status: ${sync.ok ? tag("OK", "done") : tag("ISSUES", "error")}</h4>
    ${sync.errors.length ? `<pre class="err-text">${esc(sync.errors.join("\n"))}</pre>` : ""}
    ${sync.warnings.length ? `<pre>${esc(sync.warnings.join("\n"))}</pre>` : ""}
    <h4>ARCHITECTURE_AUDIT.md</h4>
    <pre>${esc(auditMd)}</pre>
  </div>`;

  // Raw files browser with folder tree
  const selectedFile = opts.selectedFile && files.includes(opts.selectedFile) ? opts.selectedFile : files[0];
  const fileContent = selectedFile ? readIfExists(store.p(selectedFile)) ?? "" : "";
  const fileLines = fileContent ? fileContent.split("\n").length : 0;
  const fileBreadcrumb = selectedFile ? selectedFile.split("/").join(" / ") : "";
  const filesHtml = files.length
    ? `<div class="file-grid">
        <div class="file-list">${renderFileTree(files, selectedFile)}</div>
        <div class="panel">
          <div class="file-head"><span>${esc(fileBreadcrumb)}</span><span class="dim">${fileLines} lines</span></div>
          <pre>${esc(fileContent)}</pre>
        </div>
      </div>`
    : emptyState("No files in .nodus");

  const tabs: Array<[string, string]> = [
    ["overview", "Overview"],
    ["roadmap", "Roadmap"],
    ["tasks", "Tasks"],
    ["adrs", `ADRs (${proposedAdrs.length} pending)`],
    ["sessions", "Sessions"],
    ["blockers", "Blockers & Debt"],
    ["audit", "Audit"],
    ["files", "Files"],
  ];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>nodus — ${esc(path.basename(store.root))}</title>
<style>${pixelCss(NODUS_ACCENT)}${EXTRA_CSS}</style>
</head>
<body>
${headerBar({
  brand: "NODUS",
  mark: NODUS_MARK,
  project: path.basename(store.root),
  right: `<div class="search-bar"><input id="filter" placeholder="/ to filter" style="width:160px"/>${liveBadge(true)}</div>`,
})}
<div class="wrap">
  ${opts.flash ? `<div class="flash${opts.flash.err ? " err" : ""}">${esc(opts.flash.msg)}</div>` : ""}
  ${statsHtml}
  <div class="tabs">${tabs
    .map(
      ([id, label]) =>
        `<button class="tab${id === activeTab ? " active" : ""}" data-tab="${id}">${esc(label)}</button>`,
    )
    .join("")}</div>

  <div class="tab-panel${activeTab === "overview" ? " active" : ""}" data-panel="overview">
    <section>${sectionHead("brief", "Project Brief", "summary")}<div class="summary">${esc(briefText)}</div></section>
  </div>
  <div class="tab-panel${activeTab === "roadmap" ? " active" : ""}" data-panel="roadmap"><section>${roadmapHtml}</section></div>
  <div class="tab-panel${activeTab === "tasks" ? " active" : ""}" data-panel="tasks"><section>${tasksHtml}</section></div>
  <div class="tab-panel${activeTab === "adrs" ? " active" : ""}" data-panel="adrs"><section>${adrsHtml}</section></div>
  <div class="tab-panel${activeTab === "sessions" ? " active" : ""}" data-panel="sessions"><section>${sessionsHtml}</section></div>
  <div class="tab-panel${activeTab === "blockers" ? " active" : ""}" data-panel="blockers"><section>${blockersHtml}</section></div>
  <div class="tab-panel${activeTab === "audit" ? " active" : ""}" data-panel="audit"><section>${auditHtml}</section></div>
  <div class="tab-panel${activeTab === "files" ? " active" : ""}" data-panel="files"><section>${filesHtml}</section></div>
</div>
<script>
(() => {
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.tab-panel');
  const activate = (id) => {
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === id));
    panels.forEach(p => p.classList.toggle('active', p.dataset.panel === id));
  };
  tabs.forEach(t => t.addEventListener('click', () => activate(t.dataset.tab)));

  const filter = document.getElementById('filter');
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== filter && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      filter?.focus();
    }
  });
  filter?.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    document.querySelectorAll('[data-search]').forEach(el => {
      el.style.display = !q || el.dataset.search.includes(q) ? '' : 'none';
    });
  });

  const savedApprover = localStorage.getItem('nodus_approver') || '';
  document.querySelectorAll('input[data-remember="approver"]').forEach(el => {
    if (!el.value && savedApprover) el.value = savedApprover;
    el.addEventListener('change', () => {
      if (el.value.trim()) localStorage.setItem('nodus_approver', el.value.trim());
    });
  });

  const es = new EventSource('/events');
  const badge = document.getElementById('live-badge');
  es.addEventListener('change', () => location.reload());
  es.onerror = () => {
    badge?.classList.remove('live');
    if (badge) badge.querySelector('span:last-child').textContent = 'RECONNECTING';
  };
  es.onopen = () => {
    badge?.classList.add('live');
    if (badge) badge.querySelector('span:last-child').textContent = 'LIVE';
  };
})();
</script>
</body>
</html>`;
}

export async function startUiServer(
  store: NodusStore,
  opts: { port?: number; open?: boolean; idleTimeoutMs?: number } = {},
): Promise<{ url: string; port: number; reused: boolean; close: () => void }> {
  store.ensureExists();
  const existing = readRunningUi(store);
  if (existing) {
    if (opts.open) openBrowser(existing.url);
    return { ...existing, reused: true, close: () => {} };
  }

  const actionNonces = new Map<string, string>();
  const sseClients = new Set<http.ServerResponse>();
  let idleTimer: NodeJS.Timeout | undefined;
  const idleMs = opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS;

  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleMs > 0) {
      idleTimer = setTimeout(() => {
        server.close();
      }, idleMs);
      idleTimer.unref();
    }
  };

  const readPostParams = (req: http.IncomingMessage, cb: (params: Record<string, string>) => void) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const ct = req.headers["content-type"] ?? "";
      const params = ct.includes("application/json")
        ? (JSON.parse(rawBody) as Record<string, string>)
        : Object.fromEntries(new URLSearchParams(rawBody).entries());
      cb(params);
    });
  };

  const renderFlash = (res: http.ServerResponse, status: number, activeTab: string, msg: string) => {
    const html = renderUiHtml(store, actionNonces, { activeTab, flash: { msg, err: true } });
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  };

  const server = http.createServer((req, res) => {
    resetIdle();
    const u = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && u.pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (req.method === "POST" && u.pathname === "/api/adr/decide") {
      readPostParams(req, (params) => {
        const id = params.id ?? "";
        const nonce = params.nonce ?? "";
        const confirmId = params.confirm_id ?? id;
        const decision = params.decision as "accepted" | "rejected";
        const approver = (params.approver ?? "").trim();
        const note = params.note;

        const expectedNonce = actionNonces.get(id);
        if (!expectedNonce || nonce !== expectedNonce) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: invalid or expired confirmation nonce");
          return;
        }
        if (confirmId !== id) {
          renderFlash(res, 400, "adrs", `Confirmation mismatch: expected "${id}".`);
          return;
        }
        if (!approver || (decision !== "accepted" && decision !== "rejected")) {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Bad Request: approver and valid decision required");
          return;
        }

        try {
          actionNonces.delete(id);
          decideAdr(store, { id, decision, approver, channel: "ui", note });
          res.writeHead(303, { Location: "/?tab=adrs" });
          res.end();
        } catch (err) {
          renderFlash(res, 409, "adrs", (err as Error).message);
        }
      });
      return;
    }

    if (req.method === "POST" && u.pathname === "/api/adr/propose") {
      readPostParams(req, (params) => {
        const nonce = params.form_nonce ?? params.nonce ?? "";
        const expectedNonce = actionNonces.get("__propose_adr__");
        if (!expectedNonce || nonce !== expectedNonce) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: invalid or expired form nonce");
          return;
        }
        const title = (params.title ?? "").trim();
        const context = (params.context ?? "").trim();
        const decision = (params.decision ?? "").trim();
        const author = (params.author ?? "").trim() || "human";
        const consequences = (params.consequences ?? "").trim() || undefined;
        const alternatives = (params.alternatives ?? "").trim() || undefined;

        if (!title || !context || !decision) {
          renderFlash(res, 400, "adrs", "ADR title, context, and decision are required.");
          return;
        }

        try {
          actionNonces.delete("__propose_adr__");
          proposeAdr(store, author, { title, context, decision, consequences, alternatives });
          res.writeHead(303, { Location: "/?tab=adrs" });
          res.end();
        } catch (err) {
          renderFlash(res, 409, "adrs", (err as Error).message);
        }
      });
      return;
    }

    if (req.method === "POST" && u.pathname === "/api/task/add") {
      readPostParams(req, (params) => {
        const nonce = params.form_nonce ?? params.nonce ?? "";
        const expectedNonce = actionNonces.get("__add_task__");
        if (!expectedNonce || nonce !== expectedNonce) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: invalid or expired form nonce");
          return;
        }
        const title = (params.title ?? "").trim();
        if (!title) {
          renderFlash(res, 400, "tasks", "Task title is required.");
          return;
        }
        const rawPriority = params.priority ?? "medium";
        const priority: Priority = rawPriority === "high" || rawPriority === "low" ? rawPriority : "medium";
        const rawStatus = params.status ?? "todo";
        const status: Exclude<TaskStatus, "backlog"> =
          rawStatus === "in_progress" || rawStatus === "blocked" || rawStatus === "done" ? rawStatus : "todo";
        const owner = (params.owner ?? "").trim() || undefined;
        const milestone = (params.milestone ?? "").trim() || undefined;
        const body = (params.body ?? "").trim() || undefined;

        try {
          actionNonces.delete("__add_task__");
          store.addTask(owner ?? "human", {
            title,
            priority,
            status,
            milestone,
            owner,
            body,
            prefix: "U",
          });
          res.writeHead(303, { Location: "/?tab=tasks" });
          res.end();
        } catch (err) {
          renderFlash(res, 409, "tasks", (err as Error).message);
        }
      });
      return;
    }

    if (req.method === "GET" && u.pathname === "/") {
      const tab = u.searchParams.get("tab") ?? "overview";
      const file = u.searchParams.get("file") ?? undefined;
      const html = renderUiHtml(store, actionNonces, { activeTab: tab, selectedFile: file });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });

  // Watch .nodus/ for live SSE updates
  let watcher: fs.FSWatcher | undefined;
  let debounce: NodeJS.Timeout | undefined;
  try {
    watcher = fs.watch(store.nodusDir, { recursive: true }, (_ev, filename) => {
      if (!filename || filename.includes(".runtime")) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        for (const client of sseClients) {
          client.write(`event: change\ndata: ${JSON.stringify({ file: filename })}\n\n`);
        }
      }, 150);
    });
  } catch {
    // recursive watch may not be supported on some Linux setups; non-fatal
  }

  const desiredPort = opts.port ?? store.config().ui.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(desiredPort, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : desiredPort;
  const url = `http://127.0.0.1:${port}/`;

  const state: UiStateFile = { pid: process.pid, port, url, started: new Date().toISOString() };
  writeAtomic(store.p(".runtime/ui.json"), JSON.stringify(state, null, 2));
  resetIdle();

  const cleanup = () => {
    try {
      const cur = readIfExists(store.p(".runtime/ui.json"));
      if (cur && JSON.parse(cur).pid === process.pid) {
        fs.rmSync(store.p(".runtime/ui.json"), { force: true });
      }
    } catch {
      // ignore
    }
  };

  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.once("exit", cleanup);

  server.on("close", () => {
    watcher?.close();
    if (idleTimer) clearTimeout(idleTimer);
    cleanup();
  });

  if (opts.open) openBrowser(url);

  return {
    url,
    port,
    reused: false,
    close: () => server.close(),
  };
}

export async function ensureUiServerDaemon(
  store: NodusStore,
  opts: { port?: number; open?: boolean } = {},
): Promise<{ url: string; port: number; reused: boolean }> {
  store.ensureExists();
  const existing = readRunningUi(store);
  if (existing) {
    if (opts.open) openBrowser(existing.url);
    return { url: existing.url, port: existing.port, reused: true };
  }

  const entry = process.argv[1];
  if (entry && !entry.endsWith(".ts")) {
    const args = [entry, "ui"];
    if (opts.port !== undefined) args.push("--port", String(opts.port));
    try {
      const child = spawn(process.execPath, args, {
        cwd: store.root,
        env: { ...process.env, NODUS_ROOT: store.root },
        detached: true,
        stdio: "ignore",
      });
      child.unref();

      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const live = readRunningUi(store);
        if (live) {
          if (opts.open) openBrowser(live.url);
          return { url: live.url, port: live.port, reused: false };
        }
      }
    } catch {
      // fall through to in-process fallback
    }
  }

  const ui = await startUiServer(store, { port: opts.port, open: opts.open });
  return { url: ui.url, port: ui.port, reused: ui.reused };
}
