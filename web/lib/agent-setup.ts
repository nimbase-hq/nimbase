import type { Agent } from "../../shared/agents.js";
export { agentOptions, matchesAgent, type Agent } from "../../shared/agents.js";

export function setupPrompt(origin: string, agent?: Agent) {
  const address = origin + "/mcp";
  const command =
    agent === "Claude Code"
      ? `Use claude mcp add --scope user --transport http nimbase ${address}, then help me run /mcp to sign in.`
      : agent === "Codex"
        ? `Use codex mcp add nimbase --url ${address}, then codex mcp login nimbase.`
        : `Add ${address} as a streamable HTTP MCP server named nimbase.`;
  const preview = "run npx -y nimbase@latest import --dry-run";
  const checkLaptop =
    origin === "https://skills.nimbase.ai"
      ? `${preview}. If told to sign in, run npx -y nimbase@latest login and retry.`
      : `run npx -y nimbase@latest login --url ${origin} first. Tell me to check my browser and wait for my approval, then ${preview}.`;
  return `Connect yourself to Nimbase so you can use my skills on a real task.\n\nCheck your existing Nimbase connection first; preserve all other configuration. ${command} Start OAuth sign-in and give me the approval link if needed. Never ask me to paste a token.\n\nAfter connecting, read get_guide with topic onboarding. Finish any task I already gave you first. If you can run commands on my laptop, ${checkLaptop} If it finds skills, give the count in one or two lines and ask once whether to bring them in privately. Only on a yes, replace --dry-run with --yes (add --only <names> for a subset) and report the result. On a no or zero skills, move on. Call find_skills, ask what I want to work on if needed, and load a relevant skill with use_skill. If no skill fits, help me choose existing instructions or an example. Do not upload, save skills, or share anything without my agreement. Tell me which skill you loaded, then help with my task.\n\nSetup and recovery: ${origin}/setup.md`;
}

export function promptLink(agent: "Claude Code" | "Codex", prompt: string) {
  return (
    (agent === "Codex" ? "codex://new?prompt=" : "claude-cli://open?q=") +
    encodeURIComponent(prompt)
  );
}

export function agentLink(agent: Agent, origin: string) {
  const address = origin + "/mcp";
  switch (agent) {
    case "Claude Code":
    case "Codex":
      return promptLink(agent, setupPrompt(origin, agent));
    case "Cursor":
      return (
        "cursor://anysphere.cursor-deeplink/mcp/install?name=nimbase&config=" +
        encodeURIComponent(btoa(JSON.stringify({ url: address })))
      );
    case "VS Code":
      return (
        "vscode:mcp/install?" +
        encodeURIComponent(
          JSON.stringify({ name: "nimbase", type: "http", url: address }),
        )
      );
    case "Claude":
      return (
        "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Nimbase&connectorUrl=" +
        encodeURIComponent(address)
      );
    case "ChatGPT":
      return "https://chatgpt.com/plugins";
    case "Other agent":
      return undefined;
  }
}

export const importPrompt =
  "Bring the skills on this laptop into Nimbase. Read get_guide topic onboarding and follow its import step. Show me what you find and import only what I confirm.";
