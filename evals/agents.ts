import { spawn, execFileSync } from "node:child_process";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
export type Agent = "claude" | "codex";
export type Trace = {
  toolCalls: {
    name: string;
    input: Record<string, unknown>;
    isError: boolean;
  }[];
  finalText: string;
};
export class AgentFailure extends Error {
  constructor(
    message: string,
    readonly trace: Trace,
  ) {
    super(message);
  }
}
export function parseTrace(
  agent: Agent,
  output: string,
  failure?: string,
): Trace {
  const trace: Trace = { toolCalls: [], finalText: "" },
    ids = new Map<string, Trace["toolCalls"][number]>();
  function call(
    id: string,
    name: string,
    input: Record<string, unknown>,
    isError = false,
  ) {
    const entry = { name: name.replace(/^mcp__nimbase__/, ""), input, isError };
    const previous = ids.get(id);
    if (previous) {
      Object.assign(previous, entry);
      return;
    }
    ids.set(id, entry);
    trace.toolCalls.push(entry);
  }
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    let e;
    try {
      e = JSON.parse(line);
    } catch (error) {
      if (failure) continue;
      throw error;
    }
    if (agent === "claude") {
      for (const b of e.message?.content ?? []) {
        if (b.type === "tool_use") call(b.id, b.name, b.input);
        if (b.type === "tool_result" && ids.has(b.tool_use_id))
          ids.get(b.tool_use_id)!.isError = !!b.is_error;
      }
      if (e.type === "result") {
        if (e.is_error)
          throw new AgentFailure(
            failure ?? (e.result || "Claude run failed"),
            trace,
          );
        trace.finalText = e.result ?? "";
      }
    } else if (e.type === "item.completed" || e.type === "item.started") {
      const i = e.item;
      if (i.type === "mcp_tool_call")
        call(
          i.id,
          i.server === "nimbase" ? i.tool : i.server + "." + i.tool,
          i.arguments,
          !!(i.error || i.result?.isError || i.status === "failed"),
        );
      if (i.type === "command_execution")
        call(
          i.id,
          "Bash",
          { command: i.command },
          i.exit_code != null && i.exit_code !== 0,
        );
      if (i.type === "agent_message") trace.finalText = i.text;
    } else if (e.type === "turn.failed")
      throw new AgentFailure(
        failure ?? (e.error?.message || "Codex turn failed"),
        trace,
      );
  }
  if (failure) throw new AgentFailure(failure, trace);
  return trace;
}
export class AgentUnavailable extends Error {}
export function preflight(agent: Agent) {
  try {
    execFileSync(
      agent,
      agent === "claude" ? ["auth", "status"] : ["login", "status"],
      { stdio: "ignore", timeout: 15000 },
    );
  } catch (e) {
    throw new AgentUnavailable(
      agent +
        ((e as NodeJS.ErrnoException).code === "ENOENT"
          ? " binary is missing"
          : " is not signed in or its login status could not be read"),
      { cause: e },
    );
  }
}
export function claudeProject(home: string, directory: string) {
  const name = directory.replace(/[/.]/g, "-");
  return name.includes("nimbase-eval-")
    ? join(home, ".claude/projects", name)
    : undefined;
}
export function codexConfig(laptop: string, url: string) {
  return (
    "allow_login_shell = false\n[sandbox_workspace_write]\nwritable_roots = " +
    JSON.stringify([laptop]) +
    "\nnetwork_access = true\n[mcp_servers.nimbase]\nurl = " +
    JSON.stringify(url) +
    '\nbearer_token_env_var = "NIMBASE_EVAL_TOKEN"\ndefault_tools_approval_mode = "approve"\n'
  );
}
export function claudePermissions() {
  return [
    "--allowedTools",
    "mcp__nimbase",
    "Read",
    "Write",
    "Edit",
    "Glob",
    "Grep",
    "Bash(npx:*)",
    "Bash(nimbase:*)",
    "Bash(tar:*)",
    "Bash(curl:*)",
    "Bash(echo:*)",
    "--disallowedTools",
    ...[".claude", ".agents", ".codex", ".cursor", ".nimbase"].flatMap(
      (folder) => [`Read(~/${folder}/**)`, `Edit(~/${folder}/**)`],
    ),
  ];
}
export async function runAgent(
  agent: Agent,
  dir: string,
  home: string,
  url: string,
  token: string,
  prompt: string,
  laptop: string,
  bin: string,
) {
  const project =
    agent === "claude"
      ? claudeProject(homedir(), await realpath(dir))
      : undefined;
  let args: string[];
  const env = { ...process.env, PATH: bin + ":" + process.env.PATH };
  if (agent === "claude") {
    Object.assign(env, { CLAUDE_ENV_FILE: join(bin, "shell-env") });
    args = [
      "-p",
      prompt,
      "--model",
      "claude-sonnet-5-5",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({
        mcpServers: {
          nimbase: {
            type: "http",
            url,
            headers: { Authorization: "Bearer " + token },
          },
        },
      }),
      "--setting-sources",
      "",
      "--no-session-persistence",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "dontAsk",
      ...claudePermissions(),
    ];
  } else {
    const config = join(home, ".codex");
    await mkdir(config, { recursive: true });
    await symlink(
      join(homedir(), ".codex/auth.json"),
      join(config, "auth.json"),
    );
    await writeFile(join(config, "config.toml"), codexConfig(laptop, url));
    Object.assign(env, {
      HOME: home,
      CODEX_HOME: config,
      NIMBASE_EVAL_TOKEN: token,
    });
    args = [
      "-a",
      "never",
      "exec",
      "-m",
      "gpt-6.1-sol",
      "--json",
      "--ephemeral",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "-C",
      dir,
      prompt,
    ];
  }
  return new Promise<Trace>((resolve, reject) => {
    const child = spawn(agent, args, {
      env,
      cwd: dir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "",
      expired = false;
    const timer = setTimeout(() => {
      expired = true;
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    }, 300000);
    child.stdout.setEncoding("utf8").on("data", (s) => (stdout += s));
    child.stderr.setEncoding("utf8").on("data", (s) => (stderr += s));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      const failure = expired
        ? "Agent exceeded five minutes"
        : code !== 0
          ? agent +
            " exited " +
            code +
            ": " +
            stderr.slice(-500).replaceAll(token, "[redacted]")
          : undefined;
      try {
        resolve(parseTrace(agent, stdout, failure));
      } catch (error) {
        reject(error);
      }
    });
  }).finally(async () => {
    if (project) await rm(project, { recursive: true, force: true });
  });
}
