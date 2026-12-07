import { createHash, randomBytes } from "node:crypto";
export async function cliAuth(
  send: (request: Request) => Promise<Response> | Response,
  cookie: string,
  clientName: string,
  origin = process.env.APP_URL ?? "http://localhost:5173",
) {
  const resource = origin + "/mcp";
  const get = async (path: string, init?: RequestInit) =>
    send(new Request(new URL(path, origin), { redirect: "manual", ...init }));
  const json = async (response: Response) => {
    const value = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(value));
    return value;
  };
  const metadata = await json(
    await get("/.well-known/oauth-protected-resource/mcp"),
  );
  if (metadata.resource !== resource) throw new Error("Unexpected resource");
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
  if (consent.pathname !== "/consent") throw new Error("Expected consent");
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
  return {
    address: origin,
    clientId: String(client.client_id),
    tokenEndpoint: String(discovery.token_endpoint),
    accessToken: String(tokens.access_token),
    expiry: Date.UTC(2100, 0, 1),
    refreshToken: "unused",
  };
}
export async function connection(...args: Parameters<typeof cliAuth>) {
  return (await cliAuth(...args)).accessToken;
}
export async function rpc(
  send: (request: Request) => Response | Promise<Response>,
  url: string,
  token: string,
  method: string,
  params = {},
) {
  const response = await send(
    new Request(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  if (!response.ok) throw new Error("MCP HTTP " + response.status);
  const value = await response.json();
  if (value.error) throw new Error(value.error.message);
  return value.result;
}
