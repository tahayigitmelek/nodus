import path from "node:path";
import YAML from "yaml";
import { readIfExists, writeAtomic } from "./fsutil.js";
import type { NodusConfig } from "./types.js";

export const DEFAULT_CONFIG: NodusConfig = {
  contract: 1,
  brief_token_budget: 1500,
  stop_hook_reminder: false,
  audit: {
    languages: ["js", "ts", "python"],
    ignore: ["node_modules/**", "dist/**", ".git/**", ".nodus/**", "**/__pycache__/**", ".venv/**"],
  },
  ui: {
    port: 0,
  },
};

export function loadConfig(nodusDir: string): NodusConfig {
  const raw = readIfExists(path.join(nodusDir, "config.yaml"));
  if (!raw) return structuredClone(DEFAULT_CONFIG);
  try {
    const parsed = (YAML.parse(raw) ?? {}) as Partial<NodusConfig>;
    return {
      contract: parsed.contract ?? DEFAULT_CONFIG.contract,
      brief_token_budget: parsed.brief_token_budget ?? DEFAULT_CONFIG.brief_token_budget,
      stop_hook_reminder: parsed.stop_hook_reminder ?? DEFAULT_CONFIG.stop_hook_reminder,
      audit: {
        languages: parsed.audit?.languages ?? [...DEFAULT_CONFIG.audit.languages],
        ignore: parsed.audit?.ignore ?? [...DEFAULT_CONFIG.audit.ignore],
      },
      ui: {
        port: parsed.ui?.port ?? DEFAULT_CONFIG.ui.port,
      },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(nodusDir: string, config: NodusConfig): void {
  writeAtomic(path.join(nodusDir, "config.yaml"), YAML.stringify(config));
}
