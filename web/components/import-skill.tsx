import { Fragment, useState, type ReactNode } from "react";
import { z } from "zod";
import { itemGroups, kindCount, requiredPlugin } from "../../shared/skills";

import { includesLine, pluginSummary } from "./plugin-files";
import { request } from "../lib/api";
import { useAction } from "../lib/action";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { GitHubMark } from "./ui/github-mark";
import { Tag } from "./ui/tag";
import { Input } from "./ui/input";

export const importReasonCode = z.enum([
  "tooManyFiles",
  "tooLarge",
  "invalid",
  "nameTaken",
]);
export const importNotes = z
  .array(z.object({ name: z.string(), notes: z.array(z.string()) }))
  .optional();
export function noteLines(rows: z.infer<typeof importNotes>) {
  return (rows ?? []).map((s) => [s.name, ...s.notes].join(" · "));
}
const preview = z.object({
  requires: z.array(requiredPlugin).optional(),
  repo: z.string(),
  ref: z.string(),
  folder: z.string(),
  plugins: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        folder: z.string(),
        url: z.string(),
        skillCount: z.number(),
        runsCode: z.boolean().optional(),
        reason: z.string().optional(),
      }),
    )
    .optional(),
  plugin: z
    .object({
      name: z.string().optional(),
      description: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
  extras: pluginSummary.optional(),
  servers: z
    .array(z.object({ name: z.string(), runs: z.boolean() }))
    .optional(),
  carried: pluginSummary.optional(),
  leftOut: z.record(z.string(), z.number()).optional(),
  skills: z
    .array(
      z.object({
        folder: z.string(),
        name: z.string(),
        description: z.string(),
        reason: z.string().optional(),
        reasonCode: importReasonCode.optional(),
        notes: z.array(z.string()).optional(),
        kind: z.enum(["skill", "agent"]).optional(),
        reusable: z.boolean().optional(),
      }),
    )
    .default([]),
});
export type Preview = z.infer<typeof preview>;
export function leftOutLine(counts: Preview["leftOut"]) {
  const items = ["agents", "rules", "hooks", "commands", "skills"].flatMap(
    (key) => {
      const count = counts?.[key];
      return count
        ? [
            count +
              " " +
              (count === 1 ? key.slice(0, -1) : key) +
              (key === "skills" ? " outside the skills folder" : ""),
          ]
        : [];
    },
  );
  return items.length ? "Not imported: " + items.join(", ") : "";
}
export const importReasonLabels = {
  tooManyFiles: "Too many files",
  tooLarge: "Too large",
  invalid: "Invalid SKILL.md",
  nameTaken: "Name taken",
};
export function useGitHubPicker() {
  const [url, setUrl] = useState(""),
    [result, setResult] = useState<Preview>(),
    [names, select] = useState<string[]>([]);
  return { url, setUrl, result, setResult, names, select };
}
export function SkillChecklistRow({
  skill,
  available,
  busy,
  checked,
  onToggle,
  label,
  showKind,
  tooltip = skill.reason,
}: {
  skill: {
    name: string;
    description: string;
    kind?: string;
    notes?: string[];
    reason?: string;
  };
  available: boolean;
  busy: boolean;
  checked: boolean;
  onToggle: (checked: boolean) => void;
  label?: ReactNode;
  showKind?: boolean;
  tooltip?: string;
}) {
  return (
    <label
      title={tooltip}
      className={`border-line-soft grid grid-cols-[16px_minmax(0,1fr)_auto_auto] items-start gap-x-3 border-t py-2.5 ${available && !busy ? "cursor-pointer" : "cursor-default"}`}
    >
      <span className="flex pt-px">
        <Checkbox
          checked={available && checked}
          disabled={!available || busy}
          onChange={(e) => onToggle(e.target.checked)}
        />
      </span>
      <span className="min-w-0">
        <span
          className={`text-label font-mono font-medium ${available ? "text-ink" : "text-ink-faint"}`}
        >
          {skill.name}
          {showKind && skill.kind === "agent" && (
            <span className="text-ink-faint ml-2 font-sans">Subagent</span>
          )}
        </span>
        <span className="text-label text-ink-faint block truncate">
          {skill.description}
        </span>
      </span>
      {label || skill.notes?.length ? (
        <span className="text-label text-ink-faint col-end-5">
          {label && <span className="block">{label}</span>}
          {skill.notes?.join(" · ")}
        </span>
      ) : null}
    </label>
  );
}
export function GitHubPicker({
  picker: { url, setUrl, result, setResult, names, select },
  action,
  found,
}: {
  picker: ReturnType<typeof useGitHubPicker>;
  action: ReturnType<typeof useAction>;
  found?: (data: Preview) => void;
}) {
  const selectable = (s: Preview["skills"][number]) =>
    !s.reason || (!!found && !!s.reusable);
  function load(url: string) {
    void action.run(async () => {
      const data = await request("imports/github/preview", preview, "POST", {
        url,
        stack: found
          ? { name: "preview", description: "Import preview" }
          : undefined,
      });
      const ready = data.skills.filter(selectable);
      setUrl(url);
      setResult(data);
      select(
        found
          ? ready.map((s) => s.name)
          : ready.length === 1
            ? [ready[0].name]
            : [],
      );
      if (!data.plugins) found?.(data);
    });
  }
  const grouped =
    result?.skills.some((s) => s.kind === "agent") || !!result?.servers?.length;
  const groups = itemGroups(result?.skills ?? []);
  const missing =
    result?.requires?.filter((r) => !r.stack).map((r) => r.name) ?? [];
  const counts = groups.map((g) => kindCount(g.kind, g.items.length));
  if (result?.servers?.length)
    counts.push(kindCount("mcp", result.servers.length));
  const extraLine =
    result?.carried &&
    includesLine(
      result.extras ?? result.carried,
      counts.length ? "Also includes" : "Includes",
    );
  return (
    <>
      {!result && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            load(url);
          }}
        >
          <label htmlFor="github-link">Public GitHub link</label>
          <div className="flex gap-2">
            <Input
              id="github-link"
              className="min-w-0 flex-1"
              placeholder="github.com/owner/repo or a folder link"
              value={url}
              disabled={action.busy}
              onChange={(e) => {
                setUrl(e.target.value);
                setResult(undefined);
              }}
            />
            <Button
              variant="primary"
              type="submit"
              disabled={!url || action.busy}
            >
              {action.busy ? "Finding…" : "Find skills"}
            </Button>
          </div>
        </form>
      )}
      {result && (
        <>
          <div className="bg-sub rounded-control flex items-center gap-2 px-3 py-2">
            <GitHubMark />
            <span className="font-mono">{result.repo}</span>
            <span className="text-ink-faint truncate">
              {result.folder || (result.ref !== "HEAD" && result.ref)}
            </span>
            <Button
              className="ml-auto shrink-0"
              variant="bare"
              disabled={action.busy}
              onClick={() => setResult(undefined)}
            >
              Change link
            </Button>
          </div>
          {result.plugins ? (
            <div className="max-h-[50dvh] overflow-auto">
              <p className="text-caption text-ink-faint">
                {result.plugins.length}{" "}
                {result.plugins.length === 1 ? "plugin" : "plugins"}
              </p>
              {result.plugins.map((p) => (
                <Button
                  key={p.name}
                  variant="bare"
                  className="border-line-soft flex h-auto w-full gap-2 rounded-none border-t py-3 text-left"
                  disabled={!!p.reason || action.busy}
                  onClick={() => load(p.url)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-mono">{p.name}</span>
                    <span className="text-label text-ink-faint block truncate">
                      {p.description}
                    </span>
                  </span>
                  {p.reason ? (
                    <span className="text-label">{p.reason}</span>
                  ) : (
                    <>
                      {p.runsCode && <Tag>Runs code</Tag>}
                      {p.skillCount > 0 && (
                        <span className="text-label">
                          {kindCount("skill", p.skillCount)}
                        </span>
                      )}
                    </>
                  )}
                </Button>
              ))}
            </div>
          ) : (
            <>
              {(counts.length > 0 || !extraLine) && (
                <p className="text-caption text-ink-faint">
                  {counts.length
                    ? new Intl.ListFormat("en-GB").format(counts)
                    : "0 skills"}{" "}
                  found{grouped ? "." : ""}
                  {grouped && extraLine && (
                    <>
                      {" "}
                      <span>{extraLine}.</span>
                    </>
                  )}
                </p>
              )}
              {!grouped && extraLine && (
                <p className="text-caption text-ink-faint">{extraLine}</p>
              )}
              {missing.length > 0 && (
                <p className="text-caption text-ink-faint">
                  Needs{" "}
                  {new Intl.ListFormat("en-GB")
                    .formatToParts(missing)
                    .map((part) =>
                      part.type === "element" ? (
                        <span
                          key={part.value}
                          className="text-ink-soft font-mono"
                        >
                          {part.value}
                        </span>
                      ) : (
                        part.value
                      ),
                    )}
                  , not in this workspace yet.
                </p>
              )}
              {leftOutLine(result.leftOut) && (
                <p className="text-caption text-ink-faint">
                  {leftOutLine(result.leftOut)}
                </p>
              )}
              <div className="max-h-[50dvh] overflow-auto">
                {groups.map(({ kind, label, items }) => (
                  <Fragment key={kind}>
                    {grouped && (
                      <p className="text-caption text-ink-faint">{label}</p>
                    )}
                    {items.map((s) => (
                      <SkillChecklistRow
                        key={s.folder}
                        skill={s}
                        available={selectable(s)}
                        busy={action.busy}
                        checked={names.includes(s.name)}
                        onToggle={(checked) =>
                          select(
                            checked
                              ? [...names, s.name]
                              : names.filter((n) => n !== s.name),
                          )
                        }
                        tooltip={
                          found && s.reusable
                            ? "This " +
                              (s.kind === "agent" ? "subagent" : "skill") +
                              " is already in Nimbase. Ticking it adds it to the stack."
                            : undefined
                        }
                        label={
                          s.reason &&
                          (found && s.reusable
                            ? "Already here"
                            : importReasonLabels[s.reasonCode ?? "invalid"])
                        }
                      />
                    ))}
                  </Fragment>
                ))}
                {!!result.servers?.length && (
                  <>
                    <p className="text-caption text-ink-faint">MCP servers</p>
                    {result.servers.map((s) => (
                      <div
                        key={s.name}
                        className="border-line-soft flex gap-2 border-t py-2"
                      >
                        <span className="font-mono">{s.name}</span>
                        {s.runs && <Tag>Runs code</Tag>}
                        <span className="text-ink-faint ml-auto">
                          Kept as a plugin file
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
export function ImportSkill({
  close,
  saved,
}: {
  close: () => void;
  saved: (message: string) => void;
}) {
  const picker = useGitHubPicker(),
    { url, result, names } = picker;
  const action = useAction();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent title="Import from GitHub">
        <GitHubPicker picker={picker} action={action} />
        {action.error && (
          <p role="alert" className="text-danger">
            {action.error}
          </p>
        )}
        {result && !result.plugins && (
          <DialogFooter className="justify-end">
            <Button
              variant="primary"
              disabled={!names.length || action.busy}
              onClick={() =>
                action.run(async () => {
                  const data = await request(
                    "imports/github",
                    z.object({
                      imported: z.array(z.string()),
                      skipped: z.array(z.string()),
                      notes: importNotes,
                    }),
                    "POST",
                    { url, names },
                  );
                  saved(
                    [
                      "Imported " +
                        data.imported.length +
                        (data.imported.length === 1 ? " skill." : " skills."),
                      ...data.skipped,
                      ...noteLines(data.notes),
                    ].join(" "),
                  );
                  close();
                })
              }
            >
              Import {names.length || ""}{" "}
              {names.length === 1 ? "skill" : "skills"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
