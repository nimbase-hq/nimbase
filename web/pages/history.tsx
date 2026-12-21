import { useState } from "react";
import { z } from "zod";
import { diffLines } from "diff";
import { skillDetail } from "../../shared/skills";
import { ago, request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "../components/ui/button";
import { Tag } from "../components/ui/tag";
import { ListRow } from "../components/ui/list-row";
import { DiffBlock } from "../components/ui/diff-block";
const versions = skillDetail
  .pick({ message: true, authorName: true, authorAgent: true, createdAt: true })
  .extend({
    number: z.number(),
    semver: z.string(),
    commitUrl: z.url().nullish(),
  })
  .array();
const snapshot = skillDetail.pick({ files: true, semver: true });
type Files = z.infer<typeof snapshot>["files"];
function Changes({
  before,
  after,
  semver,
  prior,
}: {
  before: Files;
  after: Files;
  semver: string;
  prior?: string;
}) {
  const previous = new Map(before.map((f) => [f.path, f.content])),
    current = new Map(after.map((f) => [f.path, f.content]));
  const paths = [...new Set([...current.keys(), ...previous.keys()])].filter(
    (path) => current.get(path) !== previous.get(path),
  );
  return (
    <section className="min-w-0 flex-1 space-y-3">
      <h2 className="text-caption text-ink-faint flex justify-between">
        v{semver}
        {prior && " compared with v" + prior}
        <span>
          {paths.length} {paths.length === 1 ? "file" : "files"} changed
        </span>
      </h2>
      {paths.map((path) => {
        const lines = diffLines(
          previous.get(path) ?? "",
          current.get(path) ?? "",
        ).flatMap((part) =>
          part.value
            ? part.value
                .replace(/\n$/, "")
                .split("\n")
                .map((text) => ({
                  text,
                  type: part.added
                    ? ("add" as const)
                    : part.removed
                      ? ("remove" as const)
                      : ("context" as const),
                }))
            : [],
        );
        const added = lines.filter((l) => l.type === "add").length,
          removed = lines.filter((l) => l.type === "remove").length,
          count = Math.max(added, removed);
        return (
          <DiffBlock
            key={path}
            file={path}
            lines={lines}
            count={
              count +
              " line" +
              (count === 1 ? "" : "s") +
              " " +
              (added && removed ? "changed" : removed ? "removed" : "added")
            }
          />
        );
      })}
    </section>
  );
}
function Comparison({ path, number }: { path: string; number: number }) {
  const current = useResource(path + number, snapshot);
  if (current.error) return <p className="text-danger">{current.error}</p>;
  if (!current.data) return null;
  return number === 1 ? (
    <Changes
      semver={current.data.semver}
      before={[]}
      after={current.data.files}
    />
  ) : (
    <Previous
      path={path + (number - 1)}
      after={current.data.files}
      semver={current.data.semver}
    />
  );
}
function Previous({
  path,
  after,
  semver,
}: {
  path: string;
  after: Files;
  semver: string;
}) {
  const previous = useResource(path, snapshot);
  return previous.data ? (
    <Changes
      before={previous.data.files}
      after={after}
      semver={semver}
      prior={previous.data.semver}
    />
  ) : (
    <p className="text-danger">{previous.error}</p>
  );
}
export function History({
  name,
  edit,
  branch,
  restored,
}: {
  name: string;
  branch?: string;
  edit: boolean;
  restored: (s: z.infer<typeof skillDetail>) => void;
}) {
  const path = "skills/" + name + "/versions";
  const list = useResource(path, versions);
  const [chosen, select] = useState<number>();
  const live = list.data?.[0]?.number,
    selected = chosen ?? live;
  const action = useAction();
  return (
    <>
      <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
        <section className="lg:w-100">
          <h2 className="text-caption text-ink-faint flex justify-between px-2">
            Versions{branch && <span>Commits on {branch}</span>}
          </h2>
          {list.data?.map((v) => (
            <ListRow
              key={v.number}
              selected={selected === v.number}
              title={
                <Button
                  className="h-auto px-0 text-left"
                  variant="bare"
                  onClick={() => select(v.number)}
                >
                  v{v.semver}
                  {(branch || !v.commitUrl) && " · " + v.message}
                </Button>
              }
              meta={
                (v.authorAgent
                  ? v.authorName.trim().split(/\s+/)[0] + "'s agent"
                  : v.authorName) +
                " · " +
                ago(v.createdAt)
              }
              trailing={
                <>
                  {!branch && v.commitUrl && (
                    <a href={v.commitUrl}>{v.message}</a>
                  )}
                  {live === v.number && <Tag tone="accent">Live</Tag>}
                  {branch && v.commitUrl && (
                    <a className="text-accent font-mono" href={v.commitUrl}>
                      {v.commitUrl.split("/").at(-1)?.slice(0, 7)}
                    </a>
                  )}
                  {edit &&
                    (v.number === live ? live > 1 : selected === v.number) && (
                      <Button
                        disabled={action.busy}
                        onClick={() =>
                          action.run(async () => {
                            restored(
                              await request(
                                "skills/" + name + "/restore",
                                skillDetail,
                                "POST",
                                {
                                  version:
                                    v.number === live ? v.number - 1 : v.number,
                                },
                              ),
                            );
                            list.setData(await request(path, versions));
                            select(undefined);
                          })
                        }
                      >
                        {v.number === live ? "Undo" : "Restore"}
                      </Button>
                    )}
                </>
              }
            />
          ))}
        </section>
        {selected && (
          <Comparison key={selected} path={path + "/"} number={selected} />
        )}
      </div>
      {(action.error || list.error) && (
        <p role="alert" className="text-danger">
          {action.error || list.error}
        </p>
      )}
    </>
  );
}
