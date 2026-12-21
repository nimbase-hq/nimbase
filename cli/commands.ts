const boolean = { type: "boolean", default: false } as const;
const string = { type: "string", default: null } as const;
const options = {
  version: boolean,
  help: boolean,
  json: boolean,
  yes: boolean,
  force: boolean,
  url: {
    ...string,
    placeholder: "<address>",
    default: "https://skills.nimbase.ai",
  },
  message: {
    ...string,
    short: "m",
    placeholder: "<message>",
    default: "Publish from the CLI",
  },
  bump: { ...string, enum: ["patch", "minor", "major"], default: "patch" },
  quiet: boolean,
  off: boolean,
  "dry-run": boolean,
  only: { ...string, placeholder: "<name,name>" },
  frozen: boolean,
  target: { ...string, placeholder: "<dir>", multiple: true as const },
  agent: { ...string, multiple: true as const, placeholder: "<id>" },
  stack: { ...string, placeholder: "<stack>" },
};
export const compatibilityFlags = {
  yes: options.yes,
  force: options.force,
  url: options.url,
  message: options.message,
};
type Flag = keyof typeof options;
function flagSyntax(flag: Flag) {
  const spec = options[flag];
  const value =
    "enum" in spec
      ? spec.enum.join("|")
      : "placeholder" in spec
        ? spec.placeholder
        : "";
  const token = ["short" in spec ? "-" + spec.short : "--" + flag, value]
    .filter(Boolean)
    .join(" ");
  return flag === "stack"
    ? "| " + token
    : "[" + token + "]" + ("multiple" in spec ? "..." : "");
}
function command(
  name: string,
  summary: string,
  args = "",
  flags: Flag[] = [],
  project = false,
  exits = [0, 1],
) {
  return {
    name,
    summary,
    arguments: args
      ? [
          {
            name: "name",
            type: "string",
            multiple: args.includes("..."),
            required: !args.startsWith("[") && !flags.includes("stack"),
            default: null,
          },
        ]
      : [],
    syntax: [name, args, ...flags.map(flagSyntax)].filter(Boolean).join(" "),
    examples: ["nimbase " + name + (args ? " fern" : "")],
    project,
    json: true,
    exits,
    flags: Object.fromEntries(
      (["json", ...flags] as Flag[]).map((key) => [key, options[key]]),
    ),
  };
}
export const commands = [
  command("login", "Report or establish a sign-in.", "", ["url"]),
  command("logout", "Sign out on this laptop."),
  command("agents", "List detected coding agents."),
  command("status", "Compare local and team skills."),
  command("sync", "Bring local skills up to date.", "", ["yes", "quiet"]),
  command("auto-sync", "Configure automatic sync.", "", ["off"]),
  command("import", "Import local skill folders.", "", [
    "dry-run",
    "yes",
    "only",
  ]),
  command("publish", "Publish a local skill.", "<name>", [
    "message",
    "bump",
    "force",
  ]),
  command("commands", "List connector commands."),
  command(
    "add",
    "Add project skills.",
    "<name>[@<version>]...",
    ["stack", "target", "agent"],
    true,
  ),
  command(
    "install",
    "Install project skills.",
    "",
    ["frozen", "force"],
    true,
    [0, 1, 3],
  ),
  command(
    "update",
    "Advance floating project versions.",
    "[<name>...]",
    ["force"],
    true,
  ),
  command("outdated", "Check project versions.", "", [], true, [0, 1, 3]),
  command("remove", "Remove project skills.", "<name>...", ["force"], true),
];
export const rootOptions = [
  {
    name: "--help",
    summary: "Show usage.",
    arguments: [],
    flags: {},
    json: false,
    exits: [0],
    examples: ["nimbase --help"],
  },
  {
    name: "--version",
    summary: "Show the installed version.",
    arguments: [],
    flags: {},
    json: false,
    exits: [0],
    examples: ["nimbase --version"],
  },
  {
    name: "--map",
    summary: "Show the command tree.",
    arguments: [
      {
        name: "format",
        type: "string",
        enum: ["json"],
        required: false,
        default: null,
      },
    ],
    flags: { help: options.help },
    json: false,
    exits: [0, 1],
    examples: ["nimbase --map json"],
  },
];
export function parserOptions(entry?: (typeof commands)[number]) {
  const keys = [
    "version",
    "help",
    ...Object.keys(compatibilityFlags),
    ...Object.keys(entry?.flags ?? {}),
  ];
  return Object.fromEntries(
    keys.map((key) => {
      const spec = options[key as Flag];
      return [
        key,
        {
          type: spec.type,
          ...("short" in spec ? { short: spec.short } : {}),
          ...("multiple" in spec ? { multiple: true } : {}),
        },
      ];
    }),
  ) as {
    [K in Flag]: Pick<
      (typeof options)[K],
      Extract<keyof (typeof options)[K], "type" | "short" | "multiple">
    >;
  };
}
export const codes = [
  "usage",
  "auth",
  "network",
  "not_found",
  "archived",
  "changed",
  "integrity",
  "edited",
  "busy",
  "error",
] as const;
export const usage =
  "Usage: " +
  commands
    .filter((c) => !c.project)
    .map(
      (c) =>
        "nimbase " + (c.name === "sync" ? "sync [--yes | --quiet]" : c.syntax),
    )
    .join("\n       ") +
  "\n       nimbase <command> [--flag value]\n       nimbase --help | --version" +
  "\nProject commands (commit nimbase.json and nimbase.lock):\n  " +
  commands
    .filter((c) => c.project)
    .map((c) => "nimbase " + c.syntax)
    .join("\n  ") +
  "\n  --json returns {ok:true,data:[{name,version,previous?,action,note?},...]} or {ok:false,error:{code,message}}. Outdated entries contain {name,locked,latest,pinned,action}. Unavailable versions are null. Codes: " +
  codes.join(", ") +
  ". --help and --version always print plain text, including with --json. Exit 3 indicates changes or an unsatisfied frozen install.";

export const machineHelp =
  "\nUse --map [json] for the command tree. sync --quiet --json exits 0 with ok:false when signed out or offline.";
