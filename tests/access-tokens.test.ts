import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { app, db, person } from "./app.js";
import { automationToken, membership } from "../server/db/schema.js";
import { operations } from "../server/operations.js";

test("admin tokens retain only a digest and display prefix, throttle use and reject revoked or expired credentials", async () => {
  const owner = await person("Maple", "maple@token.example");
  const member = await person("Linden", "linden@token.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Grove" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
  for (const name of [
    "a\0b",
    "a\nb",
    "\u202eevil",
    "a\u2069",
    "a\u2028",
    "\tname",
  ]) {
    const res = await owner.request("access-tokens", "POST", { name });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      message: "Token names cannot contain control characters or line breaks.",
    });
  }
  for (const body of [
    { name: " " },
    { name: "a".repeat(61) },
    { name: "a", expires: "7" },
    { name: "a", scope: "admin" },
  ])
    expect((await owner.request("access-tokens", "POST", body)).status).toBe(
      400,
    );
  expect(
    (
      await owner.request("access-tokens", "POST", {
        name: "Fixture",
        stack: "missing",
      })
    ).status,
  ).toBe(404);
  for (const [url, method, body] of [
    ["access-tokens", "GET"],
    ["access-tokens", "POST", { name: "Fixture" }],
    ["access-tokens/fake", "DELETE"],
  ] as const)
    expect((await member.request(url, method, body)).status).toBe(403);
  for (const expires of ["30", undefined, "365", "never"]) {
    const start = Date.now();
    const res = await owner.request("access-tokens", "POST", {
      name: "Fixture",
      expires,
    });
    expect(res.status).toBe(201);
    const { value, id } = await res.json();
    expect(value).toMatch(/^nb_live_[A-Za-z0-9_-]{43}$/);
    const stored = async () =>
      (
        await db.client
          .select()
          .from(automationToken)
          .where(eq(automationToken.id, id))
      )[0];
    const row = await stored();
    expect(JSON.stringify(row)).not.toContain(value);
    expect(row.digest).toBe(createHash("sha256").update(value).digest("hex"));
    expect(row.prefix).toBe(value.slice(8, 14));
    if (expires === "never") expect(row.expiresAt).toBeNull();
    else
      expect(
        Math.abs(
          row.expiresAt!.getTime() - start - Number(expires ?? 90) * 86400000,
        ),
      ).toBeLessThan(2000);
    const list = await (await owner.request("access-tokens")).text();
    expect(list).not.toContain(value);
    expect(list).not.toContain(row.digest);
    const read = () =>
      app.request("/api/skills", {
        headers: { authorization: "Bearer " + value },
      });
    expect((await read()).status).toBe(200);
    const first = (await stored()).lastUsedAt;
    expect(first).toBeInstanceOf(Date);
    await read();
    expect((await stored()).lastUsedAt).toEqual(first);
    await db.client
      .update(automationToken)
      .set({ lastUsedAt: new Date(0) })
      .where(eq(automationToken.id, id));
    await read();
    expect((await stored()).lastUsedAt!.getTime()).toBeGreaterThan(0);
    await db.client
      .update(automationToken)
      .set({ expiresAt: new Date(0) })
      .where(eq(automationToken.id, id));
    expect((await read()).status).toBe(401);
    expect((await owner.request("access-tokens/" + id, "DELETE")).status).toBe(
      204,
    );
    expect((await read()).status).toBe(401);
  }
});
test("registered routes deny automation by default, including every connector tool", async () => {
  const owner = await person("Aster", "aster@routes.example");
  await owner.request("workspaces", "POST", { name: "Glade" });
  const { value } = await (
    await owner.request("access-tokens", "POST", { name: "Fixture" })
  ).json();
  const headers = {
    authorization: "Bearer " + value,
    cookie: owner.cookie,
    "content-type": "application/json",
  };
  const allowed = new Set([
    "/api/skills",
    "/api/skills/:name/versions/:number",
    "/api/skills/:name/attachments/:hash",
    "/api/stacks/:name/members",
  ]);
  for (const route of app.routes) {
    const path = route.path
      .replaceAll("*", "fixture")
      .replace(":hash", "0".repeat(64))
      .replace(/:[\w]+/g, "fixture");
    for (const method of route.method === "ALL"
      ? ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]
      : [route.method]) {
      const res = await app.request(path + "?version=1", { method, headers });
      if (method === "GET" && allowed.has(route.path))
        expect([200, 404]).toContain(res.status);
      else expect(res.status, method + " " + path).toBe(403);
    }
  }
  for (const { name } of operations) {
    expect(
      (
        await app.request("/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "tools/call",
            id: 1,
            params: { name, arguments: {} },
          }),
        })
      ).status,
    ).toBe(403);
  }
});
test("token scope follows live grants and stack membership after the creator leaves", async () => {
  const owner = await person("Oak", "oak@scope.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Meadow" })
  ).json();
  const admin = await person("Elm", "elm@scope.example");
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: admin.userId, role: "admin" });
  await owner.request("skills", "POST", {
    name: "leaf",
    description: "Leaf",
    instructions: "Read.",
  });
  await admin.request("stacks", "POST", { name: "kit", description: "Kit" });
  const mint = async (stack: string | null) =>
    (
      await (
        await owner.request("access-tokens", "POST", { name: "Fixture", stack })
      ).json()
    ).value;
  const whole = await mint(null),
    one = await mint("kit");
  const read = async (value: string, path = "skills") =>
    app.request("/api/" + path, {
      headers: { authorization: "Bearer " + value },
    });
  await owner.request("account", "PATCH", { name: "Oak Leaf" });
  expect((await admin.request("people/" + owner.userId, "DELETE")).status).toBe(
    204,
  );
  expect(await (await admin.request("access-tokens")).json()).toMatchObject([
    { creator: "Oak Leaf" },
    { creator: "Oak Leaf" },
  ]);
  for (const value of [whole, one])
    expect((await read(value, "skills/leaf/versions/1")).status).toBe(404);
  await admin.request("skills/leaf/access", "PUT", {
    grants: [{ kind: "workspace", level: "use" }],
  });
  await admin.request("stacks/kit", "PUT", { skills: ["leaf"] });
  for (const value of [whole, one])
    expect((await read(value, "skills/leaf/versions/1")).status).toBe(200);
  await admin.request("skills/leaf/access", "PUT", { grants: [] });
  expect(await (await read(whole)).json()).toEqual([]);
  await admin.request("stacks/kit", "PUT", { skills: [] });
  expect(await (await read(one)).json()).toEqual([]);
  await admin.request("stacks/kit", "DELETE");
  await admin.request("stacks", "POST", { name: "kit", description: "Kit" });
  expect((await read(one, "stacks/kit/members")).status).toBe(404);
  await admin.request("skills/leaf/access", "PUT", {
    grants: [{ kind: "workspace", level: "use" }],
  });
  expect(await (await read(one)).json()).toEqual([]);
});

