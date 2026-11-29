export type TaskStatus =
  | "backlog"
  | "todo"
  | "in_progress"
  | "blocked"
  | "review"
  | "done"
  | "cancelled";

export type Priority = "critical" | "high" | "medium" | "low";

export type MilestoneStatus = "planned" | "active" | "completed" | "cancelled";

export type RequirementStatus = "draft" | "active" | "done" | "deprecated";

export type AdrStatus = "proposed" | "accepted" | "rejected" | "superseded" | "deprecated";

export type BlockerStatus = "open" | "resolved";

export type DebtStatus = "open" | "resolved";

export type SessionStatus = "open" | "closed" | "auto-closed";

export interface NodusConfig {
  contract: number;
  brief_token_budget: number;
  stop_hook_reminder: boolean;
  audit: {
    languages: Array<"js" | "ts" | "python">;
    ignore: string[];
  };
  ui: {
    port: number;
  };
}

export interface MdBlock {
  id: string;
  title: string;
  meta: Record<string, string>;
  body: string;
}

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  priority: Priority;
  milestone?: string;
  owner?: string;
  depends_on: string[];
  adrs: string[];
  created: string;
  updated: string;
  body: string;
}

export interface Milestone {
  id: string;
  title: string;
  status: MilestoneStatus;
  target_date?: string;
  created: string;
  updated: string;
  body: string;
}

export interface Requirement {
  id: string;
  title: string;
  status: RequirementStatus;
  priority: Priority;
  milestone?: string;
  created: string;
  updated: string;
  body: string;
}

export interface Blocker {
  id: string;
  title: string;
  status: BlockerStatus;
  severity: Priority;
  tasks: string[];
  owner?: string;
  created: string;
  resolved?: string;
  body: string;
}

export interface DebtItem {
  id: string;
  title: string;
  status: DebtStatus;
  severity: Priority;
  area?: string;
  tasks: string[];
  created: string;
  resolved?: string;
  body: string;
}

export interface AdrFrontmatter {
  id: string;
  title: string;
  status: AdrStatus;
  date: string;
  deciders: string[];
  supersedes?: string;
  superseded_by?: string;
  depends_on: string[];
  conflicts_with: string[];
  affects: string[];
  affects_architecture?: boolean;
  rules_base?: string;
}

export interface Adr {
  frontmatter: AdrFrontmatter;
  body: string;
  file: string;
  raw: string;
}

export interface ApprovalRecord {
  adr_id: string;
  decision: "accepted" | "rejected";
  approver: string;
  date: string;
  channel: "cli" | "ui";
  hash: string;
  note?: string;
}

export interface SessionRecord {
  filename: string;
  agent: string;
  session_key: string;
  status: SessionStatus;
  started: string;
  ended?: string;
  goal?: string;
  task_ids: string[];
  start_head?: string;
  end_head?: string;
  summary?: string;
  completed: string[];
  decisions: string[];
  pending: string[];
  files: string[];
  commits: string[];
  notes?: string;
}

export interface AuditFinding {
  severity: "error" | "warning" | "info";
  rule_or_adr: string;
  evidence: string[];
  suggestion: string;
}

export interface SyncReport {
  ok: boolean;
  regenerated: string[];
  errors: string[];
  warnings: string[];
  auto_closed_sessions: string[];
}
