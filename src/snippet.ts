import fs from "node:fs";
import path from "node:path";

export const SNIPPET = `<!-- nodus:begin -->
## Project memory protocol (nodus)

This project uses \`nodus\` (\`.nodus/\`) for long-term memory, requirements, architecture governance, tasks, and session continuity:

1. **Start of session:** call \`nodus_session_start\` (or \`nodus_brief\`) to load the current milestone, ready tasks, blockers, and recent ADRs.
2. **Tasks:** pick ready work via \`nodus_task_list\` (\`ready: true\`), claim with \`nodus_task_start\`, and finish with \`nodus_task_complete\`. Include the returned \`Nodus-Task: T-xxx\` trailer in commits.
3. **Architecture & ADRs:** propose significant decisions with \`nodus_adr_propose\`. Only humans approve or reject ADRs (via \`nodusctl adr approve|reject\` or the local UI). Update \`ARCHITECTURE.md\` prose only via \`nodus_architecture_update\` after an ADR is accepted.
4. **Drift checks:** run \`nodus_audit_rules\` for deterministic import-layer checks, and \`nodus_audit_context\` + \`nodus_audit_report\` for semantic audits.
5. **End of session:** call \`nodus_session_end\` with summary, completed items, decisions, and pending work. Run \`nodus_sync\` if you edited \`.nodus/\` files directly.
<!-- nodus:end -->
`;

export function appendSnippet(file: string): string {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (existing.includes("<!-- nodus:begin -->")) return `${file} already has the nodus block.`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, (existing ? existing.trimEnd() + "\n\n" : "") + SNIPPET);
  return `Added the nodus block to ${file}.`;
}

export function instructionFiles(root: string, files?: string[]): string[] {
  const chosen = files?.length ? files : ["AGENTS.md", ...(fs.existsSync(path.join(root, "GEMINI.md")) ? ["GEMINI.md"] : [])];
  return chosen.map((f) => {
    const abs = path.resolve(root, f);
    if (path.relative(root, abs).startsWith("..")) throw new Error(`nodus: "${f}" is outside the project`);
    return abs;
  });
}
