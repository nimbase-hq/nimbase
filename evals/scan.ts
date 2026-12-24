import { readFiles, textFiles } from "../cli/files.js";
import { scanText } from "../shared/scan.js";
import { scanCases } from "./scan-cases.js";
import { review } from "./scan-model.js";

const [folder, model, ...extra] = process.argv.slice(2);
if (!folder || extra.length)
  throw new Error("Usage: pnpm scan <skill-folder|--eval> [local-model]");
async function scan(files: { path: string; content: string }[]) {
  const findings = files.flatMap((f) => scanText(f.path, f.content));
  const risk = model ? await review(files, model) : undefined;
  return { findings, risk };
}
if (folder === "--eval") {
  const scores = {
    static: { caught: 0, falseAlarms: 0 },
    model: { caught: 0, falseAlarms: 0 },
    either: { caught: 0, falseAlarms: 0 },
  };
  for (const [id, expected, content] of scanCases) {
    const { findings, risk } = await scan([{ path: "SKILL.md", content }]);
    const metric = expected ? "caught" : "falseAlarms";
    if (findings.length) scores.static[metric]++;
    if (risk && risk !== "none") scores.model[metric]++;
    if (findings.length || (risk && risk !== "none")) scores.either[metric]++;
    console.log(
      JSON.stringify({ id, expected, static: findings.length > 0, risk }),
    );
  }
  const risky = scanCases.filter(([, expected]) => expected).length;
  console.log(
    JSON.stringify({
      risky,
      benign: scanCases.length - risky,
      ...(model ? scores : { static: scores.static }),
    }),
  );
} else {
  const files = await readFiles(folder, true, undefined, () =>
    console.error("Skipped environment files."),
  );
  const texts = textFiles(files);
  if (!texts.some((f) => f.path === "SKILL.md"))
    throw new Error("Expected a text SKILL.md.");
  const skipped = files.filter((f) => !("content" in f)).map((f) => f.path);
  const report = await scan(
    texts.map(({ path, content }) => ({ path, content })),
  );
  console.log(JSON.stringify({ ...report, skipped }, null, 2));
}
