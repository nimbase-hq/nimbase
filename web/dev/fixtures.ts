export const skills = [
  {
    changed: "You · 1h ago",
    description: "Write release notes in our voice, grouped by area.",
    name: "release-notes",
    shared: "3 people",
    version: "v0.1.4",
  },
  {
    changed: "Hannah's agent · 2h ago",
    description: "Review a pull request the way our team does.",
    name: "code-review",
    shared: "Workspace",
    version: "v0.1.12",
  },
  {
    changed: "Ravi Subramanian · 5h ago",
    description: "Turn an incident channel into a timeline and follow-ups.",
    name: "incident-notes",
    shared: "Platform team",
    version: "v0.1.8",
  },
  {
    changed: "You · Yesterday",
    description:
      "Write the pull request description from the diff and the ticket.",
    name: "pr-description",
    shared: "Workspace",
    version: "v0.1.5",
  },
  {
    changed: "Thuy Pham · Monday",
    description: "Cut, tag and announce a release in the right order.",
    name: "release-checklist",
    shared: "Platform team",
    version: "v0.1.3",
  },
  {
    changed: "Hannah Lindqvist · Last week",
    description: "Answer a new joiner's first-week questions from our docs.",
    name: "onboarding-guide",
    shared: "Workspace",
    version: "v0.1.10",
  },
  {
    changed: "Ravi's agent · 2 weeks ago",
    description: "Name tables, write joins and format queries our way.",
    name: "sql-style",
    shared: "Data team",
    version: "v0.1.2",
  },
  {
    changed: "You · 3 weeks ago",
    description: "Shape error responses the way our public API does.",
    name: "api-errors",
    shared: "Only you",
    version: "v0.1.1",
  },
] as const;
export const people = [
  {
    email: "hannah@brackenmoor.example",
    name: "Hannah Lindqvist",
    role: "Admin",
    teams: "Platform team",
  },
  {
    email: "callum@brackenmoor.example",
    name: "Callum Fraser (you)",
    role: "Admin",
    teams: "Platform team",
  },
  {
    email: "ravi@brackenmoor.example",
    name: "Ravi Subramanian",
    role: "Member",
    teams: "Data team, Platform team",
  },
  {
    email: "thuy@brackenmoor.example",
    name: "Thuy Pham",
    role: "Member",
    teams: "Platform team",
  },
  {
    email: "elena@brackenmoor.example",
    name: "Elena Markovic",
    role: "Member",
    teams: "Design",
  },
  {
    email: "jonas@brackenmoor.example",
    name: "Jonas Albrecht",
    role: "Member",
    teams: "Data team",
  },
  {
    email: "declan@brackenmoor.example",
    name: "Declan O'Rourke",
    role: "Member",
    teams: "",
  },
] as const;
export const versions = [
  {
    meta: "Hannah's agent · 2h ago",
    title: "v0.1.12 · Error handling before style",
  },
  { meta: "You · Yesterday", title: "v0.1.11 · Add the billing rule" },
  { meta: "Ravi's agent · Monday", title: "v0.1.10 · Shorter steps" },
  {
    meta: "Hannah Lindqvist · Last week",
    title: "v0.1.9 · One summary comment",
  },
  { meta: "Thuy Pham · 2 weeks ago", title: "v0.1.8 · Run the tests first" },
  { meta: "You · 3 weeks ago", title: "v0.1.7 · Link the checklist" },
] as const;
export const access = [
  ["Everyone at Brackenmoor", "Can use"],
  ["Platform team", "Can edit"],
  ["Hannah Lindqvist", "Can edit"],
  ["Anyone with the link", "Can use"],
] as const;

const folder = ".claude/skills";
const samples = [
  ["ledger-api", "current"],
  ["web-app", "current"],
  ["mobile-client", "current"],
  ["data-pipelines", "open", 212],
  ["billing-worker", "conflict", 88],
  ["docs-site", "behind"],
] as const;
export const repoList = {
  repos: samples.map(([id, status, number]) => ({
    id,
    fullName: "brackenmoor/" + id,
    status,
    folder,
    skills: 7,
    edits: id === "mobile-client" ? 1 : 0,
    pr: number
      ? {
          number,
          url: "https://github.com/brackenmoor/" + id + "/pull/" + number,
        }
      : null,
  })),
};
export const repoChoices = {
  repos: [...repoList.repos.map((r) => r.id), "asset-worker", "report-api"].map(
    (id, i) => ({
      installationId: "1",
      repoId: String(i + 1),
      fullName: "brackenmoor/" + id,
      added: i < repoList.repos.length,
    }),
  ),
};
export const repoDetail = {
  ...repoList.repos[4],
  skills: [
    ...(
      [
        ["ci-prep", 9],
        ["fix-bug", 4],
        ["code-dedup", 3],
      ] as const
    ).map(([name, base]) => ({
      name,
      base,
      latest: base,
      baseSemver: `0.1.${base - 1}`,
      latestSemver: `0.1.${base - 1}`,
      status: "current" as const,
    })),
    {
      name: "run-tests",
      base: 5,
      baseSemver: "0.1.4",
      latest: 5,
      latestSemver: "0.1.4",
      status: "edited" as const,
      patch:
        "--- SKILL.md\n+++ SKILL.md\n@@ -1,1 +1,3 @@\n Run tests\n+Start the queue emulator first:\n+make emulator-up\n",
    },
    {
      name: "spec-check",
      base: 5,
      baseSemver: "0.1.4",
      latest: 6,
      latestSemver: "0.1.5",
      status: "open" as const,
    },
    {
      name: "submit-pr",
      base: 7,
      baseSemver: "0.1.6",
      latest: 8,
      latestSemver: "0.1.7",
      status: "conflict" as const,
    },
    {
      name: "upgrade-packages",
      base: 2,
      baseSemver: "0.1.1",
      latest: 2,
      latestSemver: "0.1.1",
      status: "current" as const,
    },
  ],
};

export const discoveredSkills = {
  found: 24,
  total: 24,
  imported: 0,
  skipped: 0,
  current: null,
  folders: ["~/.claude/skills", "~/.agents/skills"] as (
    "~/.claude/skills" | "~/.agents/skills"
  )[],
  done: false,
  updatedAt: "2026-01-01T00:00:00Z",
};
