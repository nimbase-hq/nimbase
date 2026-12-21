import { z } from "zod";
import { parse } from "yaml";
import { description, skillName, bump } from "./skills.js";
import { editDocument, header } from "./skill-document.js";
import { safeMcpUrl, safeMcpArgs } from "./repo-shape.js";

export function commandWords(value: string) {
  const tokens = value.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/gu) ?? [];
  return tokens.map((token) =>
    token.replace(/'([^']*)'|"([^"]*)"/gu, (_, a, b) => a ?? b),
  );
}
const line = z
  .string("Use a single line of text.")
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Use a single line of text.");
const secretMessage = "List the secret's name under Secrets it needs instead.";
const secrets = z
  .array(
    z.strictObject(
      {
        name: z
          .string("Give the secret a name.")
          .regex(
            /^[A-Z][A-Z0-9_]{0,63}$/,
            "Use capital letters, digits and underscores for a secret name.",
          )
          .refine(
            (name) =>
              !/^(?:(?:PATH|HOME|SHELL|USER|NODE_OPTIONS|PYTHONPATH)$|(?:DY)?LD_)/.test(
                name,
              ),
            "Choose a name that does not control the process environment.",
          ),
        hint: line.max(120, "Keep the hint to 120 characters.").optional(),
      },
      "Give each secret a name and an optional hint.",
    ),
    "List the secrets the server needs.",
  )
  .max(20, "List up to 20 secrets.")
  .refine(
    (rows) => new Set(rows.map((row) => row.name)).size === rows.length,
    "List each secret name once.",
  );
const transport = z
  .strictObject(
    {
      description,
      secrets,
      url: z
        .string("Give a web address.")
        .refine((value) => {
          if (!URL.canParse(value) || /[\s#]/u.test(value)) return false;
          const url = new URL(value);
          return (
            safeMcpUrl(value, true) === value &&
            (url.protocol === "https:" ||
              (url.protocol === "http:" &&
                ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
          );
        }, "Use HTTPS or a loopback address without spaces, credentials or a fragment, and list secret names under Secrets it needs.")
        .optional(),
      command: line
        .max(500, "Keep the command to 500 characters.")
        .superRefine((value, ctx) => {
          const words = commandWords(value);
          let message;
          if (!words[0] || !/^(?:[^'"]|'[^']*'|"[^"]*")*$/u.test(value))
            message = "Give a command with matching quotes.";
          else if (words.some((word) => /^(?:--header(?:=|$)|-H)/u.test(word)))
            message =
              "Configure headers in the agent and list secret names under Secrets it needs.";
          else if (
            /^[A-Za-z_][A-Za-z0-9_]*=/.test(
              words[words[0].split("/").at(-1) === "env" ? 1 : 0] ?? "",
            ) ||
            words.some(
              (word) =>
                /^-p(?:=|$)/.test(word) ||
                (URL.canParse(word) && safeMcpUrl(word, true) !== word),
            ) ||
            safeMcpArgs(words).some((word, i) => word !== words[i])
          )
            message = secretMessage;
          if (message) ctx.addIssue({ code: "custom", message });
        })
        .optional(),
    },
    "Give a web address or a command.",
  )
  .transform(({ description, secrets, url, command }, ctx) => {
    if (url !== undefined && command === undefined)
      return { description, secrets, url };
    if (command !== undefined && url === undefined)
      return { description, secrets, command };
    ctx.addIssue({
      code: "custom",
      message: "Give a web address or a command, not both.",
    });
    return z.NEVER;
  });
const metadata = z.strictObject({
  name: skillName,
  description,
  tools: line.optional(),
  model: line.optional(),
});
export const itemInput = z.discriminatedUnion("kind", [
  metadata.extend({
    kind: z.literal("agent"),
    instructions: z.string("Give instructions as text."),
    message: z.string().optional(),
    bump: bump.optional(),
  }),
  z.strictObject({
    kind: z.literal("mcp"),
    name: skillName,
    server: transport,
    message: z.string().optional(),
    bump: bump.optional(),
  }),
]);
export function itemFile(input: z.infer<typeof itemInput>, previous = "") {
  if (input.kind === "mcp")
    return {
      path: "server.json",
      content: JSON.stringify(input.server, null, 2) + "\n",
    };
  return {
    path: "AGENT.md",
    content: editDocument(
      previous,
      input.name,
      input.description,
      input.instructions,
      { tools: input.tools, model: input.model },
    ),
  };
}
export function agentMetadata(content: string) {
  const fields = parse(header.exec(content)?.[1] ?? "");
  for (const key of ["tools", "model"])
    if (
      Array.isArray(fields?.[key]) &&
      fields[key].every((v: unknown) => typeof v === "string")
    )
      fields[key] = fields[key].join(", ");
  return metadata.strip().parse(fields);
}
export function serverDocument(content: string) {
  return transport.parse(JSON.parse(content));
}

export function serverConfig(
  server: ReturnType<typeof serverDocument>,
  standard = false,
  placeholder?: string,
) {
  if (server.url !== undefined)
    return { type: standard ? "streamable-http" : "http", url: server.url };
  const [command, ...args] = commandWords(server.command);
  return {
    ...(standard && { type: "stdio" }),
    command,
    args,
    env: Object.fromEntries(
      server.secrets.map(({ name }) => [
        name,
        placeholder ?? "${" + name + "}",
      ]),
    ),
  };
}
