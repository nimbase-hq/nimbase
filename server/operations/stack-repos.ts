import {
  marketplaceState,
  chooseMarketplace,
  refreshMarketplace,
} from "../marketplace.js";
import { memberContext } from "../people.js";
import { z } from "zod";
import { skillName } from "../../shared/skills.js";
import { env } from "../env.js";
import { github } from "../github.js";
import { SkillError } from "../skills.js";
import * as delivery from "../stack-repos.js";
import { operation, type Context, type Operation } from "./define.js";

const stack = skillName.describe("The stack's name.");
const marketplace = z
  .boolean()
  .optional()
  .describe(
    "Manage the workspace marketplace. Omit stack except to inspect or resolve a skill edit.",
  );
const repo = z
  .string()
  .regex(/^[^/\s]+\/[^/\s]+$/)
  .describe("The full repo name, such as brackenmoor/ledger-api.");
async function context({ db, fetcher, access }: Context, stack?: string) {
  if (!env.GITHUB_APP_ID)
    throw new SkillError(
      409,
      "GitHub is not set up on this server. Ask the server admin to configure the GitHub App, then connect GitHub in the web app.",
    );
  return {
    client: github(fetcher ?? fetch),
    a: stack
      ? await delivery.deliveryAccess(db, access.userId, stack)
      : {
          ...(await db.transaction((tx) =>
            memberContext(tx, access.userId, true),
          )),
          stackId: "",
          stackName: "",
        },
  };
}
function repoOperation<S extends z.ZodObject>(
  entry: Omit<Operation<S>, "run" | "admin"> & {
    run(
      ctx: Context & Awaited<ReturnType<typeof context>>,
      input: z.output<S>,
    ): Promise<string>;
  },
) {
  return operation({
    ...entry,
    admin: true,
    async run(ctx, input) {
      const parsed = input as z.output<S> & { stack: string };
      try {
        return await entry.run(
          { ...ctx, ...(await context(ctx, parsed.stack)) },
          input,
        );
      } catch (error) {
        if (error instanceof SkillError) {
          if (error.status === 404)
            throw new SkillError(
              404,
              error.message +
                " Check the names with list_stacks and list_stack_repos.",
            );
          throw error;
        }
        throw new SkillError(
          409,
          "Could not complete the repo request. Check GitHub access in the web app and retry.",
        );
      }
    },
  });
}
const statuses: Record<string, string> = {
  current: "up to date",
  behind: "update ready",
  open: "update open",
  edited: "edited here",
  conflict:
    "needs a look (the update and the repo's edit change the same lines; resolve it in the pull request)",
  failed: "needs a look",
};
type Summary = Awaited<ReturnType<typeof delivery.listRepos>>[number] & {
  problem?: string;
};
function summary(rows: Summary[]) {
  return (
    rows
      .map((r) =>
        [
          r.fullName,
          r.folder,
          r.skills + " skills",
          r.edits + " edits kept",
          r.leftOut && r.leftOut + " left out",
          statuses[r.status],
          r.pr?.url,
          r.problem && r.problem + " Check GitHub access and retry.",
        ]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n") ||
    "No repos yet. Call list_stack_repos with available to find repos."
  );
}
function detail(r: Awaited<ReturnType<typeof delivery.repoDetail>>) {
  return [
    r.fullName + " · " + statuses[r.status],
    r.pr?.url,
    ...r.skills.map((s) =>
      [
        s.name,
        "base " + (s.baseSemver ? "v" + s.baseSemver : "none"),
        "latest v" + s.latestSemver,
        statuses[s.status],
        s.patch,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  ]
    .filter(Boolean)
    .join("\n");
}
export const repoOperations = [
  repoOperation({
    name: "list_stack_repos",
    title: "List stack repos",
    effect: "read",
    description:
      "See where a stack is used. Choose a repo to inspect its skills and edits, or include available repos.",
    input: z.object({
      stack: stack.optional(),
      marketplace,
      repo: repo.optional(),
      available: z.boolean().optional(),
    }),
    run: async ({ db, a, client }, { repo, available, marketplace }) => {
      if (marketplace && !repo) {
        const m = await marketplaceState(db, a.workspaceId);
        return [
          m.fullName,
          m.error ?? m.status,
          m.prUrl,
          ...m.reviews.map((r) => r.stack + "/" + r.skill + " · needs review"),
          available
            ? (await delivery.availableRepos(db, client, a))
                .map((r) => r.fullName)
                .join(", ")
            : null,
          m.reviews.length
            ? "Call resolve_repo_edit with marketplace=true, repo=" +
              m.fullName +
              ", the listed stack and skill names, and action use_everywhere or use_shared."
            : m.prUrl
              ? "Review the pull request in GitHub."
              : "Use add_stack_to_repos with marketplace to choose a repo.",
        ]
          .filter(Boolean)
          .join(" · ");
      }
      if (!a.stackId)
        throw new SkillError(400, "Choose a stack or marketplace.");
      const result = repo
        ? detail(
            await delivery.repoDetail(
              db,
              client,
              await delivery.targetRepo(db, a.stackId, repo, true, marketplace),
              true,
            ),
          )
        : summary(await delivery.listRepos(db, a.stackId));
      const reachable = available
        ? (await delivery.availableRepos(db, client, a)).filter((r) => !r.added)
        : [];
      return [
        result,
        ...(available
          ? [
              "Available: " +
                (reachable.map((r) => r.fullName).join(", ") ||
                  "none. Check GitHub access in the web app."),
            ]
          : []),
        "Use update_stack_repos to send updates or resolve_repo_edit to settle an edit.",
      ].join("\n");
    },
  }),
  repoOperation({
    name: "add_stack_to_repos",
    title: "Add a stack to repos",
    effect: "write",
    description:
      "Send the stack's skills to repos through pull requests. Existing edits are kept.",
    input: z.object({
      stack: stack.optional(),
      marketplace,
      repos: z.array(repo).min(1),
      folder: delivery.addInput.shape.folder,
    }),
    run: async ({ db, a, client }, { repos, folder, marketplace }) => {
      if (marketplace) {
        if (repos.length !== 1)
          throw new SkillError(400, "Choose one marketplace repo.");
        const m = await chooseMarketplace(db, client, a.workspaceId, repos[0]);
        return [
          m.fullName + " · " + (m.error ?? m.status),
          m.prUrl,
          "Merge the pull request, then connect your platform.",
          ...m.connections.map(
            (c) => c.platform + " · " + c.instruction + " " + c.docs,
          ),
        ]
          .filter(Boolean)
          .join("\n");
      }
      if (!a.stackId) throw new SkillError(400, "Choose a stack.");
      const available = await delivery.availableRepos(db, client, a, true);
      const targets = available.filter((r) => repos.includes(r.fullName));
      const missing = repos
        .filter((n) => !targets.some((r) => r.fullName === n))
        .map(
          (n) =>
            n +
            " · Repo unavailable. Check its name and GitHub access in the web app.",
        );
      const added = await delivery.addRepos(db, client, a, {
        repos: targets.map(({ installationId, repoId }) => ({
          installationId,
          repoId,
        })),
        folder,
      });
      const rows = added.repos.filter((r) =>
        targets.some((t) => t.fullName === r.fullName || t.repoId === r.id),
      );
      return [
        ...(rows.length ? [summary(rows)] : []),
        ...missing,
        ...(rows.some((r) => r.pr)
          ? ["Review the pull requests and merge them in GitHub."]
          : ["Call list_stack_repos to inspect the repos."]),
      ].join("\n");
    },
  }),
  repoOperation({
    name: "update_stack_repos",
    title: "Update stack repos",
    effect: "write",
    description:
      "Open or refresh pull requests for this stack. Pass remove to stop updating named repos and leave their files in place.",
    input: z.object({
      stack: stack.optional(),
      marketplace,
      remove: z.array(repo).min(1).optional(),
    }),
    run: async ({ db, a, client }, { remove, marketplace }) => {
      if (marketplace) {
        const m = await marketplaceState(db, a.workspaceId);
        if (remove) {
          if (remove.length !== 1 || remove[0] !== m.fullName)
            throw new SkillError(
              400,
              "Pass the current marketplace repo to remove it.",
            );
          await chooseMarketplace(db, client, a.workspaceId, null);
          return "Marketplace turned off. Use add_stack_to_repos to set it up again.";
        }
        await refreshMarketplace(db, client, a.workspaceId, true);
        return (
          (await marketplaceState(db, a.workspaceId)).error ??
          "Marketplace checked. Use list_stack_repos to inspect it."
        );
      }
      if (!a.stackId) throw new SkillError(400, "Choose a stack.");
      if (remove) {
        const targets = await Promise.all(
          remove.map((n) => delivery.targetRepo(db, a.stackId, n, true)),
        );
        for (const r of targets) await delivery.removeRepo(db, client, a, r.id);
        return (
          "Stopped updating " +
          remove.join(", ") +
          ". Their files stay in place. Call list_stack_repos to see remaining repos."
        );
      }
      const { repos } = await delivery.updateRepos(db, client, a);
      if (!repos.length) return summary(repos);
      const closing = repos.some((r) => r.pr)
        ? "Review open pull requests and merge them in GitHub."
        : repos.every((r) => r.status === "current")
          ? "Every repo is up to date."
          : "Check the repo statuses above and retry.";
      return summary(repos) + "\n" + closing;
    },
  }),
  repoOperation({
    name: "resolve_repo_edit",
    title: "Settle a repo edit",
    effect: "replace",
    description:
      "Save a repo edit to the shared skill or send the shared version to the repo through a pull request.",
    input: z.object({
      stack,
      marketplace,
      repo,
      skill: skillName,
      action: z.enum(["use_everywhere", "use_shared"]),
    }),
    run: async ({ db, a, client }, { repo, skill, action, marketplace }) => {
      const result = await delivery.resolveEdit(
        db,
        client,
        a,
        await delivery.targetRepo(db, a.stackId, repo, true, marketplace),
        skill,
        action === "use_everywhere" ? "promote" : "reset",
      );
      return (
        detail(result) +
        "\n" +
        (action === "use_everywhere"
          ? "Call update_stack_repos to send the shared version to other repos."
          : result.pr
            ? "Review the pull request and merge it in GitHub."
            : "The repo is up to date.")
      );
    },
  }),
];
