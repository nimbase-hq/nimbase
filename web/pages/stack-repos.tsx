import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  Navigate,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router";
import { ExternalLink } from "lucide-react";
import { z } from "zod";
import {
  availableRepos,
  stackRepoDetail,
  stackRepos,
} from "../../shared/skills";
import { Account } from "../session";
import { request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { PageHeader } from "../components/page-header";
import { SkillChecklistRow } from "../components/import-skill";
import { Tabs, TabsPanel, TabsList, TabsTrigger } from "../components/ui/tabs";
import {
  Table,
  TableRow,
  TableHeaderRow,
  TableCell,
  TableHead,
} from "../components/ui/table";
import { Card } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { GitHubMark } from "../components/ui/github-mark";
import { DiffBlock } from "../components/ui/diff-block";

export const RepoRequest = createContext(request);
type List = z.infer<typeof stackRepos>;
type Detail = z.infer<typeof stackRepoDetail>;
const words = {
  current: "Up to date",
  edited: "Edited here",
  behind: "Update ready",
  open: "Update open",
  conflict: "Needs a look",
};
function reposPath(name: string) {
  return "stacks/" + encodeURIComponent(name) + "/repos";
}
export function PullRequest({
  pr,
  bare,
}: {
  pr: NonNullable<Detail["pr"]> | string;
  bare?: boolean;
}) {
  if (typeof pr === "string") {
    const number = pr.split("/").at(-1);
    return (
      <Button variant="bare" asChild>
        <a
          href={pr}
          target="_blank"
          rel="noreferrer"
          aria-label={"Pull request #" + number}
        >
          #{number} ↗
        </a>
      </Button>
    );
  }
  return (
    <Button asChild variant={bare ? "bare" : "default"}>
      <a href={pr.url} target="_blank" rel="noreferrer">
        Pull request #{pr.number}
        <ExternalLink />
      </a>
    </Button>
  );
}
export function RepoTabs({
  name,
  count,
  list,
  add,
  children,
  sidebar,
  initialTab,
}: {
  sidebar?: ReactNode;
  initialTab?: "repos";
  name: string;
  count: number;
  list: { data?: List; error: string; setData: (value: List) => void };
  add: () => void;
  children: ReactNode;
}) {
  const mutate = useContext(RepoRequest);
  const [params, setParams] = useSearchParams(
      initialTab ? { tab: initialTab } : undefined,
    ),
    action = useAction();
  const repos = list.data?.repos;
  return (
    <Tabs
      value={params.get("tab") === "repos" ? "repos" : "skills"}
      onValueChange={(tab) =>
        setParams((old) => {
          const next = new URLSearchParams(old);
          if (tab === "repos") next.set("tab", tab);
          else next.delete("tab");
          return next;
        })
      }
    >
      <TabsList className="mb-4">
        <TabsTrigger value="skills">Skills {count}</TabsTrigger>
        <TabsTrigger value="repos">Repos {repos?.length}</TabsTrigger>
      </TabsList>
      <TabsPanel value="skills">{children}</TabsPanel>
      <TabsPanel value="repos">
        <div
          className={
            sidebar
              ? "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_18.75rem]"
              : undefined
          }
        >
          <div>
            {repos?.some((r) => r.status === "behind") && (
              <div className="mb-3 flex justify-end">
                <Button
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () =>
                      list.setData(
                        await mutate(
                          reposPath(name) + "/update",
                          stackRepos,
                          "POST",
                        ),
                      ),
                    )
                  }
                >
                  Open pull requests
                </Button>
              </div>
            )}
            {(action.error || list.error) && (
              <p role="alert" className="text-danger">
                {action.error || list.error}
              </p>
            )}
            {repos && (
              <>
                <Card className="overflow-x-auto">
                  {repos.length ? (
                    <Table>
                      <thead>
                        <TableHeaderRow>
                          <TableHead>Repo</TableHead>
                          <TableHead>Skills</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead />
                        </TableHeaderRow>
                      </thead>
                      <tbody>
                        {repos.map((r) => (
                          <TableRow key={r.id}>
                            <TableCell>
                              <Link
                                className="font-mono"
                                to={
                                  "/" +
                                  reposPath(name) +
                                  "/" +
                                  encodeURIComponent(r.id)
                                }
                              >
                                {r.fullName}
                              </Link>
                            </TableCell>
                            <TableCell>
                              {r.skills}
                              {r.leftOut ? " · " + r.leftOut + " left out" : ""}
                            </TableCell>
                            <TableCell
                              className={
                                r.status === "current"
                                  ? "text-ink-faint"
                                  : "text-ink"
                              }
                            >
                              {r.status === "failed"
                                ? r.problem
                                : words[r.status]}
                              {r.status === "current" &&
                                r.edits > 0 &&
                                " · " +
                                  r.edits +
                                  (r.edits === 1
                                    ? " edit kept"
                                    : " edits kept")}
                            </TableCell>
                            <TableCell className="text-right">
                              {r.pr && <PullRequest pr={r.pr} bare />}
                            </TableCell>
                          </TableRow>
                        ))}
                      </tbody>
                    </Table>
                  ) : (
                    <div className="flex items-center gap-3 p-4">
                      Not in any repo yet.
                      <Button onClick={add}>Add to repos</Button>
                    </div>
                  )}
                </Card>
                <p className="text-caption text-ink-faint mt-3">
                  Updates go out as pull requests.
                </p>
              </>
            )}
          </div>
          {sidebar && <aside className="pt-2">{sidebar}</aside>}
        </div>
      </TabsPanel>
    </Tabs>
  );
}
export function AddRepos({
  name,
  close,
  applied,
  fixture,
}: {
  name: string;
  close: () => void;
  applied: (result: List) => void;
  fixture?: z.infer<typeof availableRepos>;
}) {
  const mutate = useContext(RepoRequest);
  const path = reposPath(name),
    list = useResource(fixture ? null : path + "/available", availableRepos),
    action = useAction();
  const repos = fixture?.repos ?? list.data?.repos;
  const [selected, select] = useState<string[]>([]),
    [folder, setFolder] = useState(".claude/skills");
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!action.busy) close();
      }}
    >
      <DialogContent
        title={"Add " + name + " to repos"}
        className="max-h-dvh overflow-y-auto"
      >
        <p>Nimbase opens a pull request in each repo.</p>
        <div className="max-h-[50dvh] overflow-y-auto">
          {repos ? (
            repos.length ? (
              repos.map((r) => {
                const key = r.installationId + "/" + r.repoId;
                return (
                  <SkillChecklistRow
                    key={key}
                    skill={{ name: r.fullName, description: "" }}
                    checked={selected.includes(key)}
                    busy={action.busy}
                    available={!r.added}
                    label={r.added && "Added"}
                    onToggle={(checked) =>
                      select((old) =>
                        checked ? [...old, key] : old.filter((v) => v !== key),
                      )
                    }
                  />
                );
              })
            ) : (
              <p>
                No repos available. Choose repos in{" "}
                <Link to="/integrations">Integrations</Link>.
              </p>
            )
          ) : (
            !list.error && <div aria-hidden className="bg-sub h-8 rounded" />
          )}
        </div>
        <label className="grid gap-1.5">
          Folder
          <Input
            mono
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        {(action.error || list.error) && (
          <p role="alert" className="text-danger">
            {action.error || list.error}
          </p>
        )}
        <DialogFooter>
          <Button variant="bare" disabled={action.busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!selected.length || action.busy}
            onClick={() =>
              action.run(async () =>
                applied(
                  await mutate(path, stackRepos, "POST", {
                    repos: repos
                      ?.filter((r) =>
                        selected.includes(r.installationId + "/" + r.repoId),
                      )
                      .map(({ installationId, repoId }) => ({
                        installationId,
                        repoId,
                      })),
                    folder,
                  }),
                ),
              )
            }
          >
            {selected.length
              ? `Open ${selected.length} pull request${selected.length === 1 ? "" : "s"}`
              : "Open pull requests"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function MarketplaceReview() {
  const session = useContext(Account)?.session;
  if (!session?.githubEnabled || session.workspace?.role !== "admin")
    return <Navigate replace to="/integrations" />;
  return <MarketplaceReviewLoader />;
}
function MarketplaceReviewLoader() {
  const [entries, setEntries] = useState<{ name: string; detail: Detail }[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      const state = await request(
        "marketplace",
        z.object({
          reviews: z.array(z.object({ stack: z.string(), repoId: z.string() })),
        }),
      );
      const rows = await Promise.all(
        Array.from(
          new Map(state.reviews.map((r) => [r.repoId, r])).values(),
        ).map(async (s) => ({
          name: s.stack,
          detail: await request(
            reposPath(s.stack) + "/" + encodeURIComponent(s.repoId),
            stackRepoDetail,
          ),
        })),
      );
      if (active) setEntries(rows);
    }
    void load().catch((e: Error) => {
      if (active) setError(e.message);
    });
    return () => {
      active = false;
    };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!entries) return null;
  if (!entries.length) return <Navigate replace to="/integrations" />;
  const skills = entries.flatMap(({ name, detail }) =>
    detail.skills.map((s) => ({ ...s, name: name + "/" + s.name })),
  );
  if (!skills.some(needsReview)) return <Navigate replace to="/integrations" />;
  return (
    <RepoScreen
      name="Integrations"
      data={{ ...entries[0].detail, skills }}
      changed={(detail) =>
        setEntries((rows) =>
          rows?.map((r) => (r.detail.id === detail.id ? { ...r, detail } : r)),
        )
      }
      marketplacePath={(qualified) => {
        const [stack, skill] = qualified.split("/");
        const repo = entries.find((r) => r.name === stack)!;
        return (
          reposPath(stack) +
          "/" +
          encodeURIComponent(repo.detail.id) +
          "/skills/" +
          encodeURIComponent(skill)
        );
      }}
    />
  );
}
export function RepoPage() {
  const session = useContext(Account)?.session,
    { name = "", id = "" } = useParams();
  const path = reposPath(name) + "/" + encodeURIComponent(id);
  if (!session?.githubEnabled || session.workspace?.role !== "admin")
    return <Navigate replace to={"/stacks/" + encodeURIComponent(name)} />;
  return <RepoLoader key={path} path={path} name={name} />;
}
function RepoLoader({ path, name }: { path: string; name: string }) {
  const detail = useResource(path, stackRepoDetail);
  return detail.data ? (
    <RepoScreen name={name} data={detail.data} changed={detail.setData} />
  ) : (
    detail.error && <p role="alert">{detail.error}</p>
  );
}
function needsReview(s: Detail["skills"][number]) {
  return s.status === "edited" || s.status === "conflict";
}
function patchLines(patch: string) {
  const lines = patch.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) return [];
  return lines
    .slice(start + 1)
    .filter((line) => line && !line.startsWith("\\ "))
    .map((line) => {
      if (line.startsWith("@@")) return { type: "hunk" as const, text: "" };
      const type =
        line[0] === "+" ? "add" : line[0] === "-" ? "remove" : "context";
      return {
        type,
        text: line.slice(1),
      } as const;
    });
}
export function RepoScreen({
  name,
  data,
  changed,
  hideBreadcrumb,
  marketplacePath,
}: {
  marketplacePath?: (skill: string) => string;
  hideBreadcrumb?: boolean;
  name: string;
  data: Detail;
  changed: (value: Detail) => void;
}) {
  const mutate = useContext(RepoRequest);
  const navigate = useNavigate(),
    action = useAction(),
    [confirm, setConfirm] = useState(false),
    [selected, select] = useState("");
  const selectable = (s: Detail["skills"][number]) =>
    !!s.patch || needsReview(s);
  const skill =
    data.skills.find((s) => s.name === selected && selectable(s)) ??
    data.skills.find(selectable);
  const parent = marketplacePath
      ? "/integrations"
      : "/stacks/" + encodeURIComponent(name) + "?tab=repos",
    path = reposPath(name) + "/" + encodeURIComponent(data.id);
  function change(operation: "promote" | "reset") {
    if (skill)
      void action.run(async () =>
        changed(
          await mutate(
            (marketplacePath
              ? marketplacePath(skill.name)
              : path + "/skills/" + encodeURIComponent(skill.name)) +
              "/" +
              operation,
            stackRepoDetail,
            "POST",
          ),
        ),
      );
  }
  return (
    <>
      {!hideBreadcrumb && (
        <PageHeader>
          <Breadcrumb
            parents={[{ label: name, mono: !marketplacePath, href: parent }]}
            current={{ label: data.fullName, mono: true }}
          />
        </PageHeader>
      )}
      <section className="grid gap-5 px-6 py-5">
        <header className="flex flex-wrap items-center gap-2">
          <div className="mr-auto">
            <h1 className="text-title flex items-center gap-2 font-mono font-semibold">
              <GitHubMark />
              {data.fullName}
            </h1>
            <p className="text-ink-faint">
              {marketplacePath ? (
                "Plugin marketplace"
              ) : (
                <>
                  Skills from <span className="font-mono">{name}</span> in{" "}
                  <span className="font-mono">{data.folder}</span>
                </>
              )}
            </p>
          </div>
          {data.pr && <PullRequest pr={data.pr} />}
          <Button
            variant="bare"
            disabled={action.busy}
            onClick={() => setConfirm(true)}
          >
            {marketplacePath ? "Turn off" : "Stop updating"}
          </Button>
        </header>
        <div
          className={
            skill
              ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]"
              : ""
          }
        >
          <Card>
            <Table>
              <thead>
                <TableHeaderRow>
                  {["Skill", "Version", "Status"].map((v) => (
                    <TableHead key={v}>{v}</TableHead>
                  ))}
                </TableHeaderRow>
              </thead>
              <tbody>
                {data.skills.map((s) => (
                  <Fragment key={s.name}>
                    <TableRow
                      onClick={selectable(s) ? () => select(s.name) : undefined}
                      className={
                        s.name === skill?.name
                          ? "bg-accent-tint cursor-pointer"
                          : selectable(s)
                            ? "hover:bg-sub cursor-pointer"
                            : ""
                      }
                    >
                      <TableCell className="font-mono">
                        {selectable(s) ? (
                          <Button
                            variant="bare"
                            className="text-ink px-0"
                            aria-pressed={skill?.name === s.name}
                            onClick={() => select(s.name)}
                          >
                            {s.name}
                          </Button>
                        ) : (
                          s.name
                        )}
                      </TableCell>
                      <TableCell>
                        v{s.baseSemver ?? s.latestSemver}
                        {s.base !== null &&
                          s.base < s.latest &&
                          " → v" + s.latestSemver}
                      </TableCell>
                      <TableCell
                        className={
                          s.status === "current" ? "text-ink-faint" : "text-ink"
                        }
                      >
                        {words[s.status]}
                      </TableCell>
                    </TableRow>
                    {s.status === "conflict" && (
                      <TableRow>
                        <TableCell colSpan={3} className="pb-3">
                          <p className="rounded-control bg-sub p-3">
                            The update and this repo's edit change the same
                            step. Choose one in the pull request.
                          </p>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </Table>
          </Card>
          {skill && (
            <aside className="grid gap-3">
              <h2 className="text-label flex justify-between">
                Edited here
                <span className="text-ink-faint">Kept on every update</span>
              </h2>
              {skill.patch && (
                <DiffBlock
                  file={skill.name}
                  count=""
                  lines={patchLines(skill.patch)}
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  disabled={action.busy}
                  onClick={() => change("promote")}
                >
                  Use in every repo
                </Button>
                <span className="text-ink-faint">
                  Saves it to the shared skill.
                </span>
                <Button
                  className="ml-auto"
                  variant="bare"
                  disabled={action.busy}
                  onClick={() => change("reset")}
                >
                  Use shared version
                </Button>
              </div>
            </aside>
          )}
        </div>
        {action.error && !confirm && (
          <p role="alert" className="text-danger">
            {action.error}
          </p>
        )}
        {confirm && (
          <Dialog
            open
            onOpenChange={() => {
              if (!action.busy) setConfirm(false);
            }}
          >
            <DialogContent
              title={
                marketplacePath
                  ? "Stop publishing to this repo?"
                  : "Stop updating this repo?"
              }
            >
              <p>
                {marketplacePath
                  ? "The plugins stay in the repo."
                  : "The skills stay in the repo."}
              </p>
              {action.error && (
                <p role="alert" className="text-danger">
                  {action.error}
                </p>
              )}
              <DialogFooter>
                <Button
                  variant="bare"
                  disabled={action.busy}
                  onClick={() => setConfirm(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () => {
                      if (marketplacePath)
                        await mutate("marketplace", z.unknown(), "PUT", {
                          fullName: null,
                        });
                      else await mutate(path, z.unknown(), "DELETE");
                      navigate(parent);
                    })
                  }
                >
                  {marketplacePath ? "Turn off" : "Stop updating"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </section>
    </>
  );
}
