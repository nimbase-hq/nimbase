import { expect, test } from "vitest";
import { generateKeyPairSync, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { auth, db, person, connector } from "./app.js";
import { createApp } from "../server/app.js";
import {
  githubInstallation,
  blob,
  skillVersionFile,
  skillVersion,
  skill,
  stack,
  stackSkill,
  stackRepo,
} from "../server/db/schema.js";
import { replacePluginFiles } from "../server/plugin-files.js";
import { env } from "../server/env.js";
import type { TreeChange } from "../server/github.js";
import { catalogs } from "../server/marketplace-catalog.js";

test("publishes workspace stacks together and reconciles marketplace edits", async () => {
  const settings = { ...env };
  const owner = await person("Fern Vale", "fern@vale.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Vale Workshop" })
  ).json();
  await db.client.insert(githubInstallation).values({
    id: "91",
    workspaceId: ws.id,
    account: "vale",
    connectedBy: owner.userId,
  });
  const repos = ["vale/library", "vale/archive"].map((full_name, id) => ({
    id: id + 1,
    full_name,
    default_branch: "main",
    private: true,
  }));
  const foreign = { name: "outside", source: "./other" };
  const main: Record<string, string> = {
    [catalogs[0]]: JSON.stringify({ plugins: [foreign] }),
    "other/readme": "keep",
  };
  let proposal = { ...main },
    merged = false,
    updates = 0,
    opened = 0,
    lastBody = "";
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname,
      body = JSON.parse(String(init?.body ?? "{}"));
    if (path.endsWith("access_tokens")) return Response.json({ token: "ok" });
    if (path === "/installation/repositories")
      return Response.json({ repositories: repos, total_count: 2 });
    const route = path.replace(/^\/repos\/vale\/(archive|library)/, "");
    if (!route) return Response.json(repos[0]);
    if (route === "/commits")
      return Response.json([
        {
          sha: "head",
          commit: {
            tree: { sha: "tree" },
            message: "Update",
            author: { name: "Fern" },
          },
        },
      ]);
    if (route === "/git/trees/tree")
      return Response.json({
        sha: "tree",
        truncated: false,
        tree: Object.keys(main).map((path) => ({
          path,
          sha: Buffer.from(path).toString("hex"),
          mode: "100644",
          type: "blob",
        })),
      });
    if (route.startsWith("/git/blobs/"))
      return Response.json({
        encoding: "base64",
        content: Buffer.from(
          main[Buffer.from(route.slice(11), "hex").toString()],
        ).toString("base64"),
      });
    if (route === "/git/trees") {
      proposal = { ...main };
      for (const change of body.tree as TreeChange[]) {
        if ("content" in change) proposal[change.path] = change.content;
        else delete proposal[change.path];
      }
      return Response.json({ sha: "next" });
    }
    if (route === "/git/commits") return Response.json({ sha: "proposal" });
    if (route === "/git/refs") {
      expect(body.ref).toBe("refs/heads/nimbase/marketplace");
      return Response.json({});
    }
    if (route === "/git/refs/heads/nimbase/marketplace")
      return Response.json({});
    if (route === "/pulls") {
      expect(body.base).toBe("main");
      expect(body.head).toBe("nimbase/marketplace");
      merged = false;
      lastBody = body.body;
      return Response.json({
        number: ++opened,
        html_url: "https://example.test/pull/" + opened,
      });
    }
    if (route.startsWith("/pulls/")) {
      if (init?.method === "PATCH") {
        updates++;
        lastBody = body.body;
        return Response.json({});
      }
      return Response.json({
        number: opened,
        html_url: "https://example.test",
        merged,
        state: merged ? "closed" : "open",
      });
    }
    throw Error(route);
  };
  const server = createApp(db, auth, null, fetcher),
    second = createApp(db, auth, null, fetcher);
  const request = async (
    path: string,
    method = "GET",
    body?: unknown,
    instance = server,
  ) => {
    const res = await instance.request("/api/" + path, {
      method,
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const value = await res.text();
    expect(res.ok, value).toBe(true);
    return value ? JSON.parse(value) : null;
  };
  const share = (name: string, on = true) =>
    request("stacks/" + name + "/access", "PUT", {
      grants: on ? [{ kind: "workspace", level: "use" }] : [],
    });
  const merge = () => {
    for (const key of Object.keys(main)) delete main[key];
    Object.assign(main, proposal);
    merged = true;
  };
  try {
    Object.assign(env, {
      GITHUB_APP_ID: "91",
      GITHUB_WEBHOOK_SECRET: "test-hook",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
        modulusLength: 2048,
      })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    });
    for (const name of ["guide", "notes", "loose"])
      await request("skills", "POST", {
        name,
        description: "Notes",
        instructions: "First\nMiddle\nLast",
      });
    for (const [name, skill] of [
      ["kit", "guide"],
      ["imported", "notes"],
      ["private", "loose"],
    ]) {
      await request("stacks", "POST", { name, description: "Tools" });
      await request("stacks/" + name, "PUT", { skills: [skill] });
      if (name !== "private") await share(name);
    }
    const [imported] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.name, "imported"));
    await db.client
      .update(stackSkill)
      .set({ folder: "extras/notes" })
      .where(eq(stackSkill.stackId, imported.id));
    const [version] = await db.client
      .select({ id: skillVersion.id })
      .from(skillVersion)
      .innerJoin(skill, eq(skill.id, skillVersion.skillId))
      .where(eq(skill.name, "notes"));
    const hash = "0".repeat(64);
    await db.client
      .insert(blob)
      .values({ hash, content: "", binary: true, size: 101 * 1024 * 1024 });
    await db.client
      .insert(skillVersionFile)
      .values({ versionId: version.id, path: "oversized.bin", blobHash: hash });
    await replacePluginFiles(db.client, imported.id, [
      { path: "private.pem", bytes: Buffer.from("fixture") },
      {
        path: ".mcp.json",
        bytes: Buffer.from(
          JSON.stringify({
            mcpServers: { example: { headers: { Authorization: "fixture" } } },
          }),
        ),
      },
      {
        path: "plugin.json",
        bytes: Buffer.from('{"name":"imported","version":"1"}'),
      },
    ]);
    const call = await connector(owner.cookie, server);
    const setup = await call("add_stack_to_repos", {
      marketplace: true,
      repos: [repos[0].full_name],
    });
    const state = await request("marketplace");
    expect(state.connections).toHaveLength(6);
    for (const connection of state.connections)
      expect(setup).toContain(connection.instruction);
    expect(lastBody).toContain(
      "File too large: plugins/imported/extras/notes/oversized.bin",
    );
    expect(Object.keys(proposal).join(" ")).not.toMatch(
      /oversized|private\.pem/,
    );
    expect(
      JSON.parse(proposal["plugins/imported/.mcp.json"]).mcpServers.example
        .headers.Authorization,
    ).toBe("");
    expect(state.status).toBe("pull request open");
    expect(opened).toBe(1);
    const path = "plugins/kit/skills/guide/SKILL.md";
    expect(proposal[path]).toContain("First");
    expect(proposal["plugins/imported/extras/notes/SKILL.md"]).toContain(
      "Middle",
    );
    expect(
      JSON.parse(proposal["plugins/imported/plugin.json"]),
    ).not.toHaveProperty("version");
    expect(Object.keys(proposal).join(" ")).not.toContain("loose");
    for (const catalog of catalogs) {
      const parsed = JSON.parse(proposal[catalog]);
      expect(parsed.name).toBe("vale-workshop");
      const entries = parsed.plugins;
      if (catalog === catalogs[0]) expect(entries.shift()).toEqual(foreign);
      expect(entries.map((e: { name: string }) => e.name)).toEqual([
        "imported",
        "kit",
      ]);
      expect(entries[1].source).toEqual(
        catalog === catalogs[1]
          ? { source: "local", path: "./plugins/kit" }
          : "./plugins/kit",
      );
    }
    const saved = await request("skills/guide");
    const save = (text: string, instance = server) =>
      request(
        "skills/guide/files",
        "PUT",
        {
          files: saved.files.map((f: { path: string; content: string }) => ({
            ...f,
            content: f.content.replace("Last", text),
          })),
          message: text,
        },
        instance,
      );
    await save("Fourth");
    expect(updates).toBe(1);
    await Promise.all([save("Fifth"), save("Sixth", second)]);
    expect(updates).toBe(2);
    expect(proposal[path]).toBe(
      (await request("skills/guide")).files[0].content,
    );
    merge();
    main[path] = main[path].replace("First", "Repo edit");
    const payload = JSON.stringify({
      installation: { id: 91 },
      ref: "refs/heads/main",
      repository: repos[0],
    });
    expect(
      (
        await server.request("/api/github/webhook", {
          method: "POST",
          headers: {
            "x-github-event": "push",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", "test-hook").update(payload).digest("hex"),
          },
          body: payload,
        })
      ).status,
    ).toBe(204);
    expect((await request("marketplace")).status).toBe("needs review");
    await save("Seventh");
    expect(proposal[path]).toContain("Repo edit");
    expect(proposal[path]).toContain("Seventh");
    expect((await request("marketplace")).status).toBe("needs review");
    const [target] = await db.client
      .select()
      .from(stackRepo)
      .where(eq(stackRepo.folder, "plugins/kit"));
    await request(
      "stacks/kit/repos/" + target.id + "/skills/guide/promote",
      "POST",
    );
    expect((await request("skills/guide")).files[0].content).toContain(
      "Repo edit",
    );
    merge();
    main[path] = main[path].replace("Repo edit", "Repo overlap");
    await save("Eighth");
    expect(lastBody).toContain("Review: kit/guide");
    expect((await request("marketplace")).reviews).toContainEqual({
      repoId: target.id,
      stack: "kit",
      skill: "guide",
      conflict: true,
    });
    await request(
      "stacks/kit/repos/" + target.id + "/skills/guide/reset",
      "POST",
    );
    expect(proposal[path]).not.toContain("Repo overlap");
    merge();
    await share("kit", false);
    expect(proposal[path]).toBeUndefined();
    expect(
      JSON.parse(proposal[catalogs[0]]).plugins.map(
        (p: { name: string }) => p.name,
      ),
    ).toEqual(["outside", "imported"]);
    await request("stacks/imported", "DELETE");
    expect(
      Object.keys(proposal).some((p) => p.startsWith("plugins/imported/")),
    ).toBe(false);
    expect(main["other/readme"]).toBe("keep");
    await request("marketplace", "PUT", { fullName: repos[1].full_name });
    expect((await request("marketplace")).fullName).toBe(repos[1].full_name);
    await request("marketplace", "PUT", { fullName: null });
    const count = updates + opened;
    await share("kit");
    expect(updates + opened).toBe(count);
    expect((await request("marketplace")).status).toBe("not set up");
  } finally {
    Object.assign(env, settings);
  }
});
