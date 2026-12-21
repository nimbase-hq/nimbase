import { createSign, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "./env.js";
import { z } from "zod";
import type { Access } from "./skills.js";

export function matches(value: string, expected: string) {
  const supplied = Buffer.from(value),
    wanted = Buffer.from(expected);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}
function stateSignature(payload: string) {
  return createHmac("sha256", env.GITHUB_APP_CLIENT_SECRET!)
    .update("github-install:" + payload)
    .digest("base64url");
}
export function installState(access: Access) {
  const payload = Buffer.from(
    JSON.stringify({
      userId: access.userId,
      workspaceId: access.workspaceId,
      expires: Date.now() + 600000,
    }),
  ).toString("base64url");
  return payload + "." + stateSignature(payload);
}
export function validState(state: string, access: Access) {
  const parts = state.split(".");
  if (parts.length !== 2 || !matches(parts[1], stateSignature(parts[0])))
    return false;
  const data = JSON.parse(Buffer.from(parts[0], "base64url").toString());
  return (
    data.expires > Date.now() &&
    data.userId === access.userId &&
    data.workspaceId === access.workspaceId
  );
}
const repo = z.object({
  id: z.number(),
  node_id: z.string().optional(),
  full_name: z.string(),
  default_branch: z.string(),
  private: z.boolean(),
});
const installation = z.object({
  id: z.number(),
  account: z.object({ login: z.string() }),
});
export type TreeChange = { path: string; mode: string; type: "blob" } & (
  { content: string } | { sha: string | null }
);
const sha = z.object({ sha: z.string() });
const pull = z.object({
  number: z.number(),
  html_url: z.string(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
});
export function github(fetcher: typeof fetch) {
  async function api<T>(
    path: string,
    token: string,
    schema: z.ZodType<T>,
    method = "GET",
    body?: unknown,
  ) {
    const response = await fetcher("https://api.github.com" + path, {
      method,
      body: JSON.stringify(body),
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
      },
    });
    if (!response.ok)
      throw new Error("GitHub request failed (" + response.status + ").");
    return schema.parse(
      response.status === 204 ? undefined : await response.json(),
    );
  }
  return {
    async authorized(code: string, id: string) {
      const response = await fetcher(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: { Accept: "application/json" },
          body: new URLSearchParams({
            client_id: env.GITHUB_APP_CLIENT_ID!,
            client_secret: env.GITHUB_APP_CLIENT_SECRET!,
            code,
          }),
        },
      );
      if (!response.ok) return;
      const { access_token } = z
        .object({ access_token: z.string() })
        .parse(await response.json());
      for (let page = 1; ; page++) {
        const { installations, total_count } = await api(
          "/user/installations?per_page=100&page=" + page,
          access_token,
          z.object({
            installations: z.array(installation),
            total_count: z.number(),
          }),
        );
        const found = installations.find((i) => String(i.id) === id);
        if (found) return found.account.login;
        if (!installations.length || page * 100 >= total_count) return;
      }
    },
    async token(id: string) {
      const now = Math.floor(Date.now() / 1000);
      const encode = (v: unknown) =>
        Buffer.from(JSON.stringify(v)).toString("base64url");
      const payload =
        encode({ alg: "RS256", typ: "JWT" }) +
        "." +
        encode({ iss: env.GITHUB_APP_ID, iat: now - 60, exp: now + 540 });
      const jwt =
        payload +
        "." +
        createSign("RSA-SHA256")
          .update(payload)
          .sign(
            env.GITHUB_APP_PRIVATE_KEY!.replaceAll("\\n", "\n"),
            "base64url",
          );
      return (
        await api(
          "/app/installations/" + encodeURIComponent(id) + "/access_tokens",
          jwt,
          z.object({ token: z.string() }),
          "POST",
        )
      ).token;
    },
    async repos(token: string) {
      const result: z.infer<typeof repo>[] = [];
      for (let page = 1; ; page++) {
        const { repositories, total_count } = await api(
          "/installation/repositories?per_page=100&page=" + page,
          token,
          z.object({ repositories: z.array(repo), total_count: z.number() }),
        );
        result.push(...repositories);
        if (!repositories.length || result.length >= total_count) break;
      }
      return result;
    },
    repo: (full: string, token: string) =>
      api(
        "/repos/" + full,
        token,
        repo.pick({ default_branch: true, node_id: true }),
      ),
    tree: (full: string, branch: string, token: string) =>
      api(
        "/repos/" +
          full +
          "/git/trees/" +
          encodeURIComponent(branch) +
          "?recursive=1",
        token,
        z.object({
          sha: z.string(),
          truncated: z.boolean(),
          tree: z.array(
            z.object({
              path: z.string(),
              type: z.string(),
              sha: z.string(),
              mode: z.string().optional(),
              size: z.number().optional(),
            }),
          ),
        }),
      ),
    createTree: (
      full: string,
      token: string,
      base_tree: string,
      tree: TreeChange[],
    ) =>
      api("/repos/" + full + "/git/trees", token, sha, "POST", {
        base_tree,
        tree,
      }),
    createCommit: (
      full: string,
      token: string,
      message: string,
      tree: string,
      parent: string,
    ) =>
      api("/repos/" + full + "/git/commits", token, sha, "POST", {
        message,
        tree,
        parents: [parent],
      }),
    async pointBranch(
      full: string,
      token: string,
      branch: string,
      head: string,
      open: boolean,
    ) {
      const path = "/repos/" + full + "/git/refs";
      if (!open)
        try {
          await api(path, token, z.unknown(), "POST", {
            ref: "refs/heads/" + branch,
            sha: head,
          });
          return;
        } catch (error) {
          if (!(
            error instanceof Error &&
            error.message === "GitHub request failed (422)."
          ))
            throw error;
        }
      await api(path + "/heads/" + branch, token, z.unknown(), "PATCH", {
        sha: head,
        force: true,
      });
    },
    pull: (full: string, token: string, number: number) =>
      api("/repos/" + full + "/pulls/" + number, token, pull),
    closePull: (full: string, token: string, number: number) =>
      api("/repos/" + full + "/pulls/" + number, token, z.unknown(), "PATCH", {
        state: "closed",
      }),
    async mergedBranch(full: string, token: string, branch: string) {
      const base = "/repos/" + full;
      const pulls = await api(
        base +
          "/pulls?" +
          new URLSearchParams({
            state: "open",
            head: full.split("/")[0] + ":" + branch,
          }),
        token,
        z.array(z.object({ number: z.number() })),
      );
      if (pulls.length) return null;
      const info = await api(base, token, repo.pick({ default_branch: true }));
      if (info.default_branch === branch) return null;
      try {
        const comparison = await api(
          base + "/compare/" + branch + "..." + info.default_branch,
          token,
          z.object({ behind_by: z.number(), base_commit: sha }),
        );
        return comparison.behind_by === 0 ? comparison.base_commit.sha : null;
      } catch (e) {
        if (e instanceof Error && e.message === "GitHub request failed (404).")
          return null;
        throw e;
      }
    },
    async deleteBranchAt(
      full: string,
      token: string,
      branch: string,
      head: string | null,
    ) {
      if (!head) return;
      const info = await api(
        "/repos/" + full,
        token,
        repo.pick({ default_branch: true, node_id: true }),
      );
      if (info.default_branch === branch || !info.node_id) return;
      await api(
        "/graphql",
        token,
        z.object({
          data: z
            .object({
              updateRefs: z
                .object({ clientMutationId: z.string().nullable() })
                .nullable(),
            })
            .nullable()
            .optional(),
          errors: z.array(z.unknown()).optional(),
        }),
        "POST",
        {
          query:
            "mutation DeleteBranch($input: UpdateRefsInput!) { updateRefs(input: $input) { clientMutationId } }",
          variables: {
            input: {
              repositoryId: info.node_id,
              refUpdates: [
                {
                  name: "refs/heads/" + branch,
                  beforeOid: head,
                  afterOid: "0".repeat(40),
                },
              ],
            },
          },
        },
      );
    },
    async deleteBranch(full: string, token: string, branch: string) {
      try {
        await api(
          "/repos/" + full + "/git/refs/heads/" + branch,
          token,
          z.unknown(),
          "DELETE",
        );
      } catch (error) {
        if (!(
          error instanceof Error &&
          [
            "GitHub request failed (404).",
            "GitHub request failed (422).",
          ].includes(error.message)
        ))
          throw error;
      }
    },
    updatePull: (
      full: string,
      token: string,
      number: number,
      title: string,
      body: string,
    ) =>
      api("/repos/" + full + "/pulls/" + number, token, z.unknown(), "PATCH", {
        title,
        body,
      }),
    async openPull(
      full: string,
      token: string,
      head: string,
      base: string,
      title: string,
      body: string,
    ) {
      const path = "/repos/" + full + "/pulls",
        schema = pull.pick({ number: true, html_url: true });
      try {
        return await api(path, token, schema, "POST", {
          head,
          base,
          title,
          body,
        });
      } catch (error) {
        if (!(
          error instanceof Error &&
          error.message === "GitHub request failed (422)."
        ))
          throw error;
        const query = new URLSearchParams({
          state: "open",
          head: full.split("/")[0] + ":" + head,
          base,
        });
        const [existing] = await api(
          path + "?" + query,
          token,
          z.array(schema),
        );
        if (!existing) throw error;
        await api(path + "/" + existing.number, token, z.unknown(), "PATCH", {
          title,
          body,
        });
        return existing;
      }
    },
    async createBlob(full: string, bytes: Buffer, token: string) {
      return (
        await api("/repos/" + full + "/git/blobs", token, sha, "POST", {
          content: bytes.toString("base64"),
          encoding: "base64",
        })
      ).sha;
    },
    async blob(full: string, sha: string, token: string) {
      const data = await api(
        "/repos/" + full + "/git/blobs/" + sha,
        token,
        z.object({ content: z.string(), encoding: z.literal("base64") }),
      );
      return Buffer.from(data.content, "base64");
    },
    async commit(full: string, branch: string, path: string, token: string) {
      const data = await api(
        "/repos/" +
          full +
          "/commits?" +
          new URLSearchParams({
            sha: branch,
            ...(path ? { path } : {}),
            per_page: "1",
          }),
        token,
        z
          .array(
            z.object({
              sha: z.string(),
              parents: z.array(z.object({ sha: z.string() })).optional(),
              commit: z.object({
                tree: z.object({ sha: z.string() }),
                message: z.string(),
                author: z.object({ name: z.string() }),
              }),
            }),
          )
          .nonempty(),
      );
      return data[0];
    },
  };
}
