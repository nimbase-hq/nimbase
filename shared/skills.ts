import { scanReport } from "./security.js";
import { z } from "zod";
export const skillName = z
  .string("Add a name.")
  .min(1, "Add a name.")
  .max(64, "Keep the name within 64 characters.")
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "Use lowercase letters, digits and single hyphens in the name.",
  );
export const description = z
  .string("Add a description.")
  .min(1, "Add a description.")
  .max(1024, "Keep the description within 1024 characters.");
const singleLine = /^[^\r\n\u2028\u2029]*$/u;
export const need = z.strictObject({
  name: z
    .string("Give each need a name.")
    .trim()
    .min(1, "Give each need a name.")
    .max(64, "Keep each need name within 64 characters."),
  description: z
    .string()
    .max(200, "Keep each need description within 200 characters.")
    .regex(singleLine, "Use one line for each need description.")
    .optional(),
  mcp: z
    .string()
    .max(300, "Keep each MCP server within 300 characters.")
    .optional(),
  cli: z
    .string()
    .max(100, "Keep each command within 100 characters.")
    .regex(singleLine, "Use one line for each command.")
    .optional(),
});
export const requiredPlugin = z.object({
  name: z.string(),
  stack: z.string().optional(),
});
export const stackNeed = need
  .omit({ description: true })
  .extend({ usedBy: z.array(skillName) });
export const needs = z
  .array(need)
  .max(20, "List at most 20 needs.")
  .refine(
    (items) =>
      new Set(items.map((item) => item.name.toLowerCase())).size ===
      items.length,
    "Give each need a unique name.",
  );
