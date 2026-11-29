import { buildBrief } from "../domain/brief.js";
import { gitChangedFiles, isGitRepo } from "../core/git.js";
import { resolveAgent } from "../core/identity.js";
import { endSession, listSessions, startSession } from "../domain/sessions.js";
import { NodusStore } from "../core/store.js";

export type HookFormat = "claude" | "codex" | "antigravity" | "gemini";

export interface HookPayload {
  session_id?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
}

function allowOutput(format: HookFormat, context?: string): string {
  if (!context) return "";
  if (format === "antigravity") {
    return JSON.stringify({ additionalContext: context });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: context,
    },
  });
}

function denyPreToolOutput(format: HookFormat, reason: string): { code: number; stdout: string; stderr: string } {
  if (format === "claude") {
    return {
      code: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
      stderr: "",
    };
  }
  if (format === "gemini") {
    return {
      code: 0,
      stdout: JSON.stringify({ decision: "deny", reason }),
      stderr: "",
    };
  }
  return { code: 2, stdout: "", stderr: reason };
}

export function checkPreToolUse(payload: HookPayload): string | undefined {
  const tool = (payload.tool_name ?? "").toLowerCase();
  const input = payload.tool_input ?? {};

  // 1. Deny Bash / command calls invoking nodusctl adr approve|reject
  const cmd = String(input.command ?? input.CommandLine ?? input.cmd ?? "");
  if (cmd && /\bnodusctl\b[\s\S]*\badr\s+(approve|reject)\b/.test(cmd)) {
    return "nodus: ADR approval/rejection is human-only. Ask the user to run `nodusctl adr approve|reject` or use the web UI.";
  }

  // 2. Deny edits to APPROVALS.md or changing ADR status away from proposed
  const filePath = String(
    input.file_path ?? input.path ?? input.TargetFile ?? input.Path ?? "",
  ).replace(/\\/g, "/");

  if (filePath.includes(".nodus/decisions/APPROVALS.md") || filePath.endsWith("/APPROVALS.md")) {
    return "nodus: APPROVALS.md is a human-only approval ledger and cannot be edited by agents.";
  }

  if (/\.nodus\/decisions\/ADR-\d+.*\.md$/.test(filePath)) {
    const newText = String(
      input.new_string ?? input.content ?? input.ReplacementContent ?? input.Replacement ?? input.Content ?? "",
    );
    const statusMatch = /^status:\s*([a-z]+)/m.exec(newText);
    if (statusMatch && statusMatch[1] !== "proposed") {
      return `nodus: agents cannot change ADR status to "${statusMatch[1]}". Only humans approve/reject ADRs via CLI or UI.`;
    }
  }

  // Also check apply_patch / multi_replace payloads
  if (tool.includes("patch") || tool.includes("multi_replace")) {
    const raw = JSON.stringify(input);
    if (raw.includes("APPROVALS.md")) {
      return "nodus: APPROVALS.md is a human-only approval ledger.";
    }
    if (/\.nodus\/decisions\/ADR-\d+/.test(raw) && /\bstatus:\s*(accepted|rejected|superseded|deprecated)\b/.test(raw)) {
      return "nodus: agents cannot change ADR status away from proposed.";
    }
  }

  return undefined;
}

export function runHook(
  hookName: string,
  opts: { root: string; agent?: string; format?: HookFormat; stdinText?: string },
): { code: number; stdout: string; stderr: string } {
  const format: HookFormat = opts.format ?? "claude";
  let payload: HookPayload = {};
  if (opts.stdinText?.trim()) {
    try {
      payload = JSON.parse(opts.stdinText) as HookPayload;
    } catch {
      // ignore non-JSON stdin
    }
  }

  const root = payload.cwd ? payload.cwd : opts.root;
  const store = new NodusStore(root);
  const agent = resolveAgent(opts.agent);
  const sessionKey = payload.session_id;

  if (hookName === "pre-tool-use") {
    const denyReason = checkPreToolUse(payload);
    if (denyReason) return denyPreToolOutput(format, denyReason);
    return { code: 0, stdout: "", stderr: "" };
  }

  if (!store.exists()) {
    return { code: 0, stdout: "", stderr: "" };
  }

  if (hookName === "session-start") {
    startSession(store, { agent, session_key: sessionKey, attach_if_open: true });
    const brief = buildBrief(store);
    return { code: 0, stdout: allowOutput(format, brief), stderr: "" };
  }

  if (hookName === "session-end") {
    endSession(store, { agent, session_key: sessionKey, auto_closed: true });
    return { code: 0, stdout: "", stderr: "" };
  }

  if (hookName === "stop" || hookName === "turn-end") {
    const cfg = store.config();
    if (!cfg.stop_hook_reminder) return { code: 0, stdout: "", stderr: "" };
    const open = listSessions(store).find((s) => s.status === "open" && s.agent === agent);
    if (!open) return { code: 0, stdout: "", stderr: "" };
    const changed = isGitRepo(store.root) ? gitChangedFiles(store.root, open.start_head) : [];
    if (changed.length > 0) {
      const msg = "nodus: you modified project files in this session. Remember to call `nodus_session_end` when finished.";
      if (format === "claude") {
        return { code: 0, stdout: JSON.stringify({ systemMessage: msg }), stderr: "" };
      }
      return { code: 0, stdout: "", stderr: msg };
    }
    return { code: 0, stdout: "", stderr: "" };
  }

  return { code: 0, stdout: "", stderr: "" };
}
