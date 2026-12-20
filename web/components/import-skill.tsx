import { useState, type ReactNode } from "react";
import { z } from "zod";

import { includesLine, pluginSummary } from "./plugin-files";
import { request } from "../lib/api";
import { useAction } from "../lib/action";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { GitHubMark } from "./ui/github-mark";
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
  tooltip = skill.reason,
}: {
  skill: {
    name: string;
    description: string;
    notes?: string[];
    reason?: string;
  };
  available: boolean;
  busy: boolean;
  checked: boolean;
  onToggle: (checked: boolean) => void;
  label?: ReactNode;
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
                  className="border-line-soft flex h-auto w-full rounded-none border-t py-3 text-left"
                  disabled={!!p.reason || action.busy}
                  onClick={() => load(p.url)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-mono">{p.name}</span>
                    <span className="text-label text-ink-faint block truncate">
                      {p.description}
                    </span>
                  </span>
                  <span className="text-label">
                    {p.reason ||
                      p.skillCount +
                        " " +
                        (p.skillCount === 1 ? "skill" : "skills")}
                  </span>
                </Button>
              ))}
            </div>
          ) : (
            <>
              <p className="text-caption text-ink-faint">
                {result.skills.length}{" "}
                {result.skills.length === 1 ? "skill" : "skills"} found
              </p>
              {result.carried && (
                <p className="text-caption text-ink-faint">
                  {includesLine(result.carried)}
                </p>
              )}
              {leftOutLine(result.leftOut) && (
                <p className="text-caption text-ink-faint">
                  {leftOutLine(result.leftOut)}
                </p>
              )}
              <div className="max-h-[50dvh] overflow-auto">
                {result.skills.map((s) => (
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
                        ? "This skill is already in Nimbase. Ticking it adds it to the stack."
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
