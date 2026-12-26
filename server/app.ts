import { hostPath } from "../shared/repo-shape.js";
import { itemInput, serverDocument } from "../shared/item-document.js";
import {
  automationReads,
  listTokens,
  createToken,
  revokeToken,
  tokenInput,
} from "./access-tokens.js";
import { refreshRepoEdits } from "./repo-edits.js";
import {
  marketplaceState,
  chooseMarketplace,
  refreshMarketplace,
} from "./marketplace.js";
import { zipArchive } from "./public-import.js";
import {
  carriedMcpConfig,
  pluginBundle,
  storedPluginFiles,
  publicPluginFiles,
  storedMemberFiles,
  runningCode,
  pluginSummary,
} from "./plugin-files.js";
import { available } from "./release.js";
import { decide, securityOverview, setPolicy } from "./security.js";
import { securityDecision, securityPolicy } from "../shared/security.js";
import { stackMembers } from "./stacks.js";
import { stackPluginFile } from "./db/schema.js";
import { downloadCredential } from "./uploads.js";
import {
  blobStore,
  digest,
  resolveText,
  prepareUploads,
  sweepUploads,
  verifyUploads,
  consumeUploads,
  receiveUpload,
} from "./blob-store.js";
import { limitMessage, fileLimits } from "../shared/file-limits.js";
import {
  billingEnabled,
  manualOrganization,
  billingRecord,
  memberCount,
  startBilling,
  subscriptionDetails,
  confirmSetup,
  billingWebhook,
  syncSeats,
  cancelWorkspaceBilling,
} from "./billing.js";
import {
  agents,
  disconnect,
  memberContext,
  checkWorkspaceCapacity,
  directory,
  inviteList,
  inviteInput,
  email,
  deliver,
  changeMember,
  cancelInvite,
  createTeam,
  changeTeam,
  changeWorkspace,
} from "./people.js";
import {
  replaceStack,
  deleteResource,
  localStack,
  listStacks,
  stackDetail,
  setStackOn,
  createStack,
  stackInput,
  readSyncReport,
} from "./stacks.js";
import { deleteAccount, workspaceFiles, discardUnused } from "./settings.js";
import {
  importFromGithub,
  importArchive,
  updateSkillFromSource,
  updateStackFromSource,
} from "./imports.js";
import { recordFeedback, feedbackMessage } from "./feedback.js";
import { rateLimit } from "./db/schema.js";
import { github, installState, validState, matches } from "./github.js";
import {
  closeRepoEdits,
  previewRepo,
  syncRepo,
  disconnectRepo,
} from "./github-sync.js";
import * as deliveries from "./stack-repos.js";
import {
  marketplace,
  stackRepo,
  githubRepo,
  githubInstallation,
} from "./db/schema.js";
import { upload } from "./uploads.js";
import { env } from "./env.js";
import { sendEmail, type Sender } from "./email.js";
import { createHmac } from "node:crypto";
import { Zip, ZipPassThrough, strToU8 } from "fflate";
import { bodyLimit } from "hono/body-limit";
import { Hono, type Context } from "hono";
import { connector, connectorRoutes } from "./mcp/routes.js";
import {
  user,
  team,
  stack,
  stackSkill,
  stackGrant,
  pendingShare,
  stackState,
  importRun,
  skillVersion,
  skillGrant,
  skill,
} from "./db/schema.js";
import { gt, and, inArray, eq, count, sql } from "drizzle-orm";
import { setupGuide } from "./setup-guide.js";
import { z } from "zod";
import type { Health } from "../shared/health.js";
import * as api from "../shared/skills.js";
import type { Database } from "./db/client.js";
import { workspace, membership, invite } from "./db/schema.js";
import { configuredProviders, createAuth } from "./auth.js";
import {
  access,
  history,
  historyVersion,
  publicSkill,
  linkedFiles,
  versionFiles,
  versionAttachments,
  linkedStack,
  setPublicLink,
  checkGrantLevels,
  skillPermission,
  requireEdit,
  requireWritable,
  requireLocal,
  lockWorkspace,
  type Db,
  listSkills,
  skillSummaries,
  usageReport,
  readSkill,
  detail as skillDetail,
  saveSkill,
  importedMetadata,
  SkillError,
  type Access,
} from "./skills.js";
async function body<T>(c: Context, schema: z.ZodType<T>) {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new SkillError(400, "Send a valid JSON body.");
  }
  return schema.parse(value);
}
function peopleCount(count: number) {
  return count + (count === 1 ? " person" : " people");
}
export function createApp(
  database: Database,
  authentication?: ReturnType<typeof createAuth>,
  sender: Sender | null = sendEmail,
  fetcher: typeof fetch = fetch,
  waitUntil: (task: Promise<void>) => void = (task) => {
    void task.catch(console.error);
  },
) {
  const auth = authentication ?? createAuth(database, undefined, sender);
  const db: Db = database.client;
  const app = new Hono<{
    Variables: {
      userId: string;
      webhookWorkspace: string;
      access: Access;
      connector: Awaited<ReturnType<typeof connector>>;
    };
  }>();
  async function domainOffer(tx: Db, uid: string) {
    const [offer] = await tx
      .select({
        id: workspace.id,
        name: workspace.name,
        publicLinks: workspace.publicLinks,
      })
      .from(user)
      .innerJoin(
        workspace,
        sql`${workspace.joinDomain}=lower(split_part(${user.email},'@',2))`,
      )
      .where(and(eq(user.id, uid), eq(user.emailVerified, true)));
    return offer ?? null;
  }
  async function currentWorkspace(userId: string) {
    const [row] = await db
      .select({
        id: workspace.id,
        name: workspace.name,
        joinDomain: workspace.joinDomain,
        publicLinks: workspace.publicLinks,
        role: membership.role,
      })
      .from(workspace)
      .innerJoin(membership, eq(workspace.id, membership.workspaceId))
      .where(eq(membership.userId, userId));
    return row ?? null;
  }
  app.onError((error, c) => {
    if (error instanceof SkillError)
      return c.json({ message: error.message }, error.status);
    if (error instanceof z.ZodError)
      return c.json({ message: error.issues[0].message }, 400);
    console.error(error);
    return c.json({ message: "Server error." }, 500);
  });
  const limitBody = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => c.json({ message: "Request body too large." }, 413),
    });
  const smallBody = limitBody(64 * 1024);
  const largeBody = limitBody(4 * 1024 * 1024);
  app.use("*", automationReads(db));
  app.post("/api/stripe/webhook", smallBody, async (c) => {
    await billingWebhook(
      db,
      await c.req.text(),
      c.req.header("stripe-signature") ?? "",
    );
    return c.body(null, 204);
  });
  app.use("/api/stacks/:name/repos", async (c, next) =>
    env.GITHUB_APP_ID ? next() : c.notFound(),
  );
  app.use("/api/stacks/:name/repos/*", async (c, next) =>
    env.GITHUB_APP_ID ? next() : c.notFound(),
  );
  app.use("/api/github/*", async (c, next) =>
    env.GITHUB_APP_ID ? next() : c.notFound(),
  );
  app.use("/api/*", (c, next) => {
    if (c.req.path === "/api/imports/zip")
      return limitBody(25 * 1048576)(c, next);
    if (c.req.path.startsWith("/api/uploads/")) return next();
    return (/^\/api\/auth(?:\/|$)/.test(c.req.path) ? smallBody : largeBody)(
      c,
      next,
    );
  });
  app.use("/mcp/*", async (c, next) => {
    const identity =
      c.req.path === "/mcp"
        ? await connector(database, auth, c.req.raw.headers)
        : null;
    c.set("connector", identity);
    return (identity ? largeBody : smallBody)(c, next);
  });
  app.use("/api/*", async (c, next) => {
    if (!/^Bearer /i.test(c.req.header("authorization") ?? "")) return next();
    const allowed =
      (c.req.method === "POST" && c.req.path === "/api/blobs/prepare") ||
      (c.req.method === "PUT" &&
        /^\/api\/blobs\/[a-f0-9]{64}$/.test(c.req.path)) ||
      (c.req.method === "GET" &&
        /^\/api\/skills\/[^/]+\/attachments\/[a-f0-9]{64}$/.test(c.req.path)) ||
      (c.req.method === "GET" &&
        (c.req.path === "/api/session" ||
          /^\/api\/stacks\/[^/]+\/members$/.test(c.req.path) ||
          /^\/api\/skills\/[^/]+\/versions\/[^/]+$/.test(c.req.path) ||
          /^\/api\/skills(?:\/[^/]+)?$/.test(c.req.path))) ||
      (c.req.method === "PUT" &&
        (c.req.path === "/api/import" ||
          c.req.path === "/api/sync" ||
          /^\/api\/skills\/[^/]+\/files$/.test(c.req.path)));
    const identity =
      allowed && (await connector(database, auth, c.req.raw.headers));
    if (identity) {
      c.set("userId", identity.userId);
      c.set("connector", identity);
    }
    return next();
  });
  const scheduled = new Map<string, Promise<void>>();
  const client = github(fetcher);
  app.use("*", async (c, next) => {
    await next();
    if (
      !env.GITHUB_APP_ID ||
      ["GET", "HEAD", "OPTIONS"].includes(c.req.method) ||
      c.res.status >= 400
    )
      return;
    const uid = c.get("userId") ?? c.get("connector")?.userId;
    const workspaceId =
      c.get("access")?.workspaceId ??
      c.get("webhookWorkspace") ??
      (uid ? (await currentWorkspace(uid))?.id : null);
    if (!workspaceId) return;
    if (!scheduled.has(workspaceId)) {
      const task = new Promise<void>((resolve) =>
        setTimeout(resolve, 100),
      ).then(async () => {
        scheduled.delete(workspaceId);
        if (database.kind === "pglite" && database.client.$client.closed)
          return;
        for (const repo of await db
          .select({ id: githubRepo.id })
          .from(githubRepo)
          .where(
            and(
              eq(githubRepo.workspaceId, workspaceId),
              eq(githubRepo.writeBack, true),
            ),
          ))
          await refreshRepoEdits(db, client, repo.id);
        await refreshMarketplace(db, client, workspaceId);
      });
      scheduled.set(workspaceId, task);
      waitUntil(task);
    }
  });
  app.post("/api/github/webhook", async (c) => {
    const body = Buffer.from(await c.req.arrayBuffer());
    if (
      !matches(
        c.req.header("x-hub-signature-256") ?? "",
        "sha256=" +
          createHmac("sha256", env.GITHUB_WEBHOOK_SECRET!)
            .update(body)
            .digest("hex"),
      )
    )
      return c.body(null, 401);
    const event = c.req.header("x-github-event"),
      payload = JSON.parse(body.toString());
    if (
      event === "push" &&
      payload.ref?.startsWith("refs/heads/nimbase/") &&
      payload.repository?.default_branch &&
      payload.ref !== "refs/heads/" + payload.repository.default_branch
    )
      return c.body(null, 204);
    const installationId = String(payload.installation?.id);
    const disconnected: (typeof githubRepo.$inferSelect)[] = [];
    const outbound: string[] = [];
    const pending: { id: string; workspaceId: string }[] = [];
    await db.transaction(async (tx) => {
      const [installation] = await tx
        .select()
        .from(githubInstallation)
        .where(eq(githubInstallation.id, installationId));
      if (!installation) return;
      c.set("webhookWorkspace", installation.workspaceId);
      await lockWorkspace(tx, installation.workspaceId);
      if (event === "installation_repositories") {
        const ids = (payload.repositories_removed ?? []).map(
          (r: { id: number }) => String(r.id),
        );
        if (ids.length)
          await tx
            .delete(stackRepo)
            .where(
              and(
                eq(stackRepo.installationId, installationId),
                inArray(stackRepo.repoId, ids as string[]),
              ),
            );
      }
      if (event === "installation_repositories") {
        const removed = (payload.repositories_removed ?? []).map(
          (r: { id: number }) => String(r.id),
        ) as string[];
        if (removed.length)
          await tx
            .delete(marketplace)
            .where(
              and(
                eq(marketplace.installationId, installationId),
                inArray(marketplace.repoId, removed),
              ),
            );
      }
      if (event === "repository" && payload.action === "renamed") {
        for (const table of [marketplace, stackRepo])
          await tx
            .update(table)
            .set({ fullName: payload.repository.full_name })
            .where(
              and(
                eq(table.installationId, installationId),
                eq(table.repoId, String(payload.repository.id)),
              ),
            );
      }
      if (event === "push") {
        if (payload.ref === "refs/heads/" + payload.repository.default_branch)
          await tx
            .update(marketplace)
            .set({ dirty: true })
            .where(
              and(
                eq(marketplace.installationId, installationId),
                eq(marketplace.repoId, String(payload.repository.id)),
              ),
            );
        const targets = await tx
          .select()
          .from(stackRepo)
          .where(
            and(
              eq(stackRepo.installationId, installationId),
              eq(stackRepo.repoId, String(payload.repository?.id)),
            ),
          );
        for (const r of targets)
          if (
            !r.marketplaceId &&
            payload.ref ===
              "refs/heads/" +
                (payload.repository.default_branch ?? r.defaultBranch)
          )
            outbound.push(r.id);
      }
      const repos = await tx
        .select()
        .from(githubRepo)
        .where(eq(githubRepo.installationId, installationId));
      for (const repo of repos) {
        if (
          (event === "installation" && payload.action === "deleted") ||
          (event === "installation_repositories" &&
            payload.repositories_removed?.some(
              (r: { id: number }) => String(r.id) === repo.repoId,
            ))
        ) {
          disconnected.push(repo);
          await disconnectRepo(tx, repo.id);
        } else if (repo.repoId === String(payload.repository?.id)) {
          if (
            (event === "push" &&
              payload.ref ===
                "refs/heads/" +
                  (payload.repository.default_branch ?? repo.defaultBranch)) ||
            (event === "pull_request" &&
              payload.action === "closed" &&
              repo.writeBack &&
              repo.prUrl &&
              repo.prNumber === payload.number)
          ) {
            if (
              event === "push" &&
              repo.lastSha &&
              payload.after === repo.lastSha &&
              !repo.dirty
            ) {
              const [held] = await tx
                .select({ id: stack.id })
                .from(stack)
                .where(
                  and(
                    eq(stack.repoId, repo.id),
                    eq(stack.heldSha, repo.lastSha),
                  ),
                )
                .limit(1);
              if (held) continue;
            }
            const deferred =
              event === "pull_request" &&
              (
                await tx
                  .update(githubRepo)
                  .set({ dirty: true })
                  .where(
                    and(
                      eq(githubRepo.id, repo.id),
                      sql`${githubRepo.leaseUntil} > now()`,
                    ),
                  )
                  .returning({ id: githubRepo.id })
              ).length;
            if (!deferred) pending.push(repo);
          }
          if (event === "repository" && payload.action === "renamed") {
            await tx
              .update(stack)
              .set({
                originUrl: "https://github.com/" + payload.repository.full_name,
              })
              .where(eq(stack.repoId, repo.id));
            await tx
              .update(githubRepo)
              .set({ fullName: payload.repository.full_name })
              .where(eq(githubRepo.id, repo.id));
          }
        }
      }
      if (event === "installation" && payload.action === "deleted")
        await tx
          .delete(githubInstallation)
          .where(eq(githubInstallation.id, installationId));
    });
    for (const repo of disconnected)
      await closeRepoEdits(client, repo).catch(console.error);
    if (pending.length || outbound.length)
      waitUntil(
        new Promise<void>((resolve) => setTimeout(resolve, 0)).then(
          async () => {
            for (const repo of pending) {
              await syncRepo(db, client, repo.id, repo.workspaceId);
              await refreshRepoEdits(db, client, repo.id);
            }
            await Promise.all(
              outbound.map((id) => deliveries.deliver(db, client, id)),
            );
            const workspaceId = c.get("webhookWorkspace");
            if (pending.length && workspaceId)
              await refreshMarketplace(db, client, workspaceId);
          },
        ),
      );
    return c.body(null, 204);
  });
  app.get("/api/downloads/:token", async (c) => {
    const claims = downloadCredential(
      auth.options.secret,
      c.req.param("token"),
    );
    const workspace = await currentWorkspace(claims.userId);
    if (workspace?.id !== claims.workspaceId)
      throw new SkillError(404, "Skill not found.");
    const live = await readSkill(db, claims, claims.name, "inspect");
    if (live.skillId !== claims.skillId)
      throw new SkillError(404, "Skill not found.");
    const version = await historyVersion(db, live.skillId, claims.version);
    return attachmentDownload(version.attachments, claims.hash);
  });
  app.post("/api/uploads/:token", (c) =>
    upload(
      db,
      auth.options.secret,
      new URL(auth.options.baseURL).origin,
      c.req.param("token"),
      c.req.raw,
    ),
  );
  app.get("/api/health", async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, database: database.kind } satisfies Health);
  });
  app.get("/setup.md", (c) => {
    c.header("Content-Type", "text/markdown; charset=utf-8");
    return c.body(setupGuide(new URL(auth.options.baseURL).origin));
  });
  app.route(
    "/",
    connectorRoutes(database, auth, currentWorkspace, sender, fetcher),
  );
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));
  app.get("/api/session", async (c) => {
    const login = await auth.api.getSession({ headers: c.req.raw.headers });
    let account = login?.user;
    if (!account && c.get("userId")) {
      const [row] = await db
        .select()
        .from(user)
        .where(eq(user.id, c.get("userId")));
      account = row;
    }
    const current = account ? await currentWorkspace(account.id) : null;
    return c.json(
      api.session.parse({
        githubEnabled: Boolean(env.GITHUB_APP_ID),
        legal:
          env.TERMS_URL && env.PRIVACY_URL
            ? { terms: env.TERMS_URL, privacy: env.PRIVACY_URL }
            : null,
        user: account ?? null,
        workspace: current,
        offer:
          account && !current ? await domainOffer(db, account.id) : undefined,
        devSignIn: auth.options.plugins.some(
          (plugin) => plugin.id === "nimbase-dev-sign-in",
        ),
        emailLink: auth.emailLink,
        providers: configuredProviders,
      }),
    );
  });
  app.get("/api/invites/:token", async (c) => {
    const [row] = await db
      .select({ workspace: workspace.name })
      .from(workspace)
      .innerJoin(invite, eq(invite.workspaceId, workspace.id))
      .where(
        and(
          eq(invite.token, c.req.param("token")),
          gt(invite.expiresAt, new Date()),
        ),
      );
    if (!row) throw new SkillError(404, "Invite not found.");
    return c.json(row);
  });
  function download(value: {
    name: string;
    files: { path: string; executable?: boolean; content: string }[];
  }) {
    return archive(value.name, [value]);
  }
  function archive(
    filename: string,
    skills: {
      name: string;
      files: { path: string; executable?: boolean; content: string }[];
      attachments?: api.Attachment[];
    }[],
  ) {
    async function* chunks() {
      let pending: Uint8Array[] = [];
      const zip = new Zip((error, bytes) => {
        if (error) throw error;
        pending.push(bytes);
      });
      for (const skill of skills) {
        for (const file of [...skill.files, ...(skill.attachments ?? [])]) {
          const entry = new ZipPassThrough(
            [skill.name, file.path].filter(Boolean).join("/"),
          );
          entry.os = 3;
          entry.attrs = (file.executable ? 0o100755 : 0o100644) << 16;
          zip.add(entry);
          if ("content" in file) entry.push(strToU8(file.content), true);
          else {
            const response = await blobStore(db).stream(file.hash);
            for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
              entry.push(bytes, false);
              yield* pending;
              pending = [];
            }
            entry.push(new Uint8Array(), true);
          }
          yield* pending;
          pending = [];
        }
      }
      zip.end();
      yield* pending;
    }
    const iterator = chunks();
    return new Response(
      new ReadableStream({
        async pull(controller) {
          const chunk = await iterator.next();
          if (chunk.done) controller.close();
          else controller.enqueue(chunk.value);
        },
        async cancel() {
          await iterator.return(undefined);
        },
      }),
      {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="' + filename + '.zip"',
        },
      },
    );
  }
  async function attachmentDownload(files: api.Attachment[], hash: string) {
    const file = files.find((f) => f.hash === hash);
    if (!file) throw new SkillError(404, "Attachment not found.");
    return blobStore(db).download(hash, file.path.split("/").pop()!);
  }
  app.get("/api/public/skills/:token/attachments/:hash", async (c) =>
    attachmentDownload(
      (await publicSkill(db, c.req.param("token"))).attachments,
      c.req.param("hash"),
    ),
  );
  app.get(
    "/api/public/stacks/:token/skills/:member/attachments/:hash",
    async (c) => {
      const source = await linkedStack(db, c.req.param("token"));
      const member = source.members.find(
        (m) => m.name === c.req.param("member"),
      );
      if (!member) throw new SkillError(404, "Skill not found.");
      return attachmentDownload(
        await versionAttachments(db, member.id),
        c.req.param("hash"),
      );
    },
  );
  app.get("/api/public/skills/:token", async (c) =>
    streamedJson(await publicSkill(db, c.req.param("token"))),
  );
  app.get("/api/public/skills/:token/download", async (c) =>
    download(await publicSkill(db, c.req.param("token"))),
  );
  async function pluginFile(
    tx: Db,
    id: string,
    path: string | undefined,
    download: boolean,
  ) {
    const file = (await storedPluginFiles(tx, id)).find((f) => f.path === path);
    if (!file) throw new SkillError(404, "File not found.");
    if (download)
      return blobStore(tx).download(file.hash, file.path.split("/").at(-1)!);
    if (file.binary) return Response.json({ size: file.size });
    const [text] = await resolveText(tx, [file]);
    return Response.json({ content: text.content });
  }
  app.get("/api/public/stacks/:token/plugin-file", (c) =>
    db.transaction(async (tx) => {
      const source = await linkedStack(tx, c.req.param("token"));
      const path = c.req.query("path");
      const download = c.req.query("download") === "1";
      if (source.members.some((m) => m.kind !== "skill")) {
        const [root] = await publicBundle(tx, source);
        const file = root.files.find((f) => f.path === path);
        if (file)
          return download
            ? new Response(file.content, {
                headers: {
                  "Content-Type": "application/octet-stream",
                  "Content-Disposition": "attachment",
                },
              })
            : Response.json({ content: file.content });
        if (!root.attachments?.some((f) => f.path === path))
          throw new SkillError(404, "File not found.");
      }
      return pluginFile(tx, source.id, path, download);
    }),
  );
  async function publicBundle(
    tx: Db,
    source: Awaited<ReturnType<typeof linkedStack>>,
  ) {
    const { members } = source;
    return await pluginBundle(
      tx,
      source,
      await Promise.all(
        members.map(async (m) => ({
          name: m.name,
          kind: m.kind,
          folder: m.folder,
          files: await versionFiles(tx, m.id),
          attachments: await versionAttachments(tx, m.id),
        })),
      ),
    );
  }
  async function publicRoots(
    tx: Db,
    source: Awaited<ReturnType<typeof linkedStack>>,
    generated = source.members.some((m) => m.kind !== "skill"),
  ) {
    if (!generated) return publicPluginFiles(tx, source.id);
    const [root] = await publicBundle(tx, source);
    return [
      ...root.files.map((f) => ({
        ...f,
        hash: digest(Buffer.from(f.content)),
      })),
      ...(root.attachments ?? []),
    ];
  }
  async function copyReview(
    tx: Db,
    source: Awaited<ReturnType<typeof linkedStack>>,
    members: typeof source.members,
  ) {
    const folders = new Set(members.map((m) => m.folder ?? "skills/" + m.name));
    return runningCode([
      ...(await publicRoots(
        tx,
        { ...source, members },
        source.members.some((m) => m.kind !== "skill"),
      )),
      ...(await storedMemberFiles(tx, source.id)).filter((f) =>
        folders.has(f.folder!),
      ),
    ]);
  }
  for (const suffix of [
    "",
    "/download",
    "/skills/:member",
    "/skills/:member/download",
  ]) {
    app.get("/api/public/stacks/:token" + suffix, async (c) =>
      db.transaction(
        async (tx) => {
          const source = await linkedStack(tx, c.req.param("token")!);
          const { name, description, workspace, members } = source;
          const member = c.req.param("member");
          if (member) {
            const row = members.find((m) => m.name === member);
            if (!row) throw new SkillError(404, "This link is not available.");
            const value = {
              ...(row.kind !== "skill" && { kind: row.kind }),
              name: row.name,
              description: row.description,
              version: row.version,
              semver: row.semver,
              ...(row.state === "deprecated" && {
                state: row.state,
                reason: row.reason,
                replacement: row.replacement,
              }),
              createdAt: row.createdAt,
              ...(await linkedFiles(tx, row.id, row.kind)),
            };
            return suffix.endsWith("/download")
              ? download(value)
              : streamedJson(value);
          }
          if (suffix) return archive(name, await publicBundle(tx, source));
          return c.json({
            name,
            description,
            workspace,
            pluginFiles: pluginSummary([
              ...(await publicRoots(tx, source)),
              ...(await storedMemberFiles(
                tx,
                source.id,
                true,
                members.map((m) => m.name),
              )),
            ]),
            updatedAt: members.reduce(
              (last, m) => (m.createdAt > last ? m.createdAt : last),
              source.createdAt,
            ),
            skills: members.map((m) => ({
              ...(m.kind !== "skill" && { kind: m.kind }),
              name: m.name,
              description: m.description,
              version: m.version,
              semver: m.semver,
              ...(m.state === "deprecated" && {
                state: m.state,
                reason: m.reason,
                replacement: m.replacement,
              }),
            })),
          });
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    );
  }
  app.use("/api/*", async (c, next) => {
    const login = await auth.api.getSession({ headers: c.req.raw.headers });
    const origin = c.req.header("origin");
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.get("userId") &&
      origin !== undefined &&
      origin !== new URL(auth.options.baseURL).origin
    )
      throw new SkillError(403, "Invalid origin.");
    const uid = c.get("userId") ?? login?.user.id;
    if (!uid && c.req.path === "/api/github/callback")
      return c.redirect("/integrations?github=failed");
    if (!uid) return c.json({ message: "Sign in first." }, 401);
    c.set("userId", uid);
    await next();
  });
  app.get("/api/access-tokens", async (c) =>
    c.json(await db.transaction((tx) => listTokens(tx, c.get("userId")))),
  );
  app.post("/api/access-tokens", async (c) => {
    const input = await body(c, tokenInput);
    c.header("Cache-Control", "no-store");
    return c.json(
      await db.transaction((tx) => createToken(tx, c.get("userId"), input)),
      201,
    );
  });
  app.delete("/api/access-tokens/:id", async (c) => {
    await db.transaction((tx) =>
      revokeToken(tx, c.get("userId"), c.req.param("id")),
    );
    return c.body(null, 204);
  });
  app.on(["GET", "PUT", "POST"], "/api/security", async (c) => {
    const policy =
      c.req.method === "PUT"
        ? await body(c, z.object({ policy: securityPolicy }))
        : undefined;
    const decision =
      c.req.method === "POST" ? await body(c, securityDecision) : undefined;
    return c.json(
      await db.transaction(async (tx) => {
        const a = await memberContext(tx, c.get("userId"), true);
        if (policy) await setPolicy(tx, a, policy.policy);
        if (decision) await decide(tx, a, decision);
        return securityOverview(tx, a);
      }),
    );
  });
  app.get("/api/billing", async (c) =>
    c.json(
      await db.transaction(async (tx) => {
        const { workspaceId: id } = await memberContext(
          tx,
          c.get("userId"),
          true,
        );
        const subscription = billingEnabled()
          ? await subscriptionDetails(tx, id)
          : null;
        const row = await billingRecord(tx, id);
        return {
          subscription,
          enabled: billingEnabled(),
          members: await memberCount(tx, id),
          organization: manualOrganization(id) || !!row?.subscription,
          ready: !!row?.method,
          portal: !!row,
        };
      }),
    ),
  );
  for (const mode of ["setup", "portal"] as const)
    app.post("/api/billing/" + mode, async (c) =>
      c.json(
        await db.transaction(async (tx) => {
          const { workspaceId: id } = await memberContext(
            tx,
            c.get("userId"),
            true,
          );
          const url = await startBilling(tx, id, mode === "portal");
          return {
            url,
            session:
              mode === "setup"
                ? (await billingRecord(tx, id))?.setupSession
                : null,
          };
        }),
      ),
    );
  app.post("/api/billing/confirm", async (c) => {
    const { session } = await body(
      c,
      z.object({ session: z.string().startsWith("cs_") }),
    );
    await db.transaction(async (tx) => {
      const { workspaceId: id } = await memberContext(
        tx,
        c.get("userId"),
        true,
      );
      await confirmSetup(tx, id, session);
    });
    return c.body(null, 204);
  });
  app.get("/api/agents", async (c) => {
    return c.json(await agents(db, c.get("userId")));
  });
  app.put("/api/sync", async (c) => {
    const userId = c.get("userId"),
      ws = await currentWorkspace(userId);
    if (!ws) throw new SkillError(409, "Create or join a workspace first.");
    await db
      .update(membership)
      .set({ lastSyncedAt: sql`now()` })
      .where(
        and(eq(membership.userId, userId), eq(membership.workspaceId, ws.id)),
      );
    return c.body(null, 204);
  });
  app.put("/api/import", async (c) => {
    const userId = c.get("userId"),
      ws = await currentWorkspace(userId);
    if (!ws) throw new SkillError(409, "Create or join a workspace first.");
    const { done, current, ...counts } = await body(c, api.importProgress);
    const now = new Date(),
      values = {
        ...counts,
        current: current ?? null,
        updatedAt: now,
        finishedAt: done ? now : null,
      };
    await db
      .insert(importRun)
      .values({ ...values, userId, workspaceId: ws.id })
      .onConflictDoUpdate({
        target: [importRun.userId, importRun.workspaceId],
        set: values,
      });
    return c.body(null, 204);
  });
  app.get("/api/onboarding", async (c) => {
    const userId = c.get("userId");
    const current = await currentWorkspace(userId);
    c.header("Cache-Control", "no-store");
    if (!current) return c.json({ connected: false, agents: [], import: null });
    const [run] = await db
      .select()
      .from(importRun)
      .where(
        and(
          eq(importRun.userId, userId),
          eq(importRun.workspaceId, current.id),
        ),
      );
    const names = (await agents(db, userId)).map(({ name }) => name);
    return c.json({
      connected: names.length > 0,
      agents: names,
      import:
        (run && {
          found: run.found,
          total: run.total,
          imported: run.imported,
          skipped: run.skipped,
          current: run.current,
          folders: run.folders,
          done: !!run.finishedAt,
          updatedAt: run.updatedAt,
        }) ||
        null,
    });
  });

  app.delete("/api/agents/:name", async (c) => {
    await db.transaction((tx) =>
      disconnect(tx, c.get("userId"), c.req.param("name")),
    );
    return c.body(null, 204);
  });

  const marketplaceAdmin = (uid: string) =>
    db.transaction((tx) => memberContext(tx, uid, true));
  app.get("/api/marketplace", async (c) =>
    c.json(
      await marketplaceState(
        db,
        (await marketplaceAdmin(c.get("userId"))).workspaceId,
      ),
    ),
  );
  app.get("/api/marketplace/available", async (c) =>
    c.json({
      repos: await deliveries.availableRepos(
        db,
        client,
        {
          ...(await marketplaceAdmin(c.get("userId"))),
          stackId: "",
        },
        true,
      ),
    }),
  );
  app.put("/api/marketplace", async (c) => {
    const a = await marketplaceAdmin(c.get("userId"));
    const input = await body(
      c,
      z.object({ fullName: z.string().min(1).nullable() }),
    );
    return c.json(
      await chooseMarketplace(db, client, a.workspaceId, input.fullName),
    );
  });
  const deliveryPath = "/api/stacks/:name/repos";
  app.get(deliveryPath, async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    return c.json({ repos: await deliveries.listRepos(db, a.stackId) });
  });
  app.get("/api/stacks/:name/repos/available", async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    return c.json({ repos: await deliveries.availableRepos(db, client, a) });
  });
  app.post(deliveryPath, async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    const input = await body(c, deliveries.addInput);
    return c.json(await deliveries.addRepos(db, client, a, input));
  });
  app.post("/api/stacks/:name/repos/update", async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    return c.json(await deliveries.updateRepos(db, client, a));
  });
  app.get("/api/stacks/:name/repos/:id", async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    return c.json(
      await deliveries.repoDetail(
        db,
        client,
        await deliveries.targetRepo(db, a.stackId, c.req.param("id")),
      ),
    );
  });
  for (const action of ["reset", "promote"])
    app.post(
      `/api/stacks/:name/repos/:id/skills/:skill/${action}` as const,
      async (c) => {
        const a = await deliveries.deliveryAccess(
          db,
          c.get("userId"),
          c.req.param("name"),
        );
        const repo = await deliveries.targetRepo(
            db,
            a.stackId,
            c.req.param("id"),
          ),
          name = c.req.param("skill");
        return c.json(
          await deliveries.resolveEdit(db, client, a, repo, name, action),
        );
      },
    );
  app.delete("/api/stacks/:name/repos/:id", async (c) => {
    const a = await deliveries.deliveryAccess(
      db,
      c.get("userId"),
      c.req.param("name"),
    );
    await deliveries.removeRepo(db, client, a, c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/api/github/install", async (c) =>
    db.transaction(async (tx) => {
      const member = await memberContext(tx, c.get("userId"), true);
      return c.redirect(
        "https://github.com/apps/" +
          encodeURIComponent(env.GITHUB_APP_SLUG!) +
          "/installations/new?state=" +
          installState(member),
      );
    }),
  );
  app.get("/api/github/callback", async (c) => {
    try {
      const outcome = await (async () => {
        const member = await db.transaction((tx) =>
          memberContext(tx, c.get("userId"), true),
        );
        const q = c.req.query();
        if (!validState(q.state ?? "", member)) return "failed";
        if (q.setup_action === "request") return "pending";
        if (!q.code || !/^\d+$/.test(q.installation_id)) return "failed";
        const account = await client.authorized(q.code, q.installation_id);
        if (!account) return "failed";
        return db.transaction(async (tx) => {
          const now = await memberContext(tx, c.get("userId"), true);
          if (now.workspaceId !== member.workspaceId) return "failed";
          await tx
            .insert(githubInstallation)
            .values({
              id: q.installation_id,
              account,
              workspaceId: member.workspaceId,
              connectedBy: member.userId,
            })
            .onConflictDoNothing();
          const [record] = await tx
            .select()
            .from(githubInstallation)
            .where(eq(githubInstallation.id, q.installation_id));
          return record.workspaceId === member.workspaceId
            ? "connected"
            : "failed";
        });
      })();
      return c.redirect("/integrations?github=" + outcome);
    } catch {
      return c.redirect("/integrations?github=failed");
    }
  });
  async function repoStacks(workspaceId: string, ids: string[]) {
    return db
      .select({
        repoId: stack.repoId,
        name: stack.name,
        skillCount: sql<number>`(select count(*)::int from ${stackSkill} where ${stackSkill.stackId}=${stack.id})`,
        owner: user.name,
        audience: sql<
          string | null
        >`(select case when bool_or(${stackGrant.kind}='workspace') then 'Everyone at ' || ${workspace.name} else string_agg(case when ${stackGrant.kind}='team' then (select ${team.name} from ${team} where ${team.id}=${stackGrant.subjectId}) || ' team' else (select ${user.name} from ${user} where ${user.id}=${stackGrant.subjectId}) end, ', ' order by ${stackGrant.kind},${stackGrant.subjectId}) end from ${stackGrant} where ${stackGrant.stackId}=${stack.id})`,
      })
      .from(stack)
      .innerJoin(workspace, eq(workspace.id, stack.workspaceId))
      .leftJoin(user, eq(user.id, stack.createdBy))
      .where(
        and(eq(stack.workspaceId, workspaceId), inArray(stack.repoId, ids)),
      )
      .orderBy(stack.name);
  }
  async function repoRows(
    installation: typeof githubInstallation.$inferSelect,
  ) {
    const visible = await client.repos(await client.token(installation.id));
    const connected = await db
      .select()
      .from(githubRepo)
      .where(
        and(
          eq(githubRepo.installationId, installation.id),
          eq(githubRepo.workspaceId, installation.workspaceId),
        ),
      );
    const counts = await db
      .select({ id: skill.repoId, n: count() })
      .from(skill)
      .where(eq(skill.workspaceId, installation.workspaceId))
      .groupBy(skill.repoId);
    const linkedStacks = await repoStacks(
      installation.workspaceId,
      connected.map((r) => r.id),
    );
    const conflicts = new Set(
      (
        await db
          .select({ id: skill.repoId })
          .from(skill)
          .where(
            and(
              eq(skill.workspaceId, installation.workspaceId),
              eq(skill.repoConflict, true),
            ),
          )
      ).map((s) => s.id),
    );
    const unsent = await db
      .select({ id: skill.repoId, n: count() })
      .from(skill)
      .where(
        and(
          inArray(
            skill.repoId,
            connected.filter((r) => r.writeBack).map((r) => r.id),
          ),
          sql`(${skill.repoConflict} or ${skill.treeSha} = '' or ${skill.repoBase} is distinct from (select max(${skillVersion.number}) from ${skillVersion} where ${skillVersion.skillId} = ${skill.id}))`,
        ),
      )
      .groupBy(skill.repoId);
    return visible.map((repo) => {
      const row = connected.find((r) => r.repoId === String(repo.id));
      return {
        repoId: String(repo.id),
        installationId: installation.id,
        account: installation.account,
        fullName: repo.full_name,
        private: repo.private,
        defaultBranch: repo.default_branch,
        legacy: !!row && !row.selection,
        stacks: linkedStacks.filter((s) => s.repoId === row?.id),
        writeBack: row?.writeBack ?? false,
        prUrl: row?.prUrl ?? null,
        unsent: unsent.find((s) => s.id === row?.id)?.n ?? 0,
        status: row?.lastError
          ? "edits not sent"
          : row && conflicts.has(row.id)
            ? "needs review"
            : row?.dirty || row?.leaseUntil
              ? "edits not sent"
              : row?.prUrl
                ? "pull request open"
                : "up to date",
        lastError: row?.lastError ?? null,
        connected: Boolean(row),
        id: row?.id ?? null,
        skillCount: counts.find((c) => c.id === row?.id)?.n ?? 0,
        syncedAt: row?.syncedAt ?? null,
        ...readSyncReport(row?.problems),
      };
    });
  }
  app.get("/api/github/repos", async (c) => {
    const member = await db.transaction((tx) =>
      memberContext(tx, c.get("userId"), true),
    );
    const installs = await db
      .select()
      .from(githubInstallation)
      .where(eq(githubInstallation.workspaceId, member.workspaceId));
    return c.json(
      await Promise.all(
        installs.map(async (i) => ({
          installationId: i.id,
          account: i.account,
          repos: await repoRows(i),
        })),
      ),
    );
  });
  app.on(
    "POST",
    ["/api/github/repos", "/api/github/repos/preview"],
    async (c) => {
      const input = await body(
        c,
        z.object({
          installationId: z.string(),
          repoId: z.string(),
          choices: z.array(api.connectionChoice).nonempty().optional(),
          sha: z.string().optional(),
        }),
      );

      const member = await db.transaction((tx) =>
        memberContext(tx, c.get("userId"), true),
      );
      const [installation] = await db
        .select()
        .from(githubInstallation)
        .where(
          and(
            eq(githubInstallation.id, input.installationId),
            eq(githubInstallation.workspaceId, member.workspaceId),
          ),
        );
      if (!installation) throw new SkillError(404, "Installation not found.");
      const visible = (await repoRows(installation)).find(
        (r) => r.repoId === input.repoId,
      );
      if (!visible) throw new SkillError(404, "Repository not found.");
      const preview =
        c.req.path.endsWith("/preview") || input.choices
          ? await previewRepo(client, visible.fullName, installation.id)
          : null;
      if (c.req.path.endsWith("/preview")) return c.json(preview);
      if (
        (
          await db
            .select()
            .from(marketplace)
            .where(
              and(
                eq(marketplace.repoId, input.repoId),
                eq(marketplace.enabled, true),
              ),
            )
        ).length
      )
        throw new SkillError(409, "This repo is the workspace marketplace.");
      if (!input.choices && !visible.legacy)
        throw new SkillError(400, "Choose which skills to connect.");
      if (preview && preview.sha !== input.sha)
        throw new SkillError(409, "The repo changed. Open the dialog again.");
      const connection = await db.transaction(async (tx) => {
        const now = await memberContext(tx, c.get("userId"), true);
        const [linked] = await tx
          .select()
          .from(githubInstallation)
          .where(
            and(
              eq(githubInstallation.id, input.installationId),
              eq(githubInstallation.workspaceId, now.workspaceId),
            ),
          );
        if (!linked || now.workspaceId !== member.workspaceId)
          throw new SkillError(404, "Installation not found.");
        const [market] = await tx
          .select()
          .from(marketplace)
          .where(
            and(
              eq(marketplace.repoId, input.repoId),
              eq(marketplace.enabled, true),
            ),
          );
        if (market)
          throw new SkillError(409, "This repo is the workspace marketplace.");
        if (!input.choices) {
          if (!visible.id) throw new SkillError(404, "Repository not found.");
          return { id: visible.id };
        }
        const [repo] = await tx
          .insert(githubRepo)
          .values({
            installationId: input.installationId,
            repoId: input.repoId,
            workspaceId: member.workspaceId,
            connectedBy: member.userId,
            fullName: visible.fullName,
            defaultBranch: visible.defaultBranch,
          })
          .onConflictDoNothing()
          .returning();
        const id = repo?.id ?? visible.id;
        if (!id) throw new SkillError(409, "Repository already connected.");
        if (!preview) throw new SkillError(400, "Preview the repo first.");
        const [current] = await tx
          .select()
          .from(githubRepo)
          .where(eq(githubRepo.id, id));
        if (!current || current.selection)
          throw new SkillError(409, "Repository already connected.");
        const { people, teams } = await directory(tx, now.workspaceId);
        const picked = new Set<string>();
        const existing = await tx
          .select()
          .from(skill)
          .where(eq(skill.repoId, id));
        for (const choice of input.choices) {
          const group = preview.groups.find((g) => g.folder === choice.folder);
          if (
            (!group?.folders.length && !group?.runsCode) ||
            picked.has(choice.folder)
          )
            throw new SkillError(400, "Choose each plugin once.");
          picked.add(choice.folder);
          if (
            choice.grants.some((g) =>
              g.kind === "workspace"
                ? g.subjectId !== now.workspaceId
                : g.kind === "user"
                  ? !people.some((p) => p.id === g.subjectId)
                  : !teams.some((t) => t.id === g.subjectId),
            )
          )
            throw new SkillError(400, "Choose a subject in this workspace.");
          if (
            new Set(choice.grants.map((g) => g.kind + ":" + g.subjectId))
              .size !== choice.grants.length
          )
            throw new SkillError(400, "Choose each subject once.");
          if (preview.kind !== "Skill") {
            const [row] = await tx
              .insert(stack)
              .values({
                repoId: id,
                folder: group.folder,
                name: choice.name,
                description: (group.description.trim() || choice.name).slice(
                  0,
                  1024,
                ),
                workspaceId: now.workspaceId,
                createdBy: now.userId,
                defaultOn: !repo,
                originUrl: "https://github.com/" + visible.fullName,
              })
              .onConflictDoNothing()
              .returning();
            if (!row) throw new SkillError(409, "Choose another stack name.");
            if (choice.grants.length)
              await tx.insert(stackGrant).values(
                choice.grants.map((g) => ({
                  ...g,
                  stackId: row.id,
                  sharedBy: now.userId,
                  level: "use" as const,
                })),
              );
          }
          for (const old of existing) {
            if (!group.folders.includes(old.folder ?? "")) continue;
            await tx
              .delete(skillGrant)
              .where(
                and(
                  eq(skillGrant.skillId, old.id),
                  eq(skillGrant.kind, "workspace"),
                ),
              );
            if (preview.kind === "Skill" && choice.grants.length)
              await tx
                .insert(skillGrant)
                .values(
                  choice.grants.map((g) => ({
                    ...g,
                    skillId: old.id,
                    level: "use" as const,
                  })),
                )
                .onConflictDoNothing();
          }
        }
        const adopted = new Set(
          preview.groups
            .filter((g) => picked.has(g.folder))
            .flatMap((g) => g.folders),
        );
        for (const old of existing) {
          if (!adopted.has(old.folder ?? ""))
            await tx
              .update(skill)
              .set({
                repoId: null,
                folder: null,
                treeSha: null,
                repoPending: null,
                repoBase: null,
                repoConflict: false,
              })
              .where(eq(skill.id, old.id));
        }
        await tx
          .update(githubRepo)
          .set({
            selection: JSON.stringify({
              kind: preview.kind,
              grants: preview.kind === "Skill" ? input.choices[0].grants : [],
            }),
          })
          .where(eq(githubRepo.id, id));
        const result = await syncRepo(
          tx,
          client,
          id,
          now.workspaceId,
          preview.sha,
        );
        return { id, result };
      });
      const { id } = connection;
      const result =
        connection.result ??
        (await syncRepo(db, client, id, member.workspaceId));
      const [row] = await db
        .select()
        .from(githubRepo)
        .where(eq(githubRepo.id, id));
      if (!row) throw new SkillError(404, "Repository not found.");
      const [total] = await db
        .select({ n: count() })
        .from(skill)
        .where(eq(skill.repoId, id));
      return c.json({
        ...visible,
        stacks: await repoStacks(member.workspaceId, [id]),
        legacy: !row.selection,
        id,
        connected: true,
        syncedAt: row.syncedAt,
        ...readSyncReport(row.problems),
        skillCount: total.n,
        ...result,
      });
    },
  );
  app.post("/api/github/repos/:id/sync", async (c) => {
    const member = await db.transaction((tx) =>
      memberContext(tx, c.get("userId"), true),
    );
    return c.json(
      await syncRepo(db, client, c.req.param("id"), member.workspaceId),
    );
  });
  app.patch("/api/github/repos/:id", async (c) => {
    const { writeBack } = await body(
      c,
      z.strictObject({ writeBack: z.boolean() }),
    );
    const member = await db.transaction((tx) =>
      memberContext(tx, c.get("userId"), true),
    );
    const id = c.req.param("id");
    const key = and(
      eq(githubRepo.id, id),
      eq(githubRepo.workspaceId, member.workspaceId),
    );
    const [initial] = await db.select().from(githubRepo).where(key);
    if (!initial) throw new SkillError(404, "Repository not found.");
    if (initial.writeBack === writeBack)
      return c.json({ writeBack, unsent: 0 });
    if (writeBack) {
      await syncRepo(db, client, id, member.workspaceId, undefined, true);
      return c.json({ writeBack, unsent: 0 });
    }
    const result = await db.transaction(async (tx) => {
      await lockWorkspace(tx, member.workspaceId);
      const [repo] = await tx
        .select()
        .from(githubRepo)
        .where(key)
        .for("update");
      if (
        !repo ||
        repo.lastSha !== initial.lastSha ||
        repo.writeBack !== initial.writeBack ||
        repo.prNumber !== initial.prNumber ||
        repo.branchHead !== initial.branchHead
      )
        throw new SkillError(409, "Repository changed. Retry shortly.");
      const latest = sql<number>`(select max(${skillVersion.number}) from ${skillVersion} where ${skillVersion.skillId} = ${skill.id})`;
      if (repo.leaseUntil && repo.leaseUntil > new Date())
        throw new SkillError(
          409,
          "Repository refresh in progress. Retry shortly.",
        );
      const kept = await tx
        .update(skill)
        .set({
          repoId: null,
          repoBase: null,
          repoPending: null,
          repoConflict: false,
          treeSha: null,
          folder: null,
          originUrl: null,
          originSha: null,
          originVersion: null,
        })
        .where(
          and(eq(skill.repoId, id), inArray(skill.treeSha, ["", "renamed"])),
        )
        .returning({ id: skill.id });

      const unsent =
        (
          await tx
            .update(skill)
            .set({ treeSha: null })
            .where(
              and(
                eq(skill.repoId, id),
                sql`${skill.repoBase} is distinct from ${latest}`,
              ),
            )
            .returning({ id: skill.id })
        ).length + kept.length;
      await tx
        .update(skill)
        .set({ repoBase: null, repoPending: null, repoConflict: false })
        .where(eq(skill.repoId, id));
      await tx
        .update(githubRepo)
        .set({
          writeBack,
          dirty: false,
          prNumber: null,
          prUrl: null,
          branchHead: null,
          leaseUntil: null,
          retryAfter: null,
          failures: 0,
          lastError: null,
        })
        .where(key);
      return { writeBack, unsent };
    });
    await closeRepoEdits(client, initial).catch(console.error);
    return c.json(result);
  });
  app.delete("/api/github/repos/:id", async (c) => {
    const disconnected = await db.transaction(async (tx) => {
      const member = await memberContext(tx, c.get("userId"), true);
      const [repo] = await tx
        .select()
        .from(githubRepo)
        .where(
          and(
            eq(githubRepo.id, c.req.param("id")),
            eq(githubRepo.workspaceId, member.workspaceId),
          ),
        );
      if (!repo) throw new SkillError(404, "Repository not found.");
      await disconnectRepo(tx, repo.id);
      return repo;
    });
    await closeRepoEdits(client, disconnected).catch(console.error);
    return c.body(null, 204);
  });

  for (const key of ["teams", "people"] as const)
    app.get("/api/" + key, async (c) =>
      c.json(
        await db.transaction(async (tx) => {
          const { workspaceId } = await memberContext(tx, c.get("userId"));
          return (await directory(tx, workspaceId))[key];
        }),
      ),
    );
  app.on(["PATCH", "DELETE"], "/api/people/:userId", async (c) => {
    const uid = c.req.param("userId"),
      remove = c.req.method === "DELETE";
    await db.transaction(async (tx) => {
      const { workspaceId } = await memberContext(
        tx,
        c.get("userId"),
        !(remove && uid === c.get("userId")),
      );
      await changeMember(tx, workspaceId, uid, async () =>
        remove
          ? null
          : (await body(c, api.workspace.pick({ role: true }))).role,
      );
    });
    return c.body(null, 204);
  });

  app.get("/api/invites", async (c) =>
    c.json(
      await db.transaction(async (tx) => {
        const { workspaceId } = await memberContext(tx, c.get("userId"), true);
        return inviteList(tx, workspaceId, sender);
      }),
    ),
  );
  const sendInvites = (c: Context, uid: string, id?: string) =>
    deliver(db, sender, uid, () => body(c, inviteInput), id).then((result) =>
      c.json(result),
    );
  app.post("/api/invites", (c) => sendInvites(c, c.get("userId")));
  app.post("/api/invites/:id/send", (c) =>
    sendInvites(c, c.get("userId"), c.req.param("id")),
  );
  app.delete("/api/invites/:id", async (c) => {
    await db.transaction(async (tx) => {
      const { workspaceId } = await memberContext(tx, c.get("userId"), true);
      await cancelInvite(tx, workspaceId, c.req.param("id"));
    });
    return c.body(null, 204);
  });
  app.post("/api/invites/:token/accept", async (c) =>
    c.json(
      await db.transaction(async (tx) => {
        const uid = c.get("userId"),
          token = c.req.param("token");
        const [joiningUser] = await tx
          .select({ email: user.email })
          .from(user)
          .where(eq(user.id, uid))
          .for("update");
        const [prior] = await tx
          .select()
          .from(membership)
          .where(eq(membership.userId, uid));
        const [initial] = await tx
          .select()
          .from(invite)
          .where(eq(invite.token, token));
        if (!initial) throw new SkillError(404, "Invite not found.");
        for (const id of [
          ...new Set([
            initial.workspaceId,
            prior?.workspaceId ?? initial.workspaceId,
          ]),
        ].sort())
          await lockWorkspace(tx, id);
        const shares = await tx
          .select()
          .from(pendingShare)
          .where(eq(pendingShare.inviteId, initial.id));
        const [used] = await tx
          .delete(invite)
          .where(and(eq(invite.token, token), gt(invite.expiresAt, new Date())))
          .returning();
        if (!used) throw new SkillError(404, "Invite not found.");
        const [dest] = await tx
          .select()
          .from(workspace)
          .where(eq(workspace.id, used.workspaceId));
        const [member] = await tx
          .select()
          .from(membership)
          .where(eq(membership.userId, uid));
        for (const share of shares) {
          const values = {
            kind: "user" as const,
            subjectId: uid,
            level: share.level,
          };
          if (share.skillId)
            await tx
              .insert(skillGrant)
              .values({ ...values, skillId: share.skillId })
              .onConflictDoNothing();
          if (share.stackId)
            await tx
              .insert(stackGrant)
              .values({
                ...values,
                stackId: share.stackId,
                sharedBy: share.sharedBy,
              })
              .onConflictDoNothing();
        }
        if (member?.workspaceId === dest.id)
          return api.workspace.parse({ ...dest, role: member.role });
        await checkWorkspaceCapacity(tx, dest.id, joiningUser.email);
        if (member) {
          const [old] = await tx
            .select()
            .from(workspace)
            .where(eq(workspace.id, member.workspaceId));
          const members = await tx
            .select()
            .from(membership)
            .where(eq(membership.workspaceId, old.id))
            .limit(2);
          const skills = await tx
            .select({ id: skill.id })
            .from(skill)
            .where(eq(skill.workspaceId, old.id))
            .limit(1);
          const stacks = await tx
            .select({ id: stack.id })
            .from(stack)
            .where(eq(stack.workspaceId, old.id))
            .limit(1);
          if (members.length > 1 || skills.length || stacks.length)
            throw new SkillError(
              409,
              "You already belong to " + old.name + ".",
            );
          await disconnect(tx, uid);
          await cancelWorkspaceBilling(tx, old.id);
          await tx.delete(workspace).where(eq(workspace.id, old.id));
        }
        await tx
          .insert(membership)
          .values({ workspaceId: dest.id, userId: uid, role: "member" });
        await syncSeats(tx, dest.id);
        return api.workspace.parse({ ...dest, role: "member" });
      }),
    ),
  );
  app.post("/api/teams", async (c) =>
    c.json(
      await db.transaction(async (tx) => {
        const { workspaceId } = await memberContext(tx, c.get("userId"), true);
        const { name } = await body(c, api.named);
        return createTeam(tx, workspaceId, name);
      }),
      201,
    ),
  );
  app.on(["PATCH", "DELETE"], "/api/teams/:id", async (c) => {
    const result = await db.transaction(async (tx) => {
      const { workspaceId } = await memberContext(tx, c.get("userId"), true),
        id = c.req.param("id");
      return changeTeam(
        tx,
        workspaceId,
        id,
        c.req.method === "DELETE" ? null : () => body(c, api.changeTeam),
      );
    });
    return result ? c.json(result) : c.body(null, 204);
  });
  app.post("/api/feedback", async (c) => {
    const { message } = await body(c, z.object({ message: feedbackMessage }));
    const userId = c.get("userId"),
      ws = await currentWorkspace(userId);
    if (!ws) throw new SkillError(403, "Join a workspace first.");
    await recordFeedback(
      db,
      { userId, workspaceId: ws.id },
      null,
      message,
      sender,
    );
    return c.body(null, 204);
  });
  app.patch("/api/account", async (c) => {
    const { name } = await body(c, api.createWorkspace);
    await db
      .update(user)
      .set({ name })
      .where(eq(user.id, c.get("userId")));
    return c.json({ name });
  });
  app.post("/api/workspaces/join", async (c) => {
    const { id } = await body(c, z.object({ id: z.string() })),
      uid = c.get("userId");
    return c.json(
      await db.transaction(async (tx) => {
        await lockWorkspace(tx, id);
        const offer = await domainOffer(tx, uid);
        if (!offer || offer.id !== id)
          throw new SkillError(403, "Workspace unavailable.");
        const [joiningUser] = await tx
          .select({ email: user.email })
          .from(user)
          .where(eq(user.id, uid));
        await checkWorkspaceCapacity(tx, id, joiningUser.email);
        const [joined] = await tx
          .insert(membership)
          .values({ workspaceId: id, userId: uid, role: "member" })
          .onConflictDoNothing()
          .returning();
        if (!joined)
          throw new SkillError(409, "You already belong to a workspace.");
        await syncSeats(tx, id);
        return { ...offer, role: joined.role };
      }),
    );
  });
  app.patch("/api/workspace", async (c) => {
    const settings = await body(
      c,
      api.createWorkspace
        .partial()
        .extend({
          joinDomain: z.string().trim().toLowerCase().optional(),
          publicLinks: z.boolean().optional(),
        })
        .strict()
        .refine((v) => Object.keys(v).length > 0),
    );
    return c.json(
      await db.transaction(async (tx) => {
        return changeWorkspace(tx, c.get("userId"), settings);
      }),
    );
  });
  async function memberBundle(tx: Db, a: Access, name: string, prefix = "") {
    const p = await skillPermission(tx, a, name, stack);
    const [row] = await tx.select().from(stack).where(eq(stack.id, p.id));
    const policy = await access(tx, a);
    const members = (
      await stackMembers(tx, p.id, false, and(policy.scope, available))
    ).filter((m) => m.state !== "archived");
    return pluginBundle(
      tx,
      row,
      await Promise.all(
        members.map(async (m) => ({
          ...(await skillDetail(tx, policy, m.name, undefined, false, true)),
          folder: m.folder,
        })),
      ),
      prefix,
    );
  }
  app.get("/api/workspace/export", async (c) =>
    db.transaction(async (tx) => {
      const m = await memberContext(tx, c.get("userId"), true),
        a = { workspaceId: m.workspaceId, userId: m.userId };
      const names = await tx
        .select({ name: skill.name })
        .from(skill)
        .where(
          and(
            eq(skill.workspaceId, m.workspaceId),
            available,
            sql`${skill.state} <> 'archived'`,
          ),
        );
      const skills: Parameters<typeof archive>[1] = [];
      const permission = await access(tx, a);
      for (const { name } of names)
        skills.push(
          await skillDetail(tx, permission, name, undefined, false, true),
        );
      for (const { name } of await tx
        .select({ name: stack.name })
        .from(stack)
        .where(eq(stack.workspaceId, a.workspaceId)))
        skills.push(...(await memberBundle(tx, a, name, "stacks/" + name)));
      return archive("skills", skills);
    }),
  );
  app.delete("/api/workspace", async (c) => {
    const { name } = await body(c, z.object({ name: z.string() }));
    await db.transaction(async (tx) => {
      const m = await memberContext(tx, c.get("userId"), true);
      const [target] = await tx
        .select()
        .from(workspace)
        .where(eq(workspace.id, m.workspaceId));
      if (target.name !== name)
        throw new SkillError(400, "Workspace name does not match.");
      await cancelWorkspaceBilling(tx, m.workspaceId);
      const hashes = await workspaceFiles(tx, m.workspaceId);
      const removed = await tx
        .delete(workspace)
        .where(and(eq(workspace.id, m.workspaceId), eq(workspace.name, name)))
        .returning();
      if (!removed.length)
        throw new SkillError(400, "Workspace name does not match.");
      await discardUnused(tx, hashes);
    });
    return c.body(null, 204);
  });
  app.delete("/api/account", async (c) => {
    const uid = c.get("userId");
    await db.transaction(async (tx) => {
      await deleteAccount(tx, uid);
    });
    return c.body(null, 204);
  });
  app.post("/api/workspaces", async (c) => {
    const { name } = await body(c, api.createWorkspace);
    const result = await db.transaction(async (tx) => {
      await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, c.get("userId")))
        .for("update");
      const [row] = await tx.insert(workspace).values({ name }).returning();
      const [member] = await tx
        .insert(membership)
        .values({ workspaceId: row.id, userId: c.get("userId"), role: "admin" })
        .onConflictDoNothing()
        .returning();
      if (!member)
        throw new SkillError(409, "You already belong to a workspace.");
      return api.workspace.parse({ ...row, role: member.role });
    });
    return c.json(result, 201);
  });
  for (const path of [
    "/api/usage",
    "/api/skills/*",
    "/api/blobs/*",
    "/api/stacks/*",
    "/api/imports/*",
  ])
    app.use(path, async (c, next) => {
      const userId = c.get("userId");
      const row = await currentWorkspace(userId);
      if (!row) throw new SkillError(403, "Join a workspace first.");
      c.set("access", { workspaceId: row.id, userId });
      await next();
    });
  for (const route of [
    "/api/imports/github*",
    "/api/imports/zip",
    "/api/imports/stack/:token",
    "/api/stacks/:name/update-from-origin*",
  ])
    app.use(route, async (c, next) => {
      if (c.req.method === "GET") return next();
      const now = Date.now(),
        key = "github-import:" + c.get("userId");
      const expired = sql`${rateLimit.lastRequest} <= ${now - 60000}`;
      const [row] = await db
        .insert(rateLimit)
        .values({ key, count: 1, lastRequest: now })
        .onConflictDoUpdate({
          target: rateLimit.key,
          set: {
            count: sql`case when ${expired} then 1 else ${rateLimit.count}+1 end`,
            lastRequest: sql`case when ${expired} then ${now} else ${rateLimit.lastRequest} end`,
          },
        })
        .returning();
      if (row.count > 10)
        return c.json({ message: "Try again in a minute." }, 429);
      await next();
    });
  app.on(["GET", "POST"], "/api/imports/stack/:token", async (c) => {
    const a = c.get("access");
    return db.transaction(
      async (tx) => {
        await lockWorkspace(tx, a.workspaceId);
        const source = await linkedStack(tx, c.req.param("token"));
        const names = source.members.map((m) => m.name);
        const policy = await access(tx, a);
        const collisions = await tx
          .select({
            name: skill.name,
            state: skill.state,
            visible: sql<boolean>`${policy.scope}`,
          })
          .from(skill)
          .where(
            and(
              eq(skill.workspaceId, a.workspaceId),
              inArray(skill.name, names),
            ),
          );
        const taken = collisions.map((s) => s.name);
        const local = source.workspaceId === a.workspaceId;
        if (c.req.method === "GET") {
          const policy = await access(tx, a, stack);
          const open =
            local &&
            (
              await tx
                .select({ id: stack.id })
                .from(stack)
                .where(and(eq(stack.id, source.id), policy.scope))
            ).length > 0;
          const selection = c.req.queries("member");
          if (selection) {
            const members = source.members.filter(
              (m) => selection.includes(m.name) && !taken.includes(m.name),
            );
            const { fingerprint, description, summary } = await copyReview(
              tx,
              source,
              members,
            );
            return c.json({
              selection: new URLSearchParams(
                selection.map((name) => ["member", name]),
              ).toString(),
              running: { fingerprint, description, summary },
            });
          }
          return c.json({ taken, open, local, admin: policy.admin });
        }
        if (local) throw new SkillError(403, "Choose a different workspace.");
        const carried = await publicPluginFiles(tx, source.id);
        const filesOnly = !source.members.length && carried.length > 0;
        const input = await body(
          c,
          z.object({
            name: api.skillName,
            allow_code: z.boolean().optional(),
            fingerprint: z.string().optional(),
            names: z.array(api.skillName).min(filesOnly ? 0 : 1),
          }),
        );
        for (const collision of collisions)
          if (collision.visible && input.names.includes(collision.name))
            requireWritable(collision);
        const selected = source.members.filter(
          (m) => input.names.includes(m.name) && !taken.includes(m.name),
        );
        if (!selected.length && !(filesOnly && !input.names.length))
          throw new SkillError(409, "No skills available to add.");
        const created = await createStack(tx, a, {
          name: input.name,
          description: source.description,
        });
        const acceptedSource = await copyReview(tx, source, selected);
        if (acceptedSource.fingerprint) {
          if (!policy.admin || !input.allow_code)
            throw new SkillError(403, "An admin needs to allow this code.");
          if (input.fingerprint !== acceptedSource.fingerprint)
            throw new SkillError(409, "The stack changed. Open it again.");
        }
        await tx
          .update(stack)
          .set({
            acceptedSource,
            ...(acceptedSource.fingerprint
              ? { allowedBy: a.userId, allowedAt: new Date() }
              : {}),
          })
          .where(eq(stack.id, created.id));
        const agents = new Set(
          selected
            .filter((m) => m.kind === "agent")
            .map((m) => "agents/" + m.name + ".md"),
        );
        const servers = selected
          .filter((m) => m.kind === "mcp")
          .map((m) => m.name);
        for (const f of carried) {
          const path = hostPath(f.path);
          if (agents.has(path)) continue;
          let hash = f.hash;
          if (servers.length && (path === ".mcp.json" || path === "mcp.json")) {
            const original = await blobStore(tx).get(hash);
            const config = carriedMcpConfig(original.toString(), servers);
            const bytes = Buffer.from(JSON.stringify(config, null, 2) + "\n");
            hash = digest(bytes);
            await blobStore(tx).put(hash, bytes);
          }
          await tx.insert(stackPluginFile).values({
            stackId: created.id,
            path: f.path,
            modeKnown: f.executable !== undefined,
            executable: f.executable,
            blobHash: hash,
          });
        }
        for (const [position, m] of selected.entries()) {
          const files = await versionFiles(tx, m.id);
          if (m.kind === "mcp") {
            const input = {
              kind: m.kind,
              name: m.name,
              server: serverDocument(files[0].content),
            };
            await saveSkill(tx, a, m.name, {
              kind: "item",
              create: true,
              input,
            });
          } else
            await saveSkill(tx, a, m.name, {
              kind: "files",
              itemKind: m.kind,
              files,
              attachments: await versionAttachments(tx, m.id),
              createOnly: true,
              message: "Copied from " + source.workspace + " / " + source.name,
            });
          const [added] = await tx
            .select({ id: skill.id })
            .from(skill)
            .where(
              and(eq(skill.workspaceId, a.workspaceId), eq(skill.name, m.name)),
            );
          await tx.insert(stackSkill).values({
            stackId: created.id,
            skillId: added.id,
            folder: m.folder,
            position,
          });
        }
        return c.json(
          {
            stack: created.name,
            skipped: input.names.filter(
              (n) => !selected.some((m) => m.name === n),
            ),
          },
          201,
        );
      },
      { isolationLevel: "repeatable read" },
    );
  });
  app.get("/api/stacks/:name/download", async (c) =>
    db.transaction(async (tx) =>
      archive(
        c.req.param("name"),
        await memberBundle(tx, c.get("access"), c.req.param("name")),
      ),
    ),
  );
  app.post("/api/stacks/:name/code-update", async (c) => {
    const a = c.get("access");
    const input = await body(
      c,
      z.object({ accept: z.boolean(), fingerprint: z.string() }),
    );
    const row = await db.transaction(async (tx) => {
      await lockWorkspace(tx, a.workspaceId);
      if (!(await access(tx, a)).admin)
        throw new SkillError(403, "An admin needs to accept it.");
      const [row] = await tx
        .select()
        .from(stack)
        .where(
          and(
            eq(stack.name, c.req.param("name")),
            eq(stack.workspaceId, a.workspaceId),
          ),
        );
      if (!row?.repoId || row.heldFingerprint !== input.fingerprint)
        throw new SkillError(409, "The held update changed.");
      if (!input.accept)
        await tx
          .update(stack)
          .set({
            heldChanges: null,
            heldFingerprint: null,
            declinedFingerprint: input.fingerprint,
          })
          .where(eq(stack.id, row.id));
      return row;
    });
    if (input.accept) {
      const result = await syncRepo(
        db,
        client,
        row.repoId!,
        a.workspaceId,
        undefined,
        false,
        {
          stackId: row.id,
          userId: a.userId,
          fingerprint: input.fingerprint,
        },
      );
      return c.json({ ok: true, message: result.message });
    }
    return c.json({ ok: true });
  });
  app.post("/api/imports/zip", async (c) => {
    const form = await c.req.formData();
    const input = stackInput.partial({ description: true }).parse({
      name: form.get("name"),
      description: form.get("description") ?? undefined,
    });
    const names = z.array(api.skillName).parse(form.getAll("names"));
    const file = form.get("file");
    if (!(file instanceof File))
      throw new SkillError(400, "Choose a zip file.");
    const archive = await zipArchive(
      new Uint8Array(await file.arrayBuffer()),
      input.name,
    );
    return c.json(
      (
        await importArchive(
          db,
          c.get("access"),
          {
            stack: input,
            allow_code:
              form.get("allow_code") === "true" && !!form.get("fingerprint"),
            fingerprint: z
              .string()
              .optional()
              .parse(form.get("fingerprint") ?? undefined),
            names: names.length ? names : undefined,
          },
          form.get("preview") === "true",
          archive,
        )
      ).web,
    );
  });
  for (const preview of [true, false])
    app.post("/api/imports/github" + (preview ? "/preview" : ""), async (c) => {
      const input = await body(
        c,
        z.object({
          url: z.string(),
          names: preview ? z.array(z.string()).optional() : z.array(z.string()),
          stack: stackInput.optional(),
          allow_code: z.boolean().optional(),
          fingerprint: z.string().optional(),
        }),
      );
      return c.json(
        (await importFromGithub(db, c.get("access"), input, preview, fetcher))
          .web,
      );
    });
  app.post("/api/skills/:name/update-from-origin", async (c) => {
    const name = c.req.param("name"),
      a = c.get("access");
    const { message } = await updateSkillFromSource(db, a, name, fetcher);
    return c.json({ message });
  });
  app.get("/api/blobs/limits", (c) => c.json(blobStore(db).limits));
  app.get("/api/skills", async (c) => {
    c.header("X-Skill-Limits", JSON.stringify(blobStore(db).limits));
    return c.json(
      await listSkills(
        db,
        c.get("access"),
        api.listQuery.parse(c.req.query()).created === "me",
        c.req.query("shared") === "me",
        !!c.get("connector"),
        c.req.query("archived") === "only",
        c.req.query("locked") === "1",
      ),
    );
  });
  for (const method of ["post", "put"] as const)
    app[method]("/api/skills/:name/item", async (c) => {
      const input = await body(c, itemInput);
      if (input.name !== c.req.param("name"))
        throw new SkillError(400, "Item name does not match.");
      return c.json(
        await saveSkill(db, c.get("access"), input.name, {
          kind: "item",
          input,
          create: method === "post",
        }),
        method === "post" ? 201 : 200,
      );
    });
  app.post("/api/skills", async (c) => {
    const input = await body(c, api.createSkill);
    return c.json(
      await saveSkill(db, c.get("access"), input.name, {
        kind: "create",
        input,
      }),
      201,
    );
  });
  function days(value?: string) {
    return Number(z.enum(["7", "30", "90"]).parse(value ?? "30"));
  }
  app.get("/api/usage", async (c) =>
    c.json(
      await db.transaction(
        (tx) => usageReport(tx, c.get("access"), days(c.req.query("window"))),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    ),
  );
  function streamedJson(value: unknown) {
    return new Response(new Blob([JSON.stringify(value)]).stream(), {
      headers: { "Content-Type": "application/json" },
    });
  }
  app.get("/api/skills/:name", async (c) =>
    streamedJson(
      api.skillDetail.parse(
        await readSkill(
          db,
          c.get("access"),
          c.req.param("name"),
          !!c.get("connector"),
          days(c.req.query("window")),
        ),
      ),
    ),
  );
  app.post("/api/blobs/prepare", async (c) => {
    const refs = await body(c, z.array(api.blobRef).max(fileLimits.files));
    await db.transaction(sweepUploads);
    await verifyUploads(
      db,
      c.get("access"),
      refs.map((f) => f.hash),
    );
    return c.json(
      await db.transaction((tx) => prepareUploads(tx, c.get("access"), refs)),
    );
  });
  app.put("/api/blobs/:hash", async (c) => {
    if (env.S3_ENDPOINT)
      throw new SkillError(
        400,
        "Prepare files and upload to the returned URL.",
      );
    const limits = blobStore(db).limits;
    if (Number(c.req.header("Content-Length")) > limits.attachment)
      throw new SkillError(413, limitMessage("attachment", limits));
    const bytes = Buffer.from(await c.req.arrayBuffer());
    await db.transaction((tx) =>
      receiveUpload(tx, c.get("access"), c.req.param("hash"), bytes),
    );
    return c.body(null, 204);
  });
  app.get("/api/skills/:name/attachments/:hash", async (c) =>
    attachmentDownload(
      c.req.query("version")
        ? (
            await db.transaction(async (tx) => {
              const p = await skillPermission(
                tx,
                c.get("access"),
                c.req.param("name"),
                skill,
                !!c.get("connector"),
                c.req.query("locked") === "1",
              );
              return historyVersion(
                tx,
                p.id,
                api.versionRef.parse(c.req.query("version")),
              );
            })
          ).attachments
        : (
            await readSkill(
              db,
              c.get("access"),
              c.req.param("name"),
              c.get("connector") ? true : "download",
            )
          ).attachments,
      c.req.param("hash"),
    ),
  );
  app.put("/api/skills/:name/files", async (c) => {
    const input = await body(
      c,
      z.object({
        files: z.array(z.union([api.file, api.attachment])),
        attachments: z.array(api.attachment).optional(),
        message: api.agentSave.shape.message,
        bump: api.bump.optional(),
        base: z.number().int().positive().optional(),
        createOnly: z.boolean().optional(),
      }),
    );
    const name = c.req.param("name");
    const refs = [
      ...input.files.filter((f) => "hash" in f),
      ...(input.attachments ?? []),
    ];
    await verifyUploads(
      db,
      c.get("access"),
      refs.map((f) => f.hash),
    );
    return db.transaction(async (tx) => {
      const a = c.get("access");
      await lockWorkspace(tx, a.workspaceId);
      const files = await resolveText(tx, input.files, a);
      const { notes } = importedMetadata(files, name);
      const saved = await saveSkill(tx, c.get("access"), name, {
        kind: "files",
        ...input,
        manifest: true,
        files,
      });
      await consumeUploads(
        tx,
        a,
        refs.map((f) => f.hash),
      );
      return c.json({
        ...api.summary.parse(saved),
        notes,
        modes: [...saved.files, ...saved.attachments].map(
          ({ path, executable }) => ({ path, executable }),
        ),
      });
    });
  });
  app.put("/api/skills/:name", async (c) =>
    streamedJson(
      await saveSkill(db, c.get("access"), c.req.param("name"), {
        kind: "update",
        input: await body(c, api.updateSkill),
      }),
    ),
  );
  for (const resource of [skill, stack]) {
    const grant = resource === skill ? skillGrant : stackGrant;
    const key = grant === skillGrant ? skillGrant.skillId : stackGrant.stackId;
    const base = resource === skill ? "/api/skills/:name" : "/api/stacks/:name";
    const pendingKey =
      resource === skill ? pendingShare.skillId : pendingShare.stackId;
    app.post(base + "/invite-share", async (c) => {
      const a = c.get("access");
      const input = await body(c, z.object({ email }));
      const result = await deliver(
        db,
        sender,
        a.userId,
        async () => ({ emails: [input.email] }),
        undefined,
        async (tx, inviteId, workspaceId) => {
          const permission = await skillPermission(
            tx,
            { userId: a.userId, workspaceId },
            c.req.param("name")!,
            resource,
          );
          const { id, level } = permission;
          requireEdit(level, permission);
          await tx
            .insert(pendingShare)
            .values({
              inviteId,
              ...(resource === skill ? { skillId: id } : { stackId: id }),
              level: "use",
              sharedBy: a.userId,
            })
            .onConflictDoNothing();
        },
      );
      return c.json({ unsent: result.unsent });
    });
    app.patch(base + "/pending/:inviteId", async (c) => {
      const a = c.get("access");
      return c.json(
        await db.transaction(async (tx) => {
          await lockWorkspace(tx, a.workspaceId);
          const permission = await skillPermission(
            tx,
            a,
            c.req.param("name")!,
            resource,
          );
          const { id, level } = permission;
          requireEdit(level, permission);
          const input = await body(
            c,
            z.object({ level: api.level.nullable() }),
          );
          const target = and(
            eq(pendingKey, id),
            eq(pendingShare.inviteId, c.req.param("inviteId")!),
          );
          await checkGrantLevels(tx, resource, id, input.level === "edit");
          if (input.level)
            await tx
              .update(pendingShare)
              .set({ level: input.level })
              .where(target);
          else await tx.delete(pendingShare).where(target);
          return null;
        }),
      );
    });
    app.on(
      ["GET", "PUT"],
      resource === skill
        ? "/api/skills/:name/access"
        : "/api/stacks/:name/access",
      async (c) =>
        c.json(
          await db.transaction(async (tx) => {
            const a = c.get("access");
            await lockWorkspace(tx, a.workspaceId);
            const permission = await skillPermission(
              tx,
              a,
              c.req.param("name"),
              resource,
            );
            const { id, level, canDelete, canChangeAccess } = permission;
            const { people, teams } = await directory(tx, a.workspaceId);
            const [ws] = await tx
              .select()
              .from(workspace)
              .where(eq(workspace.id, a.workspaceId));
            const subjects = [
              {
                kind: "workspace",
                id: ws.id,
                name: ws.name,
                detail: "Workspace · " + peopleCount(people.length),
              },
              ...teams.map((t) => ({
                kind: "team",
                id: t.id,
                name: t.name,
                detail: "Team · " + peopleCount(t.members.length),
              })),
              ...people.map((p) => ({
                kind: "user",
                id: p.id,
                name: p.name,
                detail: p.email,
              })),
            ];
            if (c.req.method === "PUT") {
              requireEdit(level, permission);
              const { grants } = await body(c, api.replaceGrants);
              await checkGrantLevels(
                tx,
                resource,
                id,
                grants.some((g) => g.level === "edit"),
              );
              const rows = grants.map((g) => {
                const subjectId = g.id ?? (g.kind === "workspace" ? ws.id : "");
                if (
                  !subjects.some((s) => s.kind === g.kind && s.id === subjectId)
                )
                  throw new SkillError(
                    400,
                    "Choose a subject in this workspace.",
                  );
                return { kind: g.kind, subjectId, level: g.level };
              });
              if (
                new Set(rows.map((g) => g.kind + ":" + g.subjectId)).size !==
                rows.length
              )
                throw new SkillError(400, "Choose each subject once.");
              const prior =
                grant === stackGrant
                  ? await tx
                      .select()
                      .from(stackGrant)
                      .where(eq(stackGrant.stackId, id))
                  : [];
              await tx.delete(grant).where(eq(key, id));
              if (rows.length) {
                if (grant === skillGrant)
                  await tx
                    .insert(skillGrant)
                    .values(rows.map((r) => ({ ...r, skillId: id })));
                else
                  await tx.insert(stackGrant).values(
                    rows.map((r) => {
                      const previous = prior.find(
                        (g) => g.kind === r.kind && g.subjectId === r.subjectId,
                      );
                      return {
                        ...r,
                        stackId: id,
                        sharedBy: previous ? previous.sharedBy : a.userId,
                      };
                    }),
                  );
              }
            }
            const grants = (
              await tx.select().from(grant).where(eq(key, id))
            ).map((g) => ({
              ...subjects.find(
                (s) => s.kind === g.kind && s.id === g.subjectId,
              )!,
              level: g.level,
            }));
            const pending = await tx
              .select({
                id: invite.id,
                name: invite.email,
                level: pendingShare.level,
              })
              .from(pendingShare)
              .innerJoin(invite, eq(invite.id, pendingShare.inviteId))
              .where(and(eq(pendingKey, id), gt(invite.expiresAt, new Date())));
            const updatedPermission =
              c.req.method === "PUT"
                ? await skillPermission(
                    tx,
                    a,
                    c.req.param("name"),
                    resource,
                  ).catch((e: unknown) => {
                    if (e instanceof SkillError && e.status === 404)
                      return null;
                    throw e;
                  })
                : { level, canChangeAccess, canDelete };
            return updatedPermission
              ? api.skillAccess.parse({
                  ...updatedPermission,
                  publicLinks:
                    ws.publicLinks &&
                    (!permission.kind || permission.kind === "skill"),
                  grants: [
                    ...grants,
                    ...pending.map((p) => ({
                      ...p,
                      kind: "user",
                      pending: true,
                      detail: "Invite sent. Gets access when they join.",
                    })),
                  ],
                  ...(ws.publicLinks
                    ? (
                        await tx
                          .select({
                            link: permission.canChangeAccess
                              ? resource.link
                              : sql<
                                  true | null
                                >`case when ${resource.link} is not null then true end`,
                          })
                          .from(resource)
                          .where(eq(resource.id, id))
                      )[0]
                    : {}),
                })
              : null;
          }),
        ),
    );
  }
  app.put("/api/skills/:name/state", async (c) => {
    const input = await body(
      c,
      z.discriminatedUnion("state", [
        z.object({ state: z.enum(["active", "archived"]) }).strict(),
        z
          .object({
            state: z.literal("deprecated"),
            reason: z
              .string()
              .regex(/^[^\r\n\u2028\u2029]*$/u)
              .trim()
              .min(1)
              .max(200),
            replacement: api.skillName.optional(),
          })
          .strict(),
      ]),
    );
    const a = c.get("access"),
      name = c.req.param("name");
    const targets: string[] = [];
    const saved = await db.transaction(async (tx) => {
      await lockWorkspace(tx, a.workspaceId);
      const p = await skillPermission(tx, a, name);
      requireEdit(p.level, input.state === "active" ? undefined : p);
      if (input.state === "archived") {
        const [row] = await tx.select().from(skill).where(eq(skill.id, p.id));
        await requireLocal(tx, p.id, !(row.treeSha === "" && row.repoConflict));
      }
      let replacementId: string | null = null;
      if (input.state === "deprecated" && input.replacement) {
        const replacement = await skillPermission(tx, a, input.replacement);
        const [row] = await tx
          .select()
          .from(skill)
          .where(eq(skill.id, replacement.id));
        if (row.kind !== p.kind)
          throw new SkillError(400, "Choose a replacement of the same kind.");
        if (row.id === p.id || row.state === "archived")
          throw new SkillError(
            400,
            "Choose another skill that is not archived.",
          );
        replacementId = row.id;
      }
      await tx
        .update(skill)
        .set({
          state:
            input.state === "active" && p.state === "archived"
              ? sql`case when ${skill.reason} is null then 'active' else 'deprecated' end`
              : input.state,
          ...(input.state === "deprecated"
            ? { reason: input.reason, replacementId }
            : input.state === "active" && p.state !== "archived"
              ? { reason: null, replacementId: null }
              : {}),
          stateChangedBy: a.userId,
          stateChangedAt: new Date(),
        })
        .where(eq(skill.id, p.id));
      if ((input.state === "archived") !== (p.state === "archived")) {
        if (env.GITHUB_APP_ID) {
          const repos = await tx
            .select({ id: stackRepo.id })
            .from(stackRepo)
            .innerJoin(stackSkill, eq(stackSkill.stackId, stackRepo.stackId))
            .where(
              and(
                eq(stackSkill.skillId, p.id),
                sql`${stackRepo.marketplaceId} is null`,
              ),
            );
          targets.push(...repos.map((r) => r.id));
        }
        await tx
          .update(githubRepo)
          .set({ dirty: true })
          .where(
            sql`${githubRepo.id} = (select ${skill.repoId} from ${skill} where ${skill.id}=${p.id})`,
          );
      }
      await tx
        .update(marketplace)
        .set({ dirty: true })
        .where(eq(marketplace.workspaceId, a.workspaceId));
      return readSkill(tx, a, name, false, 30);
    });
    if (targets.length)
      waitUntil(
        Promise.all(
          targets.map((id) => deliveries.deliver(db, client, id)),
        ).then(() => {}),
      );
    return c.json(saved);
  });
  app.delete("/api/skills/:name", async (c) => {
    const a = c.get("access");
    await db.transaction(async (tx) => {
      await lockWorkspace(tx, a.workspaceId);
      const p = await skillPermission(tx, a, c.req.param("name"));
      await deleteResource(tx, skill, p);
    });
    return c.body(null, 204);
  });

  app.get("/api/skills/:name/download", async (c) =>
    download(
      await readSkill(
        db,
        c.get("access"),
        c.req.param("name"),
        c.get("connector") ? true : "download",
      ),
    ),
  );
  app.get("/api/skills/:name/versions", async (c) =>
    c.json(await history(db, c.get("access"), c.req.param("name"))),
  );
  app.get("/api/skills/:name/versions/:number", async (c) =>
    streamedJson(
      await db.transaction(
        async (tx) => {
          const { id, state, level } = await skillPermission(
            tx,
            c.get("access"),
            c.req.param("name"),
            skill,
            !!c.get("connector"),
            c.req.query("locked") === "1",
          );
          return {
            state,
            ...(await historyVersion(
              tx,
              id,
              api.versionRef.parse(c.req.param("number")),
              c.req.query("metadata") === "1",
              !!c.get("connector") || level !== "edit",
            )),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    ),
  );
  app.post("/api/skills/:name/restore", async (c) =>
    streamedJson(
      await saveSkill(db, c.get("access"), c.req.param("name"), {
        kind: "restore",
        ...(await body(c, z.object({ version: api.versionRef }))),
      }),
    ),
  );
  for (const resource of [skill, stack])
    app.put(
      resource === skill ? "/api/skills/:name/link" : "/api/stacks/:name/link",
      async (c) => {
        const a = c.get("access"),
          { enabled } = await body(c, z.object({ enabled: z.boolean() }));
        return c.json(
          await setPublicLink(db, a, c.req.param("name"), enabled, resource),
        );
      },
    );
  app.get("/api/stacks", async (c) =>
    c.json(await listStacks(db, c.get("access"))),
  );
  app.post("/api/stacks", async (c) => {
    const input = await body(c, stackInput),
      a = c.get("access");
    return c.json(
      await db.transaction(async (tx) => {
        await lockWorkspace(tx, a.workspaceId);
        const { name, description } = await createStack(tx, a, input);
        return {
          name,
          description,
          level: "edit",
          canDelete: true,
          skills: [],
        };
      }),
      201,
    );
  });
  for (const preview of [true, false])
    app.post(
      "/api/stacks/:name/update-from-origin" + (preview ? "/preview" : ""),
      async (c) => {
        const a = c.get("access"),
          name = c.req.param("name")!;
        const input = preview
          ? undefined
          : await body(
              c,
              z.object({
                allow_code: z.boolean().optional(),
                fingerprint: z.string().optional(),
                sha: z.string(),
                add: z.array(z.string()),
                update: z.array(z.string()),
                remove: z.array(z.string()),
                decline: z.array(z.string()).optional(),
              }),
            );
        return c.json(
          (await updateStackFromSource(db, a, name, input, preview, fetcher))
            .web,
        );
      },
    );
  app.get("/api/stacks/:name/plugin-file", (c) =>
    db.transaction(async (tx) =>
      pluginFile(
        tx,
        (await skillPermission(tx, c.get("access"), c.req.param("name"), stack))
          .id,
        c.req.query("path"),
        c.req.query("download") === "1",
      ),
    ),
  );
  app.put("/api/stacks/:name/state", async (c) => {
    const a = c.get("access"),
      { on } = await body(c, z.object({ on: z.boolean() }));
    return c.json(await setStackOn(db, a, c.req.param("name"), on));
  });
  app.get("/api/stacks/:name/members", async (c) =>
    c.json(
      await db.transaction(async (tx) => {
        const p = await skillPermission(
          tx,
          c.get("access"),
          c.req.param("name"),
          stack,
        );
        const names = (await stackMembers(tx, p.id)).map((s) => s.name);
        const visible = await skillSummaries(
          tx,
          c.get("access"),
          false,
          false,
          names,
          c.get("connector") ? true : "catalog",
          undefined,
          "show",
        );
        return {
          names: visible
            .filter((s) => s.state !== "archived")
            .map((s) => s.name),
          archived: visible
            .filter((s) => s.state === "archived")
            .map((s) => s.name),
          skipped: names.length - visible.length,
        };
      }),
    ),
  );
  app.on(["GET", "PUT", "DELETE"], "/api/stacks/:name", async (c) => {
    const a = c.get("access");
    const result = await db.transaction(async (tx) => {
      await lockWorkspace(tx, a.workspaceId);
      const p = await skillPermission(tx, a, c.req.param("name"), stack);
      if (c.req.method === "GET")
        await tx
          .insert(stackState)
          .values({ stackId: p.id, userId: a.userId })
          .onConflictDoNothing();
      if (c.req.method !== "GET") await localStack(tx, p.id);
      if (c.req.method === "DELETE") {
        await deleteResource(tx, stack, p);
        return null;
      }
      if (c.req.method === "PUT") {
        requireEdit(p.level);
        const { description, skills } = await body(
          c,
          z.object({
            description: api.description.optional(),
            skills: z.array(api.skillName).optional(),
          }),
        );
        await replaceStack(tx, a, p.id, description, skills);
      }
      return stackDetail(tx, a, p);
    });
    return result ? c.json(result) : c.body(null, 204);
  });
  return app;
}
