import path from "node:path";

export type HooksHost = "gemini" | "codex" | "antigravity";

export function hooksConfig(host: HooksHost, bin: string): string {
  const exe = path.resolve(bin);
  const cmd = (hook: string) => `"${process.execPath}" "${exe}" hook ${hook} --agent ${host} --format ${host}`;

  if (host === "antigravity") {
    const block = {
      nodus: {
        SessionStart: [{ type: "command", command: cmd("session-start"), timeout: 10 }],
        Stop: [{ type: "command", command: cmd("turn-end"), timeout: 15 }],
        PreToolUse: [
          {
            matcher: "run_command|write_to_file|replace_file_content|multi_replace_file_content",
            hooks: [{ type: "command", command: cmd("pre-tool-use"), timeout: 10 }],
          },
        ],
      },
    };
    return JSON.stringify(block, null, 2);
  }

  if (host === "gemini") {
    const block = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", name: "nodus-session-start", command: cmd("session-start"), timeout: 10000 }] }],
        BeforeTool: [
          {
            matcher: "run_shell_command|write_file|replace",
            hooks: [{ type: "command", name: "nodus-adr-gate", command: cmd("pre-tool-use"), timeout: 10000 }],
          },
        ],
        SessionEnd: [{ hooks: [{ type: "command", name: "nodus-session-end", command: cmd("session-end"), timeout: 10000 }] }],
        AfterAgent: [{ hooks: [{ type: "command", name: "nodus-turn-end", command: cmd("turn-end"), timeout: 15000 }] }],
      },
    };
    return JSON.stringify(block, null, 2);
  }

  const block = {
    hooks: {
      SessionStart: [
        {
          matcher: "startup|resume|clear|compact|fork",
          hooks: [{ type: "command", command: cmd("session-start"), statusMessage: "nodus: loading project brief" }],
        },
      ],
      PreToolUse: [
        {
          matcher: "^(shell|apply_patch)$",
          hooks: [{ type: "command", command: cmd("pre-tool-use"), timeout: 10, statusMessage: "nodus: checking ADR gate" }],
        },
      ],
      SessionEnd: [{ hooks: [{ type: "command", command: cmd("session-end"), timeout: 5, statusMessage: "nodus: closing session" }] }],
      Stop: [{ hooks: [{ type: "command", command: cmd("turn-end"), timeout: 15, statusMessage: "nodus: checking session end" }] }],
    },
  };
  return JSON.stringify(block, null, 2);
}

export function hooksConfigHint(host: HooksHost): string {
  if (host === "antigravity") {
    return "merge the object below into ~/.gemini/config/hooks.json (or .agents/hooks.json in the project)";
  }
  return host === "gemini"
    ? "merge the hooks object below into .gemini/settings.json (project) or ~/.gemini/settings.json (user)"
    : "merge the hooks object below into .codex/hooks.json (trusted project) or ~/.codex/hooks.json";
}
