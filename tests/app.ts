import { randomBytes, createHash } from "node:crypto";
import { oauthAccessToken, oauthRefreshToken } from "../server/db/schema.js";
import { makeSignature } from "better-auth/crypto";
import { createApp } from "../server/app.js";
import { createAuth } from "../server/auth.js";
import { connect, migrate } from "../server/db/client.js";
import { expect, beforeAll, afterAll } from "vitest";
const db = connect("", "memory://");
const auth = createAuth(db);
const app = createApp(db, auth, null);
async function person(name: string, email: string, server = app) {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser(
    {
      name,
      email,
      emailVerified: true,
    },
    { method: "test" },
  );
  const session = await ctx.internalAdapter.createSession(user.id);
  const cookie =
    ctx.authCookies.sessionToken.name +
    "=" +
    session.token +
    "." +
    (await makeSignature(session.token, ctx.secret));
  return {
    cookie,
    userId: user.id,
    request: (path: string, method = "GET", body?: unknown) =>
      server.request("/api/" + path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
  };
}
beforeAll(() => migrate(db), 30000);
afterAll(async () => {
  if (db.kind === "pglite") await db.client.$client.close();
});
export { app, auth, db, person };

export async function connection(
  send: typeof fetch,
  cookie: string,
  clientName = "Claude Code (nimbase)",
) {
  const origin = "http://localhost:5173";
  const resource = origin + "/mcp";
  const get = async (path: string, init?: RequestInit) =>
    send(new URL(path, origin), { redirect: "manual", ...init });
  const json = async (response: Response) => {
    const value = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(value));
    return value;
  };
  const metadata = await json(
    await get("/.well-known/oauth-protected-resource/mcp"),
  );
  expect(metadata.resource).toBe(resource);
  const discovery = await json(
    await get("/.well-known/oauth-authorization-server/api/auth"),
  );
  const callback = "http://127.0.0.1:9843/callback";
  const client = await json(
    await get(discovery.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [callback],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: discovery.scopes_supported.join(" "),
      }),
    }),
  );
  const verifier = randomBytes(48).toString("base64url");
  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: callback,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: discovery.scopes_supported.join(" "),
    resource,
    state: "test",
  }).toString();
  const start = await get(authUrl.href, {
    headers: { cookie, accept: "text/html" },
  });
  const consent = new URL(start.headers.get("location") ?? "", origin);
  expect(consent.pathname).toBe("/consent");
  const decision = await json(
    await get("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({
        oauth_query: consent.search.slice(1),
        accept: true,
      }),
    }),
  );
  const code = new URL(decision.url).searchParams.get("code");
  if (!code) throw new Error("Missing authorization code");
  const exchange = async (params: Record<string, string>) =>
    json(
      await get(discovery.token_endpoint, {
        method: "POST",
        body: new URLSearchParams({
          client_id: client.client_id,
          resource,
          ...params,
        }),
      }),
    );
  const tokens = await exchange({
    grant_type: "authorization_code",
    redirect_uri: callback,
    code,
    code_verifier: verifier,
  });
  const renewed = await exchange({
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
  });
  expect(
    new URL(
      (
        await get(authUrl.href, { headers: { cookie, accept: "text/html" } })
      ).headers.get("location") ?? "",
      origin,
    ).pathname,
  ).toBe("/consent");
  for (const [table, raw] of [
    [oauthAccessToken, renewed.access_token],
    [oauthRefreshToken, renewed.refresh_token],
  ] as const) {
    const stored = await db.client.select({ token: table.token }).from(table);
    expect(stored.map((row) => row.token)).toContain(
      createHash("sha256").update(raw).digest("hex"),
    );
    expect(stored.map((row) => row.token)).not.toContain(raw);
  }
  return {
    token: String(renewed.access_token),
    revoke: () =>
      get(discovery.revocation_endpoint, {
        method: "POST",
        body: new URLSearchParams({
          client_id: client.client_id,
          token: renewed.access_token,
          token_type_hint: "access_token",
        }),
      }),
  };
}

export async function connector(cookie: string, server = app) {
  const { token } = await connection(
    async (input, init) => server.fetch(new Request(input, init)),
    cookie,
  );
  return async (name: string, args = {}) => {
    const response = await server.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    expect(response.status).toBe(200);
    return String((await response.json()).result.content[0].text);
  };
}
