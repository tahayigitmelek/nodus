import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getAdr, proposeAdr } from "../src/domain/adr.js";
import { buildBrief } from "../src/domain/brief.js";
import { endSession, startSession } from "../src/domain/sessions.js";
import { NodusStore } from "../src/core/store.js";
import { startUiServer } from "../src/interfaces/ui.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nodus-ui-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Sessions, brief budget & UI ADR gate", () => {
  it("attaches hook-started session to explicit nodus_session_start and builds bounded brief", () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init({ name: "BriefApp", description: "Compact memory test" });
    store.addTask("claude", { title: "Implement auth", priority: "high" });

    const s1 = startSession(store, { agent: "claude", session_key: "sess-1" });
    const s2 = startSession(store, { agent: "claude", session_key: "sess-1", goal: "Build login" });
    expect(s2.filename).toBe(s1.filename);
    expect(s2.goal).toBe("Build login");

    const ended = endSession(store, {
      agent: "claude",
      session_key: "sess-1",
      summary: "Finished login flow",
      completed: ["Login endpoint"],
    });
    expect(ended?.status).toBe("closed");

    const brief = buildBrief(store);
    expect(brief).toContain("Compact memory test");
    expect(brief).toContain("Implement auth");
    expect(brief).toContain("Finished login flow");
  });

  it("serves local UI and enforces nonce + typed confirmation for ADR approval", async () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();
    const adr = proposeAdr(store, "claude", {
      title: "Use SQLite",
      context: "Local persistence",
      decision: "SQLite over JSON",
    });

    const ui = await startUiServer(store, { port: 0, idleTimeoutMs: 0 });
    try {
      const baseUrl = `http://127.0.0.1:${ui.port}`;

      // GET returns HTML with nonce directly without URL token
      const pageRes = await fetch(ui.url);
      expect(pageRes.status).toBe(200);
      const html = await pageRes.text();
      expect(html).toContain("ADR-0001");
      const nonceMatch = /name="nonce" value="([a-f0-9]+)"/.exec(html);
      expect(nonceMatch).toBeTruthy();
      const nonce = nonceMatch![1];

      // Missing/bad nonce is rejected with 403
      const badNonce = await fetch(`${baseUrl}/api/adr/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          id: adr.frontmatter.id,
          nonce: "wrong",
          confirm_id: adr.frontmatter.id,
          approver: "taha",
          decision: "accepted",
        }),
      });
      expect(badNonce.status).toBe(403);

      // Valid nonce + typed confirmation approves the ADR
      const good = await fetch(`${baseUrl}/api/adr/decide`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          id: adr.frontmatter.id,
          nonce,
          confirm_id: adr.frontmatter.id,
          approver: "taha",
          decision: "accepted",
          note: "Approved in test",
        }),
      });
      expect(good.status).toBe(303);
      expect(getAdr(store, adr.frontmatter.id)?.frontmatter.status).toBe("accepted");
    } finally {
      ui.close();
    }
  });

  it("supports proposing ADRs, adding U-xxx manual tasks, auto-filling confirm_id, and rendering folder tree in UI", async () => {
    const root = makeTmp();
    const store = new NodusStore(root);
    store.init();
    store.addTask("claude", { title: "Agent task", priority: "medium" });

    const ui = await startUiServer(store, { port: 0, idleTimeoutMs: 0 });
    try {
      const baseUrl = `http://127.0.0.1:${ui.port}`;
      const pageRes = await fetch(`${baseUrl}/?tab=files`);
      expect(pageRes.status).toBe(200);
      const html = await pageRes.text();

      // Folder tree groups files by directory
      expect(html).toContain('class="folder-group"');
      expect(html).toContain("planning/");
      expect(html).toContain("decisions/");

      // Extract form_nonce values for task/add and adr/propose
      const formNonces = [...html.matchAll(/name="form_nonce" value="([a-f0-9]+)"/g)].map((m) => m[1]);
      expect(formNonces.length).toBe(2);
      const [taskNonce, adrNonce] = formNonces;

      // Add manual task via UI -> U-001 (distinct from T-001)
      const taskRes = await fetch(`${baseUrl}/api/task/add`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          form_nonce: taskNonce,
          title: "Manual UI task",
          priority: "high",
          status: "todo",
          owner: "taha",
          body: "Verify U-001 prefix",
        }),
      });
      expect(taskRes.status).toBe(303);
      const tasks = store.listTasks();
      expect(tasks.some((t) => t.id === "T-001")).toBe(true);
      expect(tasks.some((t) => t.id === "U-001" && t.title === "Manual UI task")).toBe(true);

      // Propose ADR via UI
      const adrRes = await fetch(`${baseUrl}/api/adr/propose`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          form_nonce: adrNonce,
          title: "Use Redis Cache",
          author: "taha",
          context: "Need fast session lookup",
          decision: "Use Redis for caching",
        }),
      });
      expect(adrRes.status).toBe(303);
      const adr = getAdr(store, "ADR-0001");
      expect(adr?.frontmatter.title).toBe("Use Redis Cache");

      // Approve ADR without manually typing confirm_id (auto-filled in hidden field)
      const adrPage = await (await fetch(`${baseUrl}/?tab=adrs`)).text();
      expect(adrPage).toContain('type="hidden" name="confirm_id" value="ADR-0001"');
      const decideNonce = /name="nonce" value="([a-f0-9]+)"/.exec(adrPage)![1];

      const decideRes = await fetch(`${baseUrl}/api/adr/decide`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          id: "ADR-0001",
          nonce: decideNonce,
          approver: "taha",
          decision: "accepted",
        }),
      });
      expect(decideRes.status).toBe(303);
      expect(getAdr(store, "ADR-0001")?.frontmatter.status).toBe("accepted");

      // Sequential ADR numbering continues regardless of accepted/proposed status
      const secondPage = await (await fetch(`${baseUrl}/?tab=adrs`)).text();
      expect(secondPage).toContain("Next: ADR-0002");
      const secondAdrNonce = [...secondPage.matchAll(/name="form_nonce" value="([a-f0-9]+)"/g)][1][1];
      const secondAdrRes = await fetch(`${baseUrl}/api/adr/propose`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          form_nonce: secondAdrNonce,
          title: "Add Rate Limiting",
          context: "Protect public endpoints",
          decision: "Token bucket per IP",
        }),
      });
      expect(secondAdrRes.status).toBe(303);
      expect(getAdr(store, "ADR-0002")?.frontmatter.status).toBe("proposed");
    } finally {
      ui.close();
    }
  });
});
