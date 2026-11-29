---
name: init
description: "Initialize .nodus/ in this project and populate docs from the existing codebase"
---

Initialize nodus in the current project by calling `nodus_init` (which scans `package.json`, `pyproject.toml`, `tsconfig.json`, and top-level directories). If `(whatever the user typed after the command, if anything)` provides a project name or description, pass them along.

If this is an existing codebase:
1. Inspect the scan output (and run `nodus_scan` or read key entry points if needed).
2. Update `.nodus/PROJECT.md` sections (`Overview`, `Tech Stack`, `Conventions`) via `nodus_project_update`.
3. Propose initial architecture rules (`nodus_adr_propose` with `proposed_rules`) if clear layer boundaries exist, and offer to add initial requirements (`nodus_requirement_add`) or milestones (`nodus_milestone_add`).
