---
name: audit
description: "Run deterministic and semantic architecture drift audit"
---

Run `nodus_audit_rules` first to check deterministic JS/TS and Python layer import rules. Then call `nodus_audit_context`, compare the codebase against `ARCHITECTURE.md` and accepted ADRs, and record any findings with `nodus_audit_report`.
