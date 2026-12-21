import { ProjectError } from "./project.js";
import { readFile } from "node:fs/promises";

type Property = {
  type?: string;
  default?: unknown;
  description?: string;
  items?: { type?: string };
};
export type ConnectorCommand = {
  name: string;
  summary: string;
  flags: Record<string, Property>;
  arguments: never[];
  json: boolean;
  exits: number[];
};
type Tool = {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, Property>; required?: string[] };
};
const dashed = (name: string) => name.replaceAll("_", "-");
function kind(property: Property) {
  return property.type === "array"
    ? (property.items?.type ?? "unknown") + "[]"
    : (property.type ?? "unknown");
}
async function value(raw: string) {
  if (raw.startsWith("@@")) return raw.slice(1);
  return raw.startsWith("@") ? readFile(raw.slice(1), "utf8") : raw;
}
async function argumentsFor(tool: Tool, args: string[]) {
  const properties = tool.inputSchema.properties ?? {};
  const required = tool.inputSchema.required ?? [];
  const help = [
    tool.description,
    ...Object.entries(properties).map(
      ([key, p]) =>
        `--${dashed(key)}  ${kind(p)}  ${required.includes(key) ? "required" : "optional"}  ${p.description ?? ""}${["string", "number", "integer", "boolean", "string[]"].includes(kind(p)) ? "" : " (use --json)"}`,
    ),
    "--json  object  optional  Supply the whole input.",
  ].join("\n");
  if (args.length === 1 && args[0] === "--help") return help;
  const flags: Record<string, unknown> = Object.create(null);
  let base: Record<string, unknown> = {};
  function fail(message: string): never {
    throw new ProjectError("usage", message + "\n" + help);
  }
  for (let i = 0; i < args.length; i++) {
    const match = /^--([^=]+)(?:=([\s\S]*))?$/.exec(args[i]);
    if (!match) fail("Unknown flag: " + args[i]);
    const [, flag, inline] = match;
    const key = flag.replaceAll("-", "_");
    const property = Object.hasOwn(properties, key)
      ? properties[key]
      : undefined;
    if (!property && key !== "json") fail("Unknown flag: --" + flag);
    if (property?.type === "boolean") {
      if (inline !== undefined && inline !== "false" && inline !== "true")
        fail("Invalid boolean for --" + flag);
      flags[key] = inline !== "false";
      continue;
    }
    const raw = inline ?? args[++i];
    if (raw === undefined || (inline === undefined && raw.startsWith("--")))
      fail("Missing value for --" + flag);
    if (key === "json") {
      const source = await value(raw);
      let parsed: unknown;
      try {
        parsed = JSON.parse(source);
      } catch (e) {
        throw new ProjectError(
          "usage",
          e instanceof Error ? e.message : String(e),
        );
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        fail("Expected an object for --json.");
      base = { ...parsed };
    } else if (property?.type === "string") flags[key] = await value(raw);
    else if (property?.type === "number" || property?.type === "integer") {
      const n = Number(raw);
      if (
        !raw.trim() ||
        !Number.isFinite(n) ||
        (property.type === "integer" && !Number.isSafeInteger(n))
      )
        fail("Invalid " + property.type + " for --" + flag);
      flags[key] = n;
    } else if (property && kind(property) === "string[]") {
      const previous = flags[key];
      flags[key] = [
        ...(Array.isArray(previous) ? previous : []),
        await value(raw),
      ];
    } else fail("Supply --" + flag + " through --json.");
  }
  const input = { ...base, ...flags };
  for (const key of required)
    if (!Object.hasOwn(input, key))
      fail("Missing required flag: --" + dashed(key));
  return input;
}

export async function connector(
  command: string,
  args: string[],
  request: (path: string, init: RequestInit) => Promise<unknown>,
  write: (s: string) => void,
  success?: (data: unknown) => number,
  map?: (tools: ConnectorCommand[]) => number,
) {
  async function rpc<T>(method: string, params: unknown): Promise<T> {
    const data = (await request("/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })) as { result: T; error?: { message: string } };
    if (data.error)
      throw new ProjectError(
        data.error.message === "Sign in to Nimbase." ? "auth" : "error",
        data.error.message,
      );
    return data.result;
  }
  const { tools } = await rpc<{ tools: Tool[] }>("tools/list", {});
  if (command === "commands") {
    if (map || success) {
      const entries = tools.map((t): ConnectorCommand => ({
        name: dashed(t.name),
        summary: t.description.split("\n")[0],
        arguments: [],
        flags: {
          help: { type: "boolean", default: false },
          json: {
            type: "boolean | object",
            default: false,
            description:
              "Use alone for machine output or supply an input object.",
          },
          ...Object.fromEntries(
            Object.entries(t.inputSchema.properties ?? {}).map(([k, p]) => [
              dashed(k),
              {
                default: null,
                ...p,
                required: t.inputSchema.required?.includes(k) ?? false,
              },
            ]),
          ),
        },
        json: true,
        exits: [0, 1],
      }));
      return map ? map(entries) : success!(entries);
    }
    for (const tool of tools)
      write(dashed(tool.name) + "  " + tool.description);
    return 0;
  }
  const tool = tools.find((t) => t.name === command.replaceAll("-", "_"));
  if (!tool)
    throw new ProjectError(
      "usage",
      "Unknown command: " + command + ". Run nimbase commands.",
    );
  const input = await argumentsFor(tool, args);
  if (typeof input === "string") {
    write(input);
    return 0;
  }
  const result = await rpc<{
    structuredContent?: Record<string, unknown>;
    content: { text: string }[];
    isError?: boolean;
    _meta?: { status?: number };
  }>("tools/call", { name: tool.name, arguments: input });
  const text = result.content.map((c) => c.text).join("\n");
  if (result.isError) {
    const code =
      result._meta?.status === 404 ||
      /^(?:Skill|Stack|Team|File|Version|Attachment|Member or team) not found\.(?: Call [^\n]+\.)?$/.test(
        text,
      ) ||
      /^Skill [\w-]+ not found\. Call find_skills to choose a skill\.$/.test(
        text,
      )
        ? "not_found"
        : /^[\w-]+ is archived\.(?: Restore it first\.)?$/.test(text)
          ? "archived"
          : text === "Sign in to Nimbase."
            ? "auth"
            : "error";
    throw new ProjectError(code, text);
  }
  if (success) return success({ ...result.structuredContent, text });
  write(text);
  return 0;
}
