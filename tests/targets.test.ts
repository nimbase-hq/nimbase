import { readFile, readdir } from "node:fs/promises";
import { expect, test } from "vitest";
import { targets } from "../cli/targets.js";
import { guides } from "../server/mcp/guide.js";

test("every target claim has dated offline evidence", async () => {
  expect((await readdir("tests/targets")).sort()).toEqual(
    targets.map((t) => t.id).sort(),
  );
  for (const { id, name, ...fields } of targets) {
    const evidence = await readFile(
      "tests/targets/" + id + "/EVIDENCE.md",
      "utf8",
    );
    const supported = new Set<string>();
    for (const line of evidence.trim().split("\n").slice(2)) {
      const parts = line
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((s) => s.trim());
      expect(parts, name).toHaveLength(5);
      const [claim, quote, source, date, status] = parts;
      expect(quote).toBeTruthy();
      expect(source).toMatch(/https?:\/\/|[\w-]+\/[\w-]+/);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
      if (status === "assumed") expect(claim).toBe("symlinks assumed");
      if (claim.startsWith("symlinks") && /not documented/i.test(quote))
        expect(["not found", "assumed"]).toContain(status);
      expect(["assumed", "inferred", "confirmed", "not found"]).toContain(
        status,
      );
      if (status !== "not found") supported.add(claim);
    }
    for (const [field, value] of Object.entries(fields))
      for (const claim of Array.isArray(value) ? value : [value])
        expect(supported, name).toContain(field + " " + claim);
  }
});
test("both guides list each group of supported agents", async () => {
  for (const doc of [
    await readFile("cli/README.md", "utf8"),
    guides["local-files"],
  ])
    for (const shared of [true, false])
      expect(doc).toContain(
        (shared ? "Reads the shared folder: " : "Linked: ") +
          targets
            .filter((t) => (t.sharedHome === true) === shared)
            .map((t) => t.name)
            .join(", ") +
          ".",
      );
});