export const blobRef = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
});
export const attachment = blobRef.extend({
  executable: z.boolean().optional(),
  path: z.string(),
});
export type Attachment = z.infer<typeof attachment>;
export const file = z.object({
  executable: z.boolean().optional(),
  path: z.string(),
  content: z.string(),
});
export const bump = z.enum(["patch", "minor", "major"]);
export const versionRef = z
  .preprocess(
    (value) =>
      typeof value === "number" && Number.isSafeInteger(value)
        ? String(value)
        : value,
    z
      .string()
      .regex(/^v?(?:[1-9]\d*|(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/),
  )
  .meta({ type: "string" });
export function nextVersion(
  latest?: string,
  change: z.infer<typeof bump> = "patch",
) {
  if (!latest) return "0.1.0";
  const [major, minor, patch] = latest.split(".").map(BigInt);
  if (change === "major") return `${major + 1n}.0.0`;
  if (change === "minor") return `${major}.${minor + 1n}.0`;
  return `${major}.${minor}.${patch + 1n}`;
}
export const createSkill = z.object({
  bump: bump.optional(),
  name: skillName,
  description,
  instructions: z.string(),
  files: z.array(file).optional(),
});
export const updateSkill = createSkill
  .pick({ description: true, instructions: true, bump: true })
  .extend({ message: z.string().optional() });
export const listQuery = z.object({
  created: z.literal("me").optional(),
  shared: z.literal("me").optional(),
});
export const repoProblems = z.array(
  z.object({ folder: z.string(), reason: z.string() }),
);
export const repoSyncReport = z.object({
  problems: repoProblems,
  warnings: z.array(z.string()),
});
export const retirementState = z.enum(["active", "deprecated", "archived"]);
export type Retirement = {
  state?: string;
  replacement?: string | null;
  reason?: string | null;
};
export function retirementNote(s: Retirement, full = false) {
  if (s.state === "archived") return "Archived.";
  if (s.state !== "deprecated") return "";
  const use = s.replacement ? "Use " + s.replacement + " instead." : "";
  return (
    "Deprecated · " +
    (full ? [s.reason, use].filter(Boolean).join(" ") : use || s.reason)
  );
}
export const itemKind = z.enum(["skill", "agent", "mcp"]);
export const kindNames = {
  skill: "skill",
  agent: "subagent",
  mcp: "MCP server",
} as const;
export function kindCount(kind: keyof typeof kindNames, count: number) {
  return count + " " + kindNames[kind] + (count === 1 ? "" : "s");
}
export function itemGroups<T extends { kind?: keyof typeof kindNames }>(
  rows: T[],
) {
  return itemKind.options
    .map((kind) => ({
      kind,
      label: { skill: "Skills", agent: "Subagents", mcp: "MCP servers" }[kind],
      items: rows.filter((s) => (s.kind ?? "skill") === kind),
    }))
    .filter((g) => g.items.length);
}
export const summary = z.object({
  kind: itemKind.optional(),
  state: retirementState.optional(),
  reason: z.string().nullable().optional(),
  replacement: z.string().nullable().optional(),
  stateChangedBy: z.string().nullable().optional(),
  stateChangedAt: z.string().nullable().optional(),
  uses: z.number().optional(),
  lastUsed: z.string().nullable().optional(),
  stacks: z.array(z.string()).optional(),
  sharedWithMe: z.boolean().optional(),
  offStack: z.string().nullable().optional(),
  reachesAgents: z.boolean().optional(),
  source: z
    .object({
      writeBack: z.boolean().optional(),
      canArchive: z.boolean().optional(),
      needsReview: z.boolean().optional(),
      prUrl: z.string().nullable().optional(),
      fullName: z.string(),
      branch: z.string(),
      folder: z.string(),
      url: z.url(),
    })
    .optional(),
  access: z.enum(["use", "edit"]).optional(),
  createdByMe: z.boolean().optional(),
  sharedWith: z
    .object({
      workspace: z.boolean(),
      link: z.boolean(),
      teams: z.number(),
      people: z.number(),
    })
    .optional(),
  name: skillName,
  description,
  version: z.number().int().positive(),
  semver: z.string(),
  createdAt: z.iso.datetime(),
  authorName: z.string(),
  authorAgent: z.string().nullable(),
});
export const skillList = z.array(summary);
const breakdown = z.array(z.object({ name: z.string(), uses: z.number() }));
export const usage = z.object({
  total: z.number(),
  lastUsed: z.string().nullable(),
  byAgent: breakdown,
  byPerson: breakdown.optional(),
});
export const workspaceUsage = usage.extend({
  skillsUsed: z.number(),
  visibleSkills: z.number(),
  people: z.number().optional(),
  days: z.array(z.object({ day: z.string(), uses: z.number() })),
  topSkills: skillList,
  unused: skillList,
});
export const skillDetail = summary.extend({
  scan: scanReport.optional(),
  needs,
  usage: usage.optional(),
  origin: z
    .object({ url: z.url(), repo: z.string(), sha: z.string() })
    .optional(),
  instructions: z.string(),
  message: z.string(),
  files: z.array(file),
  attachments: z.array(attachment).optional(),
});
export const named = z.object({
  name: z.string("Add a name.").trim().min(1, "Add a name."),
});
export const createWorkspace = named.extend({ name: named.shape.name.max(60) });
export const workspace = named.extend({
  joinDomain: z.string().nullable().optional(),
  publicLinks: z.boolean().optional(),
  id: z.string(),
  role: z.enum(["admin", "member"]),
});
export const people = z.array(
  z.object({
    id: z.string().optional(),
    teams: z.array(z.string()).optional(),
    name: z.string(),
    email: z.email(),
    role: workspace.shape.role,
  }),
);
export const session = z.object({
  githubEnabled: z.boolean().optional(),
  legal: z.object({ terms: z.url(), privacy: z.url() }).nullable(),
  user: z
    .object({ id: z.string(), name: z.string(), email: z.email() })
    .nullable(),
  workspace: workspace.nullable(),
  offer: named.extend({ id: z.string() }).nullable().optional(),
  emailLink: z.enum(["email", "log"]),
  devSignIn: z.boolean(),
  providers: z.array(z.enum(["github", "google"])),
});
export const errorResponse = z.object({ message: z.string() });

export const agentSave = createSkill.extend({
  needs: needs.optional(),
  delete_files: z.array(z.string()).optional(),
  message: z
    .string()
    .trim()
    .min(1)
    .regex(/^[^\r\n\u2028\u2029\0]+$/u, "Use a one-line version message."),
});
export const agents = z.array(
  z.object({ name: z.string(), lastUsedAt: z.iso.datetime() }),
);
export const importProgress = z.object({
  found: z.int().nonnegative().max(2147483647),
  total: z.int().nonnegative().max(2147483647),
  imported: z.int().nonnegative().max(2147483647),
  skipped: z.int().nonnegative().max(2147483647),
  current: skillName.nullish(),
  folders: z
    .array(
      z.enum([
        "~/.agents/skills",
        "~/.claude/skills",
        "~/.codex/skills",
        "~/.cursor/skills",
      ]),
    )
    .max(4),
  done: z.boolean(),
});
export const onboardingStatus = z.object({
  import: importProgress
    .extend({ current: skillName.nullable(), updatedAt: z.iso.datetime() })
    .nullable(),
  connected: z.boolean(),
  agents: z.array(z.string()),
});
export const consentDetails = z.object({ name: z.string(), host: z.string() });
export const level = z.enum(["use", "edit"]);
export const subject = z.enum(["user", "team", "workspace"]);
export const replaceGrants = z.object({
  grants: z.array(
    z.object({ kind: subject, id: z.string().optional(), level }),
  ),
});
export const changeTeam = named
  .partial()
  .extend({ memberIds: z.array(z.string()).optional() });
export const teams = z.array(
  named.extend({
    id: z.string(),
    members: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
);
export const invites = z.object({
  email: z.boolean(),
  invites: z.array(
    z.object({
      id: z.string(),
      email: z.email(),
      token: z.string(),
      expiresAt: z.iso.datetime(),
    }),
  ),
});
export const inviteResult = invites.extend({ unsent: z.array(z.string()) });
export const invitePreview = z.object({ workspace: z.string() });
export const skillAccess = z.object({
  publicLinks: z.boolean().optional(),
  link: z
    .union([z.string(), z.literal(true)])
    .nullable()
    .optional(),
  level,
  canChangeAccess: z.boolean(),
  canDelete: z.boolean(),
  grants: z.array(
    z.object({
      kind: subject,
      id: z.string(),
      name: z.string(),
      detail: z.string(),
      pending: z.literal(true).optional(),
      level,
    }),
  ),
});
export const connectionChoice = z.object({
  folder: z.string(),
  name: skillName,
  grants: z.array(
    z.object({
      kind: z.enum(["workspace", "user", "team"]),
      subjectId: z.string(),
    }),
  ),
});
export const connectionPreview = z.object({
  kind: z.enum(["Plugin", "Marketplace", "Folder of skills", "Skill"]),
  sha: z.string(),
  groups: z.array(
    z.object({
      folder: z.string(),
      name: z.string(),
      description: z.string(),
      version: z.string().optional(),
      folders: z.array(z.string()),
      runsCode: z.boolean().optional(),
    }),
  ),
});
const deliveryStatus = z.enum(["conflict", "open", "behind", "current"]);
const deliveryRepo = z.object({
  leftOut: z.number().optional(),
  id: z.string(),
  fullName: z.string(),
  folder: z.string(),
  status: deliveryStatus,
  pr: z.object({ number: z.number(), url: z.string() }).nullable(),
});
export const stackRepos = z.object({
  repos: z.array(
    deliveryRepo.extend({
      status: z.enum([...deliveryStatus.options, "failed"]),
      problem: z.string().optional(),
      skills: z.number(),
      edits: z.number(),
    }),
  ),
});
export const stackRepoDetail = deliveryRepo.extend({
  skills: z.array(
    z.object({
      name: z.string(),
      base: z.number().nullable(),
      baseSemver: z.string().nullable(),
      latestSemver: z.string(),
      latest: z.number(),
      status: z.enum([...deliveryStatus.options, "edited"]),
      patch: z.string().optional(),
    }),
  ),
});
export const availableRepos = z.object({
  repos: z.array(
    z.object({
      installationId: z.string(),
      repoId: z.string(),
      fullName: z.string(),
      added: z.boolean(),
    }),
  ),
});

export const runningGroups = z.array(
  z.object({
    label: z.string(),
    paths: z.array(z.string()),
    count: z.number().optional(),
  }),
);

export function heldNotice(groups?: { label: string }[]) {
  return groups?.length && groups.every((g) => g.label === "Other files")
    ? "Update held. This stack runs code, so an admin reviews its updates."
    : "Update held. It changes what runs on people's computers.";
}
