import * as fs from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { stat } from "./files.js";

const command = "npx -y nimbase@latest sync --quiet";
const agents = [
  ["Claude Code", ".claude", "settings.json"],
  ["Codex", ".codex", "hooks.json"],
  ["Cursor", ".cursor", "hooks.json"],
] as const;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function entries(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(object))
    throw new Error("Unexpected hook list");
  return value;
}

export async function autoSync(home: string, action: "on" | "off" | "status") {
  const lines: string[] = [],
    active: string[] = [];
  for (const [agent, dir, file] of agents) {
    if (!(await stat(join(home, dir)))?.isDirectory()) continue;
    const path = join(home, dir, file),
      cursor = agent === "Cursor";
    try {
      const info = await stat(path);
      if (info && !info.isFile()) throw new Error("Expected a regular file");
      const config: unknown = info
        ? JSON.parse(await fs.readFile(path, "utf8"))
        : {};
      if (
        !object(config) ||
        (cursor && "version" in config && config.version !== 1)
      )
        throw new Error("Unexpected configuration");
      const hooks = "hooks" in config ? config.hooks : {};
      if (!object(hooks)) throw new Error("Unexpected hooks section");
      for (const list of Object.values(hooks)) {
        for (const group of entries(list)) {
          if (
            !cursor &&
            "matcher" in group &&
            typeof group.matcher !== "string"
          )
            throw new Error("Unexpected hook matcher");
          for (const h of cursor ? [group] : entries(group.hooks)) {
            const type = cursor && !("type" in h) ? "command" : h.type;
            if (
              typeof type !== "string" ||
              (type === "command" && typeof h.command !== "string")
            )
              throw new Error("Unexpected hook handler");
          }
        }
      }
      const event = cursor ? "sessionStart" : "SessionStart";
      const groups = entries(event in hooks ? hooks[event] : []);
      let found = false;
      const next = groups.filter((group) => {
        const handlers = cursor ? [group] : entries(group.hooks);
        const kept = handlers.filter((h) => h.command !== command);
        if (kept.length === handlers.length) return true;
        found = true;
        if (action !== "off") return true;
        if (cursor) return false;
        group.hooks = kept;
        return kept.length > 0;
      });
      if (action !== "status" && found !== (action === "on")) {
        if (action === "on")
          next.push(
            cursor
              ? { command }
              : {
                  matcher: "startup|resume",
                  hooks: [{ type: "command", command, async: true }],
                },
          );
        if (next.length) hooks[event] = next;
        else delete hooks[event];
        if (
          Object.keys(hooks).length ||
          (agent !== "Claude Code" &&
            Object.keys(config).every(
              (key) => key === "hooks" || (cursor && key === "version"),
            ))
        )
          config.hooks = hooks;
        else delete config.hooks;
        if (cursor && action === "on") config.version = 1;
        const temp = path + "." + randomUUID();
        try {
          await fs.writeFile(temp, JSON.stringify(config, null, 2) + "\n", {
            flag: "wx",
            mode: 0o600,
          });
          if (info) await fs.chmod(temp, info.mode & 0o7777);
          await fs.rename(temp, path);
        } finally {
          await fs.rm(temp, { force: true });
        }
      }
      if (action === "on" || (action === "status" && found)) active.push(agent);
      lines.push(action + "   " + agent + "   ~/" + dir + "/" + file);
      if (agent === "Codex" && action === "on" && !found)
        lines.push("Review the new hook once with /hooks in Codex.");
    } catch (e) {
      if (!(e instanceof Error) || "code" in e) throw e;
      lines.push("skipped   " + agent + "   " + e.message);
    }
  }
  return { lines, active };
}
