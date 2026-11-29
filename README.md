![nodus](assets/banner.svg)

# nodus

**Long-term project memory, human-gated Architecture Decision Records (ADRs), and architecture drift detection for AI coding agents.**

Every agent session starts from scratch unless the project carries its own structured memory. `nodus` keeps your project's context, requirements, roadmap, tasks, ADRs, audit reports, and session logs in plain, git-versioned Markdown under `.nodus/` — exposed through a single stdio MCP server and a local cyan-accented web UI.

---

## Core Capabilities

| Pillar | What it does |
|---|---|
| **Persistent Memory** | Tracks `PROJECT.md`, `REQUIREMENTS.md`, `ROADMAP.md`, `TASKS.md`, `BACKLOG.md`, `BLOCKERS.md`, `TECHNICAL_DEBT.md`, and `sessions/` in human-editable Markdown. |
| **Surgical Edits** | Rewrites only bullet metadata and `<!-- nodus:begin/end -->` blocks inside a cross-process mutex. Free-form human notes are preserved byte-for-byte. |
| **Human-Only ADR Gates** | Agents can propose and comment on ADRs, but **only humans** can accept or reject them via interactive TTY CLI or nonce-gated Web UI (with auto-filled ADR IDs, plus UI ADR & `U-xxx` manual task creation). |
| **Architecture Drift Audit** | Deterministic import-graph layer rules (`nodus-rules`) for JS/TS (`tsconfig.json` paths) and Python, paired with agent-assisted semantic audits. |
| **Token-Bounded Brief** | `nodus_brief` compiles active milestone, ready tasks, blockers, pending ADRs, and last session summary within a configurable token budget. |
| **Existing Repo Scan** | `nodus_init` / `nodus_scan` inspects `package.json`, `pyproject.toml`, `tsconfig.json`, and directory layout to pre-populate `PROJECT.md`. |

---

## Quick Start

```bash
# 1. Build the standalone bundle (requires Node.js 18+)
npm install
npm run build

# 2. Initialize .nodus/ in any project (automatically scans existing stack)
node dist/nodusctl.mjs init

# 3. Inspect the project brief or launch the local Web UI
node dist/nodusctl.mjs brief
node dist/nodusctl.mjs ui --open
```

---

## Architecture & Human ADR Gate

Agents never get a tool to accept or reject an ADR. Any status transition out of `proposed` is enforced across four boundaries (no MCP tool, interactive TTY CLI gate, UI nonce-gated approval form with auto-filled ADR ID, and `PreToolUse` hooks):

![nodus architecture](assets/architecture.svg)

- **`nodus_sync`** verifies that every `accepted` / `rejected` ADR has a matching SHA-256 record in `.nodus/decisions/APPROVALS.md` and flags post-approval content drift.
- **`nodus_architecture_update`** only unlocks after an ADR is `accepted`, and `nodus_adr_propose` stores a `rules_base` hash so stale rule proposals are rejected if `ARCHITECTURE.md` changed in the meantime.

---

## Architecture Drift Detection

Define layer boundaries directly inside `.nodus/ARCHITECTURE.md`:

````markdown
```nodus-rules
layers:
  ui: ["src/ui/**"]
  domain: ["src/domain/**"]
  db: ["src/db/**"]
forbid:
  - ui -> db
  - domain -> ui
```
````

- **Deterministic check (`nodus_audit_rules` / `nodusctl audit`):** Scans static JS/TS (`import`, `export from`, `require`, `tsconfig.json` aliases) and Python (`import`, `from ... import`) imports. Exits with code `1` in CI if violations exist.
- **Semantic check (`nodus_audit_context` + `nodus_audit_report`):** Provides `ARCHITECTURE.md`, accepted ADRs, and recently changed files so an agent can audit non-import architectural drift and record findings in `.nodus/reports/ARCHITECTURE_AUDIT.md`.

---

## Client Setup

<details>
<summary><b>Claude Code (Plugin + Hooks + Slash Commands)</b></summary>

```bash
claude plugin marketplace add tahayigitmelek/nodus
claude plugin install nodus@nodus
```

Slash commands included: `/nodus:init`, `/nodus:status`, `/nodus:plan`, `/nodus:adr`, `/nodus:audit`, `/nodus:ui`.

</details>

<details>
<summary><b>Antigravity CLI</b></summary>

`npm run build` generates a complete Antigravity plugin bundle in `antigravity/` (`plugin.json`, `mcp_config.json`, `hooks.json`, `skills/`, and `scripts/nodus`).

</details>

<details>
<summary><b>Codex, Gemini CLI, Cursor & Other MCP Clients</b></summary>

Register the stdio MCP server in your client configuration:

