import { heldNotice, runningGroups } from "../../shared/skills";
import { byFolder, fileSize } from "../lib/file-list";
import { Fragment, useState } from "react";
import { z } from "zod";
import { useResource } from "../lib/api";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTrigger } from "./ui/dialog";
import { Card } from "./ui/card";

export const pluginSummary = z.object({
  running: z
    .object({
      summary: runningGroups,
      description: z.string(),
      fingerprint: z.string().nullable(),
    })
    .optional(),
  hooks: z.number(),
  agents: z.number(),
  commands: z.number(),
  rules: z.number(),
  other: z.number(),
  paths: z.array(z.string()),
  hasHooks: z.boolean(),
});
type Summary = z.infer<typeof pluginSummary>;
export function RunningFiles({
  groups,
}: {
  groups: NonNullable<Summary["running"]>["summary"];
}) {
  return groups.map((g) => (
    <details className="border-line-soft border-t pt-2" key={g.label}>
      <summary className="text-ink">
        {g.label.startsWith("and ")
          ? g.label
          : (g.count ?? g.paths.length) +
            " " +
            g.label +
            ((g.count ?? g.paths.length) === 1 ? "" : "s")}
      </summary>
      {g.paths.map((path) => (
        <p className="font-mono" key={path}>
          {path}
        </p>
      ))}
    </details>
  ));
}
export function includesLine(s: Summary, prefix = "Also includes") {
  const kind = (n: number, name: string) =>
    n ? n + " " + name + (n === 1 ? "" : "s") : "";
  const items = [
    kind(s.hooks, "hook"),
    kind(s.agents, "subagent"),
    kind(s.commands, "command"),
    kind(s.other + s.rules, "other file"),
  ].filter(Boolean);
  return items.length
    ? prefix + " " + new Intl.ListFormat("en-GB").format(items)
    : "";
}
export function PluginFiles({
  summary,
  source,
  allowed,
  fixture,
}: {
  summary?: Summary;
  allowed?: string;
  fixture?: Record<string, string>;
  source: string;
}) {
  if (!summary?.paths.length)
    return summary?.running?.description ? (
      <p className="text-label text-ink-faint">
        Runs code on your computer: {summary.running.description}.
      </p>
    ) : null;
  const runs = summary.running?.description;
  const extras = [
    summary.agents &&
      summary.agents + " subagent" + (summary.agents === 1 ? "" : "s"),
    summary.commands &&
      summary.commands + " command" + (summary.commands === 1 ? "" : "s"),
    summary.rules && summary.rules + " rule" + (summary.rules === 1 ? "" : "s"),
  ]
    .filter(Boolean)
    .join(" and ");
  return (
    <div className="text-label text-ink-faint mt-3 space-y-0.5">
      <p>
        {runs ? "Runs code on your computer: " + runs : includesLine(summary)}.{" "}
        <Dialog>
          <DialogTrigger asChild>
            <Button
              variant="bare"
              className="text-label text-accent inline h-auto p-0 font-normal hover:underline"
            >
              View files
            </Button>
          </DialogTrigger>
          <DialogContent size="wide" title="Plugin files">
            <Browser paths={summary.paths} source={source} fixture={fixture} />
          </DialogContent>
        </Dialog>
      </p>
      {runs && (
        <p>
          {extras && "Also includes " + extras + ". "}
          {allowed}
        </p>
      )}
      {!runs && summary.hasHooks && (
        <p className="text-ink-soft">
          Hooks run commands on your computer when the plugin is installed.
        </p>
      )}
    </div>
  );
}
function Browser({
  paths,
  source,
  fixture,
}: {
  paths: string[];
  source: string;
  fixture?: Record<string, string>;
}) {
  const [selected, select] = useState(
    paths.find((p) => p === "hooks/hooks.json") ?? paths[0],
  );
  const folders = byFolder(paths, (p) => p);
  const path = source + "/plugin-file?path=" + encodeURIComponent(selected);
  return (
    <div className="grid max-h-[70dvh] grid-cols-[minmax(0,12.25rem)_minmax(0,1fr)] items-start gap-4 overflow-hidden">
      <nav
        aria-label="Plugin files"
        className="relative grid max-h-[70dvh] min-w-0 grid-cols-1 gap-0.5 overflow-auto"
      >
        {Array.from(folders, ([folder, files]) => (
          <Fragment key={folder}>
            {folder && (
              <span className="text-label text-ink-faint flex h-7 items-center truncate px-2 font-mono">
                {folder}
              </span>
            )}
            {files.map((f) => (
              <Button
                key={f}
                variant="bare"
                title={f}
                ref={(node) => {
                  if (node && f === selected && node.parentElement) {
                    const nav = node.parentElement;
                    if (
                      node.offsetTop < nav.scrollTop ||
                      node.offsetTop + node.offsetHeight >
                        nav.scrollTop + nav.clientHeight
                    )
                      nav.scrollTop = node.offsetTop - nav.clientHeight / 2;
                  }
                }}
                aria-pressed={f === selected}
                className={
                  "text-label h-7 justify-start font-mono " +
                  (folder ? "pl-5 " : "") +
                  (f === selected ? "bg-accent-tint" : "")
                }
                onClick={() => select(f)}
              >
                <span className="truncate">{f.slice(folder.length)}</span>
              </Button>
            ))}
          </Fragment>
        ))}
      </nav>
      {fixture ? (
        <Card className="p-4">
          <pre>{fixture[selected]}</pre>
        </Card>
      ) : (
        <Viewer key={path} path={path} name={selected} />
      )}
    </div>
  );
}
const fileSchema = z.union([
  z.object({ content: z.string() }),
  z.object({ size: z.number() }),
]);
function Viewer({ path, name }: { path: string; name: string }) {
  const { data, error } = useResource(path, fileSchema);
  return (
    <Card className="max-h-[70dvh] min-w-0 overflow-auto p-4">
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        data &&
        ("content" in data ? (
          <pre className="font-mono">{data.content}</pre>
        ) : (
          <div className="flex items-center gap-2">
            {fileSize(data.size)}
            <Button asChild>
              <a
                download={name.split("/").at(-1)}
                href={"/api/" + path + "&download=1"}
              >
                Download
              </a>
            </Button>
          </div>
        ))
      )}
    </Card>
  );
}

export function HeldNotice({
  groups,
  summary,
  changes,
  admin,
  children,
}: {
  groups?: { label: string; changes: string[] }[];
  summary?: z.infer<typeof runningGroups>;
  changes: string[];
  admin: boolean;
  children?: React.ReactNode;
}) {
  return (
    <section className="rounded-row bg-sub space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1">{heldNotice(groups)}</p>
        {admin ? children : <p>An admin needs to accept it.</p>}
      </div>
      {summary && <RunningFiles groups={summary} />}
      <details>
        <summary className="text-ink">See changes</summary>
        {(groups?.length ? groups : [{ label: "", changes }]).map((group) => (
          <div key={group.label}>
            {group.label && <p>{group.label}</p>}
            {group.changes.map((change) => (
              <p key={change} className="font-mono">
                {change}
              </p>
            ))}
          </div>
        ))}
      </details>
    </section>
  );
}