test("withdrawing the stack creator's edit grant removes all token reads of that member", async () => {
  const dee = await person("Dee", "dee@kit.example");
  const bo = await person("Bo", "bo@kit.example");
  const { id } = await (
    await dee.request("workspaces", "POST", { name: "Field" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: id, userId: bo.userId, role: "member" });
  const bytes = new Uint8Array([0, 4]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  await dee.request("blobs/prepare", "POST", [{ hash, size: bytes.length }]);
  await app.request("/api/blobs/" + hash, {
    method: "PUT",
    body: bytes,
    headers: { cookie: dee.cookie },
  });
  await dee.request("skills/dsk/files", "PUT", {
    files: [
      {
        path: "SKILL.md",
        content: "---\nname: dsk\ndescription: Guide\n---\nRead.",
      },
    ],
    attachments: [{ hash, size: bytes.length, path: "icon.bin" }],
    message: "Add guide",
  });
  const grants = (grants: unknown[]) =>
    dee.request("skills/dsk/access", "PUT", { grants });
  await grants([{ kind: "user", id: bo.userId, level: "edit" }]);
  await bo.request("stacks", "POST", { name: "bk", description: "Kit" });
  await bo.request("stacks/bk", "PUT", { skills: ["dsk"] });
  const { value } = await (
    await dee.request("access-tokens", "POST", { name: "Fixture", stack: "bk" })
  ).json();
  const read = (path: string) =>
    app.request("/api/" + path, {
      headers: { authorization: "Bearer " + value },
    });
  const paths = [
    "skills/dsk/versions/1",
    "skills/dsk/attachments/" + hash + "?version=1",
  ];
  expect(await (await read("skills")).json()).toMatchObject([{ name: "dsk" }]);
  expect(await (await read("stacks/bk/members")).json()).toEqual({
    names: ["dsk"],
    archived: [],
    skipped: 0,
  });
  for (const path of paths) expect((await read(path)).status).toBe(200);
  await grants([]);
  expect(await (await read("skills")).json()).toEqual([]);
  expect(await (await read("stacks/bk/members")).json()).toEqual({
    names: [],
    archived: [],
    skipped: 1,
  });
  for (const path of paths) expect((await read(path)).status).toBe(404);
});

test("workspace token counts private and team-only stack members without naming them", async () => {
  const owner = await person("Reed", "reed@field.example");
  await owner.request("workspaces", "POST", { name: "Field" });
  const { id } = await (
    await owner.request("teams", "POST", { name: "Grove" })
  ).json();
  const skills = ["shared", "private", "group"];
  for (const name of skills)
    await owner.request("skills", "POST", {
      name,
      description: "Guide",
      instructions: "Read.",
    });
  const workspace = { grants: [{ kind: "workspace", level: "use" }] };
  await owner.request("skills/shared/access", "PUT", workspace);
  expect(
    (
      await owner.request("skills/group/access", "PUT", {
        grants: [{ kind: "team", id, level: "use" }],
      })
    ).status,
  ).toBe(200);
  await owner.request("stacks", "POST", { name: "kit", description: "Kit" });
  await owner.request("stacks/kit", "PUT", { skills });
  await owner.request("stacks/kit/access", "PUT", workspace);
  const { value } = await (
    await owner.request("access-tokens", "POST", { name: "Fixture" })
  ).json();
  const res = await app.request("/api/stacks/kit/members", {
    headers: { authorization: "Bearer " + value },
  });
  expect(await res.json()).toEqual({
    names: ["shared"],
    archived: [],
    skipped: 2,
  });
});
