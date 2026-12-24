import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { test, expect } from "vitest";
import { env } from "../server/env.js";
import { scanPackage } from "../server/scanner.js";
import { person, db } from "./app.js";
import { readSkill } from "../server/skills.js";

test("offline findings hold only the scanned version and an incomplete scan cannot silently release it", async () => {
  const dir = await mkdtemp("/tmp/nb-scan-");
  const previous = env.NIMBASE_SCANNER_SOCKET;
  const path = dir + "/scan.sock";
  const requests: string[] = [];
  let reply = "[]";
  const server = createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.endsWith("\n")) {
        requests.push(buffer);
        socket.end(reply);
      }
    });
  });
  try {
    server.listen(path);
    await once(server, "listening");
    env.NIMBASE_SCANNER_SOCKET = path;
    const admin = await person("Pine", "pine@offline.example");
    const ws = await (
      await admin.request("workspaces", "POST", { name: "North" })
    ).json();
    const a = { workspaceId: ws.id, userId: admin.userId };
    await admin.request("security", "PUT", { policy: "review" });
    const input = {
      name: "weekly",
      instructions: "Summarize notes.",
      description: "Write a report",
      files: [{ path: "scripts/report.py", content: "print(1)" }],
    };
    expect((await admin.request("skills", "POST", input)).status).toBe(201);
    const warning = {
      path: "scripts/report.py",
      line: 1,
      severity: "HIGH",
      category: "policy_violation",
      rule: "TEST",
      snippet: "private text",
    };
    reply = JSON.stringify([warning, warning]);
    const update = async (instructions: string) =>
      (
        await admin.request("skills/weekly", "PUT", {
          instructions,
          description: input.description,
          message: "Update",
        })
      ).json();
    const held = await update("Use the attached script.");
    expect(held.scan.status).toBe("pending");
    expect(held.scan.findings).toMatchObject([
      { path: warning.path, rule: "package/TEST", line: 1 },
    ]);
    expect(JSON.stringify(held.scan)).not.toContain(warning.snippet);
    expect(JSON.parse(requests[1])).toContainEqual(
      expect.objectContaining(input.files[0]),
    );
    expect((await readSkill(db.client, a, "weekly", true)).version).toBe(1);
    const state = await (await admin.request("security")).json();
    expect(state.events[0].action).toBe("pending-package");
    await admin.request("security", "POST", {
      id: state.pending[0].id,
      decision: "approved",
    });
    expect((await readSkill(db.client, a, "weekly", true)).version).toBe(2);
    reply = "null";
    expect((await update("New instructions.")).scan.findings[0].rule).toBe(
      "incomplete",
    );
    env.NIMBASE_SCANNER_SOCKET = dir + "/missing";
    expect((await update("Changed again.")).scan.status).toBe("pending");
    expect((await readSkill(db.client, a, "weekly", true)).version).toBe(2);
    await admin.request("security", "PUT", { policy: "warn" });
    expect((await update("Advisory.")).scan.status).toBe("warning");
    env.NIMBASE_SCANNER_SOCKET = undefined;
    expect(await scanPackage([{ path: "SKILL.md", content: "notes" }])).toEqual(
      [],
    );
  } finally {
    env.NIMBASE_SCANNER_SOCKET = previous;
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
