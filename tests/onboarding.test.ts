import { expect, test } from "vitest";
import { onboardingStatus } from "../shared/skills.js";
import { app, person, connector, connection } from "./app.js";

test("serves public setup instructions without requiring an account", async () => {
  const response = await app.request("/setup.md");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/markdown");
  const text = await response.text();
  expect(text).toContain("http://localhost:5173/mcp");
  expect(text).toContain("login --url http://localhost:5173");
  expect(text).toContain("wait for them to approve sign-in");
  expect(text).toContain("topic onboarding");
  expect(text).toContain("example-pr-description");
  expect(text).toContain("Do not silently rewrite project instructions");
});

test("onboarding reports only the signed-in person's connections", async () => {
  expect((await app.request("/api/onboarding")).status).toBe(401);
  const first = await person("Lena", "lena@spruce.example");
  const second = await person("Oren", "oren@spruce.example");
  expect(await (await first.request("onboarding")).json()).toEqual({
    connected: false,
    import: null,
    agents: [],
  });
  await first.request("workspaces", "POST", { name: "Spruce" });
  await second.request("workspaces", "POST", { name: "Cedar" });
  const call = await connector(first.cookie);
  await call("get_guide", { topic: "onboarding" });
  const response = await first.request("onboarding");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(onboardingStatus.parse(await response.json())).toEqual({
    connected: true,
    import: null,
    agents: ["Claude Code"],
  });
  expect(await (await second.request("onboarding")).json()).toEqual({
    connected: false,
    import: null,
    agents: [],
  });
});

test("replaces import progress in the current workspace for cookie and bearer callers", async () => {
  const owner = await person("Vale", "vale@leaf.example");
  const input = {
    found: 2,
    total: 1,
    imported: 1,
    skipped: 1,
    folders: ["~/.cursor/skills"],
    done: true,
  };
  expect((await owner.request("import", "PUT", input)).status).toBe(409);
  await owner.request("workspaces", "POST", { name: "Leaf" });
  const { token } = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    owner.cookie,
  );
  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
  };
  expect(
    (
      await app.request("/api/import", {
        method: "PUT",
        headers,
        body: JSON.stringify(input),
      })
    ).status,
  ).toBe(204);
  expect((await app.request("/api/onboarding", { headers })).status).toBe(401);
  const progress = async () =>
    onboardingStatus.parse(await (await owner.request("onboarding")).json())
      .import;
  expect(await progress()).toEqual({
    ...input,
    current: null,
    updatedAt: expect.any(String),
  });
  for (const invalid of [
    { found: -1 },
    { folders: ["/private/skills"] },
    { done: "true" },
  ])
    expect(
      (await owner.request("import", "PUT", { ...input, ...invalid })).status,
    ).toBe(400);
  const next = {
    found: 1,
    total: 1,
    imported: 0,
    skipped: 0,
    current: "guide",
    folders: ["~/.agents/skills"],
    done: false,
  };
  expect((await owner.request("import", "PUT", next)).status).toBe(204);
  expect(await progress()).toEqual({ ...next, updatedAt: expect.any(String) });
});
