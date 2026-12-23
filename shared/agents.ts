export const agentOptions = [
  {
    name: "Claude Code",
    description: "Opens in your terminal",
    group: "coding",
  },
  { name: "Codex", description: "Opens in the Codex app", group: "coding" },
  { name: "Cursor", description: "Installs in Cursor", group: "coding" },
  {
    name: "VS Code",
    description: "Connect Copilot in VS Code",
    group: "coding",
  },
  { name: "Claude", description: "Web, desktop and mobile", group: "chat" },
  { name: "ChatGPT", description: "Connect in your browser", group: "chat" },
  { name: "Other agent", description: "Any MCP client", group: "chat" },
] as const;

export type Agent = (typeof agentOptions)[number]["name"];

export function matchesAgent(name: string, agent: Agent): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (agent === "Other agent")
    return !agentOptions.some(
      ({ name: option }) =>
        option !== "Other agent" && matchesAgent(name, option),
    );
  if (agent === "VS Code") return /vscode|copilot/.test(normalized);
  if (agent === "Claude" && normalized.startsWith("claudecode")) return false;
  return normalized.startsWith(agent.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

export function isChatApp(name: string) {
  return matchesAgent(name, "Claude") || matchesAgent(name, "ChatGPT");
}
