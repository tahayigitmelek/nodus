---
name: adr
description: "Propose a new Architecture Decision Record (ADR)"
---

Propose an ADR based on `(whatever the user typed after the command, if anything)`. Check existing ADRs with `nodus_adr_list` first to see if this supersedes or depends on an existing decision. Call `nodus_adr_propose` with clear context, decision, consequences, and alternatives. Remind the user that ADRs stay `proposed` until a human approves or rejects them via `nodusctl adr approve|reject` or `nodus_ui`.
