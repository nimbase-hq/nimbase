export function setupGuide(origin: string) {
  const address = origin + "/mcp";
  return `# Connect Nimbase and start your first task

Nimbase keeps reusable agent skills for people and teams. Configure it once, then find relevant skills and load their current instructions as you work. Follow the person's request and existing repository rules throughout setup.

## Connect the current agent

Check your existing configuration first. Reuse a Nimbase connection to ${address}; do not overwrite unrelated servers or silently switch a connection to another workspace or server. Use your client's supported configuration mechanism. Do not run another coding agent to configure the one you are in.

Remote MCP address: ${address}
Transport: streamable HTTP. Authentication: OAuth in the browser. Never request tokens in chat.

- Claude Code: run claude mcp add --scope user --transport http nimbase ${address} if missing, then ask the person to run /mcp, select nimbase and sign in.
- Codex: run codex mcp add nimbase --url ${address} if missing, then codex mcp login nimbase. Show the sign-in link if the browser does not open.
- Cursor: add an HTTP server named nimbase with this URL through its MCP settings. Preserve existing settings.
- VS Code: use its MCP installation action or merge a nimbase entry with type http and this URL into the client's supported MCP configuration. Do not replace the entire file.
- AI chat and other clients: add a custom remote MCP connection with this address, then sign in. Some clients need a new conversation or a restart to expose newly connected tools; say so rather than repeating installation.

The person approves access in their browser. New users can name a workspace on the approval screen or join an offered team. Finish authentication before claiming the connection works.

## Teach future sessions

The Nimbase plugin bundles the connection and a team-skills bootstrap skill. Its official source and client-specific installation instructions are at https://github.com/nimbase-hq/nimbase/tree/main/plugins/nimbase. Check what this client supports before installing, and avoid adding a duplicate MCP connection. For a self-hosted server, keep the URL above instead of the hosted URL bundled with that plugin.

If the client does not support plugins, offer to add this short instruction to its supported persistent instructions, preserving the person's existing content:

Before a task, use Nimbase find_skills to check for relevant skills. Load a match with use_skill and follow it, subject to the person's request. Name the skill and version once. Before saving or sharing, read get_guide and change only what the person asked for. If the connection fails, explain how to reconnect and keep the task context.

Do not silently rewrite project instructions. Installing MCP alone does not prove that every future session will automatically discover skills.

## Reach a useful result

1. Call get_guide with topic onboarding, then get_workspace and find_skills. Confirm the workspace from the actual response. For a self-hosted server, run npx -y nimbase@latest login --url ${origin} before the laptop preview. Tell the person to check their browser and wait for them to approve sign-in. With shell access on the person's laptop, follow the onboarding guide to run npx -y nimbase@latest import --dry-run and offer a private import once, after any task they arrived with. Upload, save or share only with their agreement. After import, offer automatic session-start sync once and enable it only with their agreement.
2. Continue the person's task if it is already known. Otherwise ask what they want to work on. Load a relevant skill with use_skill and apply it to that real task; briefly name the skill and version returned.
3. If no relevant skill exists, offer to use instructions the person chooses from their current project, or call get_guide with topic example-pr-description to try a clearly labelled example. Do not scan or upload unrelated files. Do not save the example or project instructions without the person's request or agreement.
4. If they want to keep the result as a skill, read writing-skills and save it privately by default. Ask about sharing only when their intended audience is unclear. Workspace admins can access workspace skills.
5. Distinguish a successful connection, a skill loaded, and a completed task. The web app can observe skill loads; it cannot verify the quality or completion of the work you do in the agent.

## Recovery

On expired sign-in, use the client's reconnect flow, preserve the task and retry the failed read after authentication. For missing access, explain which skill or workspace is unavailable; do not change permissions or create a replacement without authorization. If Nimbase remains unavailable, say what could not be loaded and continue only with the context actually available.
`;
}