```json
{
  "mcpServers": {
    "nodus": {
      "command": "node",
      "args": ["/absolute/path/to/nodus/dist/nodusctl.mjs", "mcp"]
    }
  }
}
```

Generate host hook configs or append the `AGENTS.md` / `GEMINI.md` protocol block:

```bash
node dist/nodusctl.mjs hooks-config codex
node dist/nodusctl.mjs hooks-config antigravity
node dist/nodusctl.mjs hooks-config gemini
node dist/nodusctl.mjs snippet --write
```

</details>

---

## Storage Layout (`.nodus/`)

```text
.nodus/
├── config.yaml                  # contract: 1, brief_token_budget, audit, ui
├── .gitignore                   # ignores .runtime/
├── PROJECT.md                   # overview, tech stack, conventions
├── REQUIREMENTS.md              # R-xxx requirement blocks
├── ARCHITECTURE.md              # prose architecture + nodus-rules block
├── planning/
│   ├── ROADMAP.md               # M-xx milestones + generated table
│   ├── TASKS.md                 # T-xxx (agent) & U-xxx (manual/UI) tasks + # Done
│   └── BACKLOG.md               # unscheduled backlog items
├── progress/
│   ├── PROGRESS.md              # generated summary + notes
│   ├── COMPLETED.md             # generated table of done tasks
│   ├── CHANGELOG.md             # append-only single-line audit trail
│   └── BLOCKERS.md              # B-xxx blockers
├── decisions/
│   ├── APPROVALS.md             # human approval ledger (SHA-256)
│   └── ADR-0001-<slug>.md       # YAML frontmatter + decision body
├── reports/
│   ├── TECHNICAL_DEBT.md        # D-xxx tech debt items
│   └── ARCHITECTURE_AUDIT.md    # rules + semantic audit output
└── sessions/
    └── SESSION-<stamp>-<agent>.md
```

### Source Layout (`src/`)

```text
src/
├── core/        # NodusStore, types, IDs (T/U/M/R/ADR/B/D), Markdown parser, config, git
├── domain/      # ADR lifecycle, architecture rules audit, brief, repo scan, sessions, sync
└── interfaces/  # CLI (nodusctl), MCP server, local Web UI, hooks, AGENTS.md snippet
```

---

## Reference

<details>
<summary><b>MCP Tools (30 tools)</b></summary>

- **Project & Scan:** `nodus_init`, `nodus_scan`, `nodus_brief`, `nodus_status`, `nodus_project_update`
- **Requirements & Roadmap:** `nodus_requirement_add`, `nodus_requirement_update`, `nodus_milestone_add`, `nodus_milestone_update`
- **Tasks & Backlog:** `nodus_task_add`, `nodus_task_update`, `nodus_task_get`, `nodus_task_list`, `nodus_task_start`, `nodus_task_complete`, `nodus_backlog_add`, `nodus_backlog_promote`
- **ADRs (propose/comment only):** `nodus_adr_propose`, `nodus_adr_list`, `nodus_adr_get`, `nodus_adr_comment`
- **Progress:** `nodus_blocker_add`, `nodus_blocker_resolve`, `nodus_debt_add`, `nodus_debt_resolve`, `nodus_progress_note`
- **Sessions:** `nodus_session_start`, `nodus_session_end`, `nodus_session_list`
- **Audit, Architecture & Sync:** `nodus_audit_rules`, `nodus_audit_context`, `nodus_audit_report`, `nodus_architecture_update`, `nodus_sync`, `nodus_ui`

</details>

<details>
<summary><b>CLI Commands (`nodusctl`)</b></summary>

```text
nodusctl mcp                                   Run stdio MCP server
nodusctl init [--name ...] [--no-scan]         Initialize .nodus/ (scans codebase by default)
nodusctl scan                                  Scan existing project stack and structure
nodusctl brief                                 Print token-bounded project brief
nodusctl status                                Print sync and project summary
nodusctl sync                                  Reconcile derived Markdown & lint references
nodusctl audit                                 Run deterministic JS/TS & Python layer audit
nodusctl renumber <ID> [--file <path>]         Renumber a duplicate ID and rewrite references
nodusctl adr approve|reject <ID> --by <name>   Human-only ADR decision (interactive TTY)
nodusctl ui [--open] [--port <n>]              Start or reuse local web UI
nodusctl hooks-config <codex|antigravity|gemini> Print hooks JSON snippet
nodusctl snippet [--write [files...]]          Print or append protocol snippet
```

</details>

---

## Independent & Interop-Ready

`nodus` has zero runtime or install dependencies on any other agent plugin. It never reads `.shift/` or external state. Other tools that wish to integrate can detect `.nodus/` and read its task blocks in read-only mode (`contract: 1` in `.nodus/config.yaml`).

---

## Development

```bash
npm run typecheck
npm test
npm run build
```

MIT License
