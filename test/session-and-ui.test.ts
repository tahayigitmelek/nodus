import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getAdr, proposeAdr } from "../src/adr.js";
import { buildBrief } from "../src/brief.js";
import { endSession, startSession } from "../src/sessions.js";
import { NodusStore } from "../src/store.js";
import { startUiServer } from "../src/ui.js";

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

  it("serves local UI, requires token, and enforces nonce + typed confirmation for ADR approval", async () => {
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

      // Unauthorized without token
      const unauth = await fetch(baseUrl);
      expect(unauth.status).toBe(401);

      // Authorized GET returns HTML with nonce
      const pageRes = await fetch(ui.url);
      expect(pageRes.status).toBe(200);
      const html = await pageRes.text();
      expect(html).toContain("ADR-0001");
      const nonceMatch = /name="nonce" value="([a-f0-9]+)"/.exec(html);
      expect(nonceMatch).toBeTruthy();
      const nonce = nonceMatch![1];

      // Missing/bad nonce is rejected with 403
      const badNonce = await fetch(`${baseUrl}/api/adr/decide?token=${ui.token}`, {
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
      const good = await fetch(`${baseUrl}/api/adr/decide?token=${ui.token}`, {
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
});
