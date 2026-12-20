import { byFolder, fileSize } from "../lib/file-list";
import { Fragment, useState } from "react";
import { z } from "zod";
import { useResource } from "../lib/api";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTrigger } from "./ui/dialog";
import { Card } from "./ui/card";

export const pluginSummary = z.object({
  hooks: z.number(),
  agents: z.number(),
  commands: z.number(),
  rules: z.number(),
  other: z.number(),
  paths: z.array(z.string()),
  hasHooks: z.boolean(),
});
type Summary = z.infer<typeof pluginSummary>;
export function includesLine(s: Summary) {
  const kind = (n: number, name: string) =>
    n ? n + " " + name + (n === 1 ? "" : "s") : "";
  const items = [
    kind(s.hooks, "hook"),
    kind(s.agents, "subagent"),
    kind(s.commands, "command"),
    kind(s.other + s.rules, "other file"),
  ].filter(Boolean);
  return items.length
    ? "Also includes " + new Intl.ListFormat("en-GB").format(items)
    : "";
}
export function PluginFiles({
  summary,
  source,
}: {
  summary?: Summary;
  source: string;
}) {
  if (!summary?.paths.length) return null;
  return (
    <div className="text-label text-ink-faint mt-3 space-y-0.5">
      <p>
        {includesLine(summary)}.{" "}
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
            <Browser paths={summary.paths} source={source} />
          </DialogContent>
        </Dialog>
      </p>
      {summary.hasHooks && (
        <p className="text-ink-soft">
          Hooks run commands on your computer when the plugin is installed.
        </p>
      )}
    </div>
  );
}
function Browser({ paths, source }: { paths: string[]; source: string }) {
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
      <Viewer key={path} path={path} name={selected} />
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
