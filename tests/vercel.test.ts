import { expect, it, vi } from "vitest";
import { connect } from "../server/db/client.js";
import { migrationTarget } from "../server/db/migration-target.js";
import { readFileSync } from "node:fs";

it("routes the agent setup guide to the function before the app fallback", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  const rewrites = config.rewrites as { source: string; destination: string }[];
  const guide = rewrites.findIndex((route) => route.source === "/setup.md");
  expect(guide).toBeGreaterThanOrEqual(0);
  expect(guide).toBeLessThan(
    rewrites.findIndex((route) => route.source === "/(.*)"),
  );
  expect(rewrites[guide].destination).toBe("/api/index");
});

it("serves health through the function app", async () => {
  const db = connect("", "memory://");
  vi.doMock("../server/db/client.js", () => ({ connect: () => db }));
  try {
    const { app } = await import("../server/vercel.js");
    const response = await app.fetch(
      new Request("http://localhost/api/health"),
    );
    expect(await response.json()).toEqual({ ok: true, database: "pglite" });
    const guide = await app.fetch(new Request("http://localhost/setup.md"));
    expect(guide.headers.get("content-type")).toContain("text/markdown");
    expect(await guide.text()).toContain("Connect Nimbase");
  } finally {
    vi.doUnmock("../server/db/client.js");
    if (db.kind === "pglite") await db.client.$client.close();
  }
}, 20000);

it("selects the migration database and skips preview builds", () => {
  const urls = { DATABASE_URL_UNPOOLED: "direct", DATABASE_URL: "pooled" };
  expect(migrationTarget({ ...urls, VERCEL_ENV: "preview" })).toBeNull();
  expect(migrationTarget({ ...urls, VERCEL_ENV: "production" })).toBe("direct");
  expect(migrationTarget({ DATABASE_URL: "pooled" })).toBe("pooled");
  expect(migrationTarget({})).toBe("");
});
