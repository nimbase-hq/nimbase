import { createConnection } from "node:net";
import { z } from "zod";
import { env } from "./env.js";
import type { Finding } from "../shared/security.js";

const report = z
  .array(
    z.object({
      path: z.string(),
      line: z.number().int().positive().nullable(),
      rule: z.string().min(1).max(160),
      severity: z.enum(["MEDIUM", "HIGH", "CRITICAL"]),
      category: z
        .string()
        .regex(/^[a-z_]+$/)
        .max(80),
    }),
  )
  .max(1000);
type TextFile = { path: string; content: string; executable?: boolean };

function request(socketPath: string, files: TextFile[]) {
  return new Promise<string>((resolve, reject) => {
    const socket = createConnection(socketPath);
    const timeout = setTimeout(
      () => socket.destroy(new Error("Scan timed out")),
      15000,
    );
    let response = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(files) + "\n"));
    socket.on("data", (chunk) => {
      response += chunk;
      if (response.length > 1048576)
        socket.destroy(new Error("Scan response too large"));
    });
    socket.on("error", reject);
    socket.on("end", () => resolve(response));
    socket.on("close", () => clearTimeout(timeout));
  });
}

export async function scanPackage(files: TextFile[]): Promise<Finding[]> {
  if (!env.NIMBASE_SCANNER_SOCKET || !files.some((f) => f.path === "SKILL.md"))
    return [];
  try {
    const result = report.parse(
      JSON.parse(await request(env.NIMBASE_SCANNER_SOCKET, files)),
    );
    const paths = new Set(files.map((f) => f.path));
    const unique = new Map<string, Finding>();
    for (const item of result) {
      const path = paths.has(item.path) ? item.path : "SKILL.md";
      const rule = "package/" + item.rule;
      const message =
        item.severity.toLowerCase() +
        " severity · " +
        item.category.replaceAll("_", " ") +
        " (" +
        item.rule +
        ")";
      unique.set(JSON.stringify([path, rule, item.line]), {
        path,
        rule,
        line: item.line,
        message,
      });
    }
    return [...unique.values()];
  } catch {
    return [
      {
        path: "SKILL.md",
        line: null,
        rule: "incomplete",
        message:
          "Package scan incomplete. Review the files manually before release.",
      },
    ];
  }
}
