import { parse } from "yaml";
import type { z } from "zod";
import * as api from "./skills.js";
type File = z.infer<typeof api.file>;
export const needsPath = "nimbase.json";
const codexPath = "agents/openai.yaml";
export const needsPaths = [needsPath, codexPath];

export function codexNeeds(files: File[]): z.infer<typeof api.needs> {
  const file = files.find((f) => f.path === codexPath);
  if (!file) return [];
  try {
    const tools = parse(file.content)?.dependencies?.tools;
    if (!Array.isArray(tools)) return [];
    const needs: z.infer<typeof api.needs> = [];
    const names = new Set<string>();
    for (const tool of tools) {
      if (tool?.type !== "mcp") continue;
      const need = api.need.safeParse({
        name: tool.value,
        description:
          typeof tool.description === "string"
            ? tool.description.trim()
            : undefined,
        mcp: typeof tool.url === "string" ? tool.url.trim() : undefined,
      });
      if (!need.success) continue;
      const key = need.data.name.toLowerCase();
      if (names.has(key)) continue;
      names.add(key);
      needs.push(need.data);
      if (needs.length === 20) break;
    }
    return needs;
  } catch {
    return [];
  }
}
export function renderNeeds(needs: z.infer<typeof api.needs>) {
  return (
    JSON.stringify(
      {
        needs: needs.map(({ name, description, mcp, cli }) => ({
          name,
          description,
          mcp,
          cli,
        })),
      },
      null,
      2,
    ) + "\n"
  );
}
export function pluginNeedsFile(
  files: File[],
  needs?: z.infer<typeof api.needs>,
) {
  if (
    needs?.length &&
    !files.some((f) => f.path === needsPath) &&
    !codexNeeds(files).length
  )
    return { path: needsPath, content: renderNeeds(needs) };
}
