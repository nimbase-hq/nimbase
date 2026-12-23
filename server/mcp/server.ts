import { isChatApp } from "../../shared/agents.js";
import { commandOnlySkills } from "../stacks.js";
import { commandLineNotice, skillDescription } from "../operations/display.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { Database } from "../db/client.js";
import type { Sender } from "../email.js";
import { listSkills, SkillError, type Access } from "../skills.js";
import { operations } from "../operations.js";
import { syncNudge } from "../operations/import-nudge.js";
const opening =
  "Nimbase holds this team's agent skills. Before each task, call find_skills, even for routine work. If a skill fits, call use_skill for its current instructions, follow it and briefly name the returned skill and version. Follow the person's request over a skill. For setup or a first task, call get_guide with topic onboarding. Before changing anything in Nimbase, call get_guide. Save or share only when requested or agreed; keep the task going if Nimbase is unavailable.";
export async function handleMcp(
  request: Request,
  db: Database["client"],
  access: (Access & { role: string }) | null,
  agent: string,
  origin: string,
  secret: string,
  sender: Sender | null,
  fetcher: typeof fetch = fetch,
) {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const message: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  let listing = "";
  if (
    access &&
    z.object({ method: z.literal("initialize") }).safeParse(message).success
  ) {
    const all = await listSkills(db, access, false, false, "catalog");
    const skills = all.filter((s) => s.reachesAgents);
    const commands = isChatApp(agent)
      ? await commandOnlySkills(db, access, skills)
      : new Set<string>();
    for (const line of await syncNudge(db, access, agent, skills))
      listing += "\n\n" + line;
    if (skills.length) listing += "\n\nSkills in this workspace:";
    for (const [index, skill] of skills.entries()) {
      const line = "\n- " + skill.name + ": " + skillDescription(skill);
      if (listing.length + line.length > 1200) {
        listing +=
          "\nAnd " +
          (skills.length - index) +
          " more. Call find_skills to see them.";
        break;
      }
      listing += line;
    }
    const off = [
      ...new Set(all.filter((s) => s.offStack).flatMap((s) => s.stacks ?? [])),
    ].sort();
    const shortOff =
      "\nSome stacks are off for you. Their skills are not listed.";
    if (commands.size) {
      const limit =
        4096 -
        opening.length -
        listing.length -
        1 -
        (off.length ? shortOff.length : 0);
      listing += "\n" + commandLineNotice([...commands].sort(), limit);
    }
    if (off.length) {
      const note =
        "\nStacks that are off for you: " +
        off.join(", ") +
        ". Their skills are not listed. Tell the person if one may fit.";
      listing +=
        opening.length + listing.length + note.length <= 4096 ? note : shortOff;
    }
  }
  const server = new McpServer(
    { name: "Nimbase", version: "1" },
    {
      instructions: opening + listing,
    },
  );
  async function run(action: (a: Access) => Promise<string> | string) {
    try {
      if (!access)
        throw new SkillError(403, "Create a workspace at " + origin + ".");
      return {
        content: [{ type: "text" as const, text: await action(access) }],
      };
    } catch (e) {
      return {
        isError: true,
        ...(e instanceof SkillError ? { _meta: { status: e.status } } : {}),
        content: [
          {
            type: "text" as const,
            text:
              e instanceof SkillError
                ? e.message
                : "The tool could not complete.",
          },
        ],
      };
    }
  }
  const closed = { destructiveHint: false, openWorldHint: false };
  const annotations = { readOnlyHint: true, ...closed };
  const adds = { readOnlyHint: false, ...closed };
  const replaces = { ...adds, destructiveHint: true };
  const effects = { read: annotations, write: adds, replace: replaces };
  for (const op of operations) {
    if (op.admin && access?.role !== "admin") continue;
    server.registerTool(
      op.name,
      {
        title: op.title,
        description: op.description,
        inputSchema: op.input,
        annotations: effects[op.effect],
      },
      (input: Record<string, unknown>) =>
        run((access) =>
          op.run({ db, access, agent, origin, secret, sender, fetcher }, input),
        ),
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
