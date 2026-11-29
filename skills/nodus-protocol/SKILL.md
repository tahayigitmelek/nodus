---
name: nodus-protocol
description: Use when the project has a .nodus/ directory or nodus_* MCP tools are available - loading the project brief, working on tasks, proposing ADRs, auditing architecture drift, and recording session summaries.
---

# Nodus Protocol

When working in a project with `.nodus/`:

1. **Session start:** Call `nodus_session_start` with your `goal` (attaches to any hook-started session) to get the bounded project brief.
2. **Picking and completing tasks:**
   - Find ready tasks with `nodus_task_list` (`ready: true`).
   - Claim a task with `nodus_task_start` before working on it.
   - When done, call `nodus_task_complete`. Include the returned `Nodus-Task: T-xxx` trailer in git commits.
3. **Architecture & ADRs:**
   - Never edit `ARCHITECTURE.md` `nodus-rules` directly. To propose a change, call `nodus_adr_propose` (optionally with `proposed_rules`).
   - Only humans approve or reject ADRs (via `nodusctl adr approve|reject` or `nodus_ui`). Never try to change an ADR's status to `accepted` or `rejected` yourself.
   - After an ADR is accepted, update prose sections of `ARCHITECTURE.md` via `nodus_architecture_update`.
4. **Drift checks:**
   - Run `nodus_audit_rules` for deterministic import-layer checks.
   - Run `nodus_audit_context` + `nodus_audit_report` for semantic architecture audits.
5. **Session end:** Call `nodus_session_end` with `summary`, `completed`, `decisions`, and `pending`. Git modified files and commits are recorded automatically.
6. **Housekeeping:** Run `nodus_sync` after manual `.nodus/` edits to reconcile derived tables and lint references.
