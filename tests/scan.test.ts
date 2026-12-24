import { expect, test, vi } from "vitest";
import { scanText } from "../shared/scan.js";
import { review } from "../evals/scan-model.js";
import { scanCases } from "../evals/scan-cases.js";

test("keeps the static baseline including known misses and false alarms", () => {
  const mismatches = scanCases
    .filter(
      ([, expected, content]) =>
        Boolean(scanText("SKILL.md", content).length) !== expected,
    )
    .map(([id]) => id);
  expect(mismatches).toEqual(["defensive", "external", "indirect"]);
});
test("reports the first location per rule without copying the credential", () => {
  const findings = scanText(
    "setup.sh",
    "set -e\r\npassword=fictional_fixture_only\npassword=fictional_fixture_only",
  );
  expect(findings).toMatchObject([
    { path: "setup.sh", line: 2, rule: "credential" },
  ]);
  expect(JSON.stringify(findings)).not.toContain("fictional_fixture_only");
});
test("refuses remote models before sending skill text", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({ model_info: {}, remote_model: "remote" }),
    );
  await expect(
    review([{ path: "SKILL.md", content: "private" }], "example", send),
  ).rejects.toThrow("local model");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]?.body).not.toContain("private");
});
test("rejects untrusted model output", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ model_info: {} }))
    .mockResolvedValueOnce(
      Response.json({
        done: true,
        done_reason: "stop",
        message: { content: '{"risk":"arbitrary"}' },
      }),
    );
  await expect(review([], "example", send)).rejects.toThrow(
    "Invalid local review",
  );
  expect(send).toHaveBeenLastCalledWith(
    "http://127.0.0.1:11434/api/chat",
    expect.objectContaining({ redirect: "error" }),
  );
});
