import { Findings } from "../components/security";
import {
  agentMetadata,
  serverDocument,
  serverConfig,
} from "../../shared/item-document";
import { CommandBlock } from "../components/ui/command-block";
import { PullRequest } from "./stack-repos";
import { Needs } from "../components/needs";
import { Tag } from "../components/ui/tag";
import { GitHubMark } from "../components/ui/github-mark";
import { History } from "./history";
import { Tabs, TabsList, TabsPanel, TabsTrigger } from "../components/ui/tabs";
import { PageHeader } from "../components/page-header";
import { Fragment, useState } from "react";
import { z } from "zod";
import { byFolder, fileSize } from "../lib/file-list";
import { Download, Ellipsis } from "lucide-react";
import { useAction } from "../lib/action";
import { Share, grantName } from "../components/share";
import { IconButton } from "../components/ui/icon-button";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import {
  Menu,
  MenuTrigger,
  MenuContent,
  MenuItem,
  MenuSeparator,
} from "../components/ui/menu";
import { ListRow } from "../components/ui/list-row";
import { useMatch, useNavigate, useParams } from "react-router";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Link } from "react-router";
import {
  retirementNote,
  skillList,
  skillAccess,
  skillDetail,
} from "../../shared/skills";
import { request, ago, useResource } from "../lib/api";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { SkillEditor } from "../components/skill-editor";
export default function Skill() {
  const { name } = useParams();
  return <Detail key={name} name={name!} />;
}
function Detail({ name }: { name: string }) {
  const { data, setData, error } = useResource(
    "skills/" + encodeURIComponent(name),
    skillDetail,
  );
  const access = useResource(
    "skills/" + encodeURIComponent(name) + "/access",
    skillAccess,
  );
  const [sharing, share] = useState(false);
  const [deleting, confirm] = useState(false);
  const [message, setMessage] = useState("");
  const action = useAction();
  const history = useMatch("/skills/:name/history");
  const navigate = useNavigate();

  const [editing, setEditing] = useState(false);

  const [deprecating, setDeprecating] = useState(false);
  const choices = useResource(deprecating ? "skills" : null, skillList);
  const editable = (access.data?.level ?? data?.access) === "edit";
  const regular = !data?.kind || data.kind === "skill";
  const meta =
    data?.kind === "agent" ? agentMetadata(data.files[0].content) : null;
  const server =
    data?.kind === "mcp" ? serverDocument(data.files[0].content) : null;
  const archived = data?.state === "archived";
  function changeState(
    input:
      | { state: "active" | "archived" }
      | { state: "deprecated"; reason: string; replacement?: string },
  ) {
    return action.run(async () => {
      const result = await request(
        "skills/" + name + "/state",
        skillDetail,
        "PUT",
        input,
      );
      setData(result);
      setDeprecating(false);
    });
  }
  return (
    <>
      <PageHeader>
        <Breadcrumb
          parents={[{ href: "/", label: "Skills" }]}
          current={{ label: name, mono: true }}
        />
      </PageHeader>
      {!data ? (
        <p className="p-6">{error}</p>
      ) : (
        <>
          <div className="px-6 pt-5">
            <header className="mb-5 flex flex-wrap items-center gap-3">
              <div className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-title font-mono font-semibold break-all">
                    {name}
                  </h1>
                  {!regular && (
                    <span className="text-ink-faint">
                      {meta ? "Subagent" : "MCP server"}
                    </span>
                  )}
                  {server && "command" in server && <Tag>Runs code</Tag>}
                  {data.state === "deprecated" && <Tag>Deprecated</Tag>}
                  {archived && <Tag>Archived</Tag>}
                  {data.source?.needsReview && <Tag>Needs review</Tag>}
                  {data.source && !data.source.writeBack && (
                    <Tag>Read-only</Tag>
                  )}
                  {data.offStack && (
                    <Tag title={data.offStack + " is off"}>
                      Off for your agents
                    </Tag>
                  )}
                </div>
                <p>{data.description}</p>
                {message && <p role="status">{message}</p>}
                {!deleting && action.error && (
                  <p role="alert">{action.error}</p>
                )}
                <p className="text-label text-ink-faint">
                  v{data.semver} ·{" "}
                  {data.authorAgent
                    ? `${data.authorName.trim().split(/\s+/)[0]}'s agent`
                    : data.authorName}{" "}
                  · {ago(data.createdAt)}
                  {regular && data.usage && (
                    <>
                      {" "}
                      ·{" "}
                      {data.usage.total > 0
                        ? `${data.usage.total} ${data.usage.total === 1 ? "use" : "uses"} in 30 days`
                        : data.usage.lastUsed
                          ? "No uses in 30 days"
                          : "No uses yet"}
                    </>
                  )}
                </p>
              </div>
              {!archived &&
                (data.source && !data.source.writeBack ? (
                  <Button asChild>
                    <a href={data.source.url}>Edit on GitHub</a>
                  </Button>
                ) : (
                  (access.data?.level ?? data.access) === "edit" && (
                    <Button onClick={() => setEditing(true)}>Edit</Button>
                  )
                ))}
              {!archived && access.data?.canChangeAccess && (
                <Button variant="primary" onClick={() => share(true)}>
                  Share
                </Button>
              )}
              <SkillMenu
                download={
                  regular ? "/api/skills/" + name + "/download" : undefined
                }
                deprecate={
                  editable && !archived && data.state !== "deprecated"
                    ? () => setDeprecating(true)
                    : undefined
                }
                archive={
                  editable &&
                  !archived &&
                  (!data.source || data.source.canArchive)
                    ? () => changeState({ state: "archived" })
                    : undefined
                }
                remove={
                  (!data.source || (archived && data.source.canArchive)) &&
                  access.data?.canDelete
                    ? () => confirm(true)
                    : undefined
                }
              />
            </header>
            {(archived || data.state === "deprecated") && (
              <RetirementNotice
                data={data}
                busy={action.busy}
                restore={
                  editable ? () => changeState({ state: "active" }) : undefined
                }
              />
            )}
            {deprecating && (
              <DeprecateDialog
                name={name}
                choices={(choices.data ?? [])
                  .filter(
                    (s) =>
                      (s.kind ?? "skill") === (data.kind ?? "skill") &&
                      s.name !== name &&
                      s.state !== "archived",
                  )
                  .map((s) => s.name)}
                close={() => setDeprecating(false)}
                submit={(reason, replacement) =>
                  changeState({
                    state: "deprecated",
                    reason,
                    replacement: replacement || undefined,
                  })
                }
                busy={action.busy}
                error={action.error || choices.error}
              />
            )}
            {data.scan && (
              <Card className="grid gap-2 p-4">
                <h2 className="font-medium">
                  {
                    {
                      pending: "Awaiting admin approval",
                      rejected: "Rejected by an admin",
                      approved: "Approved by an admin",
                      warning: "Security warnings",
                    }[data.scan.status]
                  }{" "}
                  · v{data.semver}
                </h2>
                {["pending", "rejected"].includes(data.scan.status) && (
                  <p>
                    Agents cannot use this version. They keep the last released
                    version, if available.
                  </p>
                )}
                <Findings findings={data.scan.findings} />
              </Card>
            )}
            <Tabs
              value={history ? "History" : "Files"}
              onValueChange={(v) =>
                navigate(
                  "/skills/" + name + (v === "History" ? "/history" : ""),
                )
              }
            >
              <TabsList>
                <TabsTrigger value="Files">
                  {meta ? "Instructions" : server ? "Setup" : "Files"}
                </TabsTrigger>
                <TabsTrigger value="History">History</TabsTrigger>
              </TabsList>
              <TabsPanel value="History" className="py-5">
                <History
                  name={name}
                  branch={data.source?.branch}
                  edit={
                    !archived &&
                    (!data.source || data.source.writeBack === true) &&
                    (access.data?.level ?? data.access) === "edit"
                  }
                  restored={(saved) => setData({ ...saved, usage: data.usage })}
                />
              </TabsPanel>
              <TabsPanel value="Files" className="py-5">
                <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
                  {meta ? (
                    <article className="min-w-0 flex-1">
                      <Markdown skipHtml>{data.instructions}</Markdown>
                    </article>
                  ) : server ? (
                    <ServerSetup name={name} server={server} />
                  ) : (
                    <Files data={data} source={"skills/" + data.name} />
                  )}
                  <aside className="min-w-0 lg:w-72 [&>section]:mb-6">
                    {regular && <Needs needs={data.needs} />}
                    {meta && (
                      <>
                        <section>
                          <h2 className="text-caption text-ink-faint font-medium">
                            Tools
                          </h2>
                          <code>{meta.tools || "All tools"}</code>
                        </section>
                        <section>
                          <h2 className="text-caption text-ink-faint font-medium">
                            Model
                          </h2>
                          <code>{meta.model || "Agent's default"}</code>
                        </section>
                      </>
                    )}
                    {server && (
                      <section>
                        <h2 className="text-caption text-ink-faint font-medium">
                          Secrets it needs
                        </h2>
                        {server.secrets.map((s) => (
                          <p key={s.name}>
                            <code>{s.name}</code> {s.hint}
                          </p>
                        ))}
                      </section>
                    )}
                    <section>
                      <h2 className="text-caption text-ink-faint font-medium">
                        Shared with
                      </h2>
                      {access.error && (
                        <p className="text-danger">{access.error}</p>
                      )}
                      {access.data?.grants.length === 0 &&
                        !access.data.link && (
                          <ListRow
                            className="-mx-2"
                            title={data.createdByMe ? "Only you" : "Not shared"}
                          />
                        )}
                      {access.data?.grants.map((g) => (
                        <ListRow
                          key={g.kind + g.id}
                          className="-mx-2"
                          title={grantName(g)}
                          meta={g.pending ? g.detail : undefined}
                          trailing={
                            <span className="text-label text-ink-faint">
                              Can {g.level}
                            </span>
                          }
                        />
                      ))}
                      {access.data?.link && (
                        <ListRow
                          className="-mx-2"
                          title="Anyone with the link"
                          trailing={
                            <span className="text-label text-ink-faint">
                              Can view
                            </span>
                          }
                        />
                      )}
                    </section>
                    {!regular && (
                      <section>
                        <h2 className="text-caption text-ink-faint font-medium">
                          In stacks
                        </h2>
                        {data.stacks?.map((stack) => (
                          <ListRow
                            key={stack}
                            title={<Link to={"/stacks/" + stack}>{stack}</Link>}
                          />
                        ))}
                      </section>
                    )}
                    {(data.source || data.origin) && (
                      <section>
                        <h2 className="text-caption text-ink-faint font-medium">
                          {data.source ? "Lives in" : "Imported from"}
                        </h2>
                        <ListRow
                          className="-mx-2"
                          leading={<GitHubMark className="text-ink-faint" />}
                          title={
                            <a
                              href={data.source?.url ?? data.origin?.url}
                              className="text-label font-mono break-words hover:underline"
                            >
                              {data.source?.fullName ?? data.origin?.repo}
                            </a>
                          }
                          meta={
                            data.source?.writeBack
                              ? "Edits go to the repo by pull request"
                              : data.source
                                ? (data.source.folder || ".") +
                                  " on " +
                                  data.source.branch
                                : data.origin &&
                                  (decodeURIComponent(
                                    new URL(data.origin.url).pathname
                                      .split("/")
                                      .slice(5)
                                      .join("/"),
                                  ) || ".") +
                                    " at " +
                                    data.origin.sha.slice(0, 7)
                          }
                          trailing={
                            data.source?.needsReview && data.source.prUrl ? (
                              <PullRequest pr={data.source.prUrl} />
                            ) : (
                              !archived &&
                              regular &&
                              data.origin &&
                              data.access === "edit" && (
                                <Button
                                  aria-label="Update from GitHub"
                                  disabled={action.busy}
                                  onClick={() =>
                                    action.run(async () => {
                                      const result = await request(
                                        "skills/" +
                                          name +
                                          "/update-from-origin",
                                        z.object({ message: z.string() }),
                                        "POST",
                                      );
                                      setMessage(result.message);
                                      setData(
                                        await request(
                                          "skills/" + name,
                                          skillDetail,
                                        ),
                                      );
                                    })
                                  }
                                >
                                  Update
                                </Button>
                              )
                            )
                          }
                        />
                      </section>
                    )}
                  </aside>
                </div>
              </TabsPanel>
            </Tabs>
          </div>
          {sharing && access.data && (
            <Share
              name={name}
              access={access.data}
              update={access.setData}
              close={() => share(false)}
            />
          )}
          {deleting && (
            <Dialog open onOpenChange={() => confirm(false)}>
              <DialogContent title={"Delete " + name + "?"}>
                <p>
                  This removes the skill and its history
                  {access.data?.grants.length === 0 && !access.data.link
                    ? "."
                    : " for everyone."}
                </p>
                {action.error && (
                  <p role="alert" className="text-danger">
                    {action.error}
                  </p>
                )}
                <DialogFooter>
                  <Button variant="bare" onClick={() => confirm(false)}>
                    Cancel
                  </Button>
                  <Button
                    disabled={action.busy}
                    variant="danger"
                    onClick={() =>
                      action.run(async () => {
                        await request("skills/" + name, z.unknown(), "DELETE");
                        navigate("/");
                      })
                    }
                  >
                    Delete
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
          {editing && (
            <SkillEditor
              skill={data}
              close={() => setEditing(false)}
              saved={(s) => {
                setData({ ...s, usage: data.usage });
                setEditing(false);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

export function SkillMenu({
  download,
  archive,
  deprecate,
  remove,
}: {
  download?: string;
  archive?: () => void;
  deprecate?: () => void;
  remove?: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton aria-label="More">
          <Ellipsis />
        </IconButton>
      </MenuTrigger>
      <MenuContent align="end">
        {download && (
          <MenuItem asChild>
            <a download href={download}>
              Download
            </a>
          </MenuItem>
        )}
        {(deprecate || archive) && (
          <>
            <MenuSeparator />
            {deprecate && <MenuItem onSelect={deprecate}>Deprecate…</MenuItem>}
            {archive && <MenuItem onSelect={archive}>Archive</MenuItem>}
          </>
        )}
        {remove && <MenuSeparator />}
        {remove && (
          <MenuItem danger onSelect={remove}>
            Delete skill
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
export function RetirementNotice({
  data,
  busy,
  restore,
}: {
  data: Pick<
    z.infer<typeof skillDetail>,
    "state" | "replacement" | "reason" | "stateChangedAt" | "stateChangedBy"
  >;
  busy?: boolean;
  restore?: () => void;
}) {
  const archived = data.state === "archived";
  return (
    <section className="rounded-card bg-sub text-label mb-5 flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <p>
        {archived
          ? "Archived. Hidden from lists and search, and not sent to agents, laptops or repos."
          : data.reason}
        {data.replacement && (
          <>
            {" "}
            Use{" "}
            <Link
              className="font-mono underline"
              to={"/skills/" + data.replacement}
            >
              {data.replacement}
            </Link>{" "}
            instead.
          </>
        )}
      </p>
      <div className="text-label text-ink-faint flex items-center gap-2">
        {data.stateChangedBy && data.stateChangedBy + " · "}
        {data.stateChangedAt && ago(data.stateChangedAt)}
        {restore && (
          <Button
            variant={archived ? "default" : "bare"}
            disabled={busy}
            onClick={restore}
          >
            {archived ? "Restore" : "Undo"}
          </Button>
        )}
      </div>
    </section>
  );
}
export function DeprecateDialog({
  name,
  choices,
  close,
  submit,
  busy,
  error,
}: {
  name: string;
  choices: string[];
  close: () => void;
  submit: (reason: string, replacement: string) => void;
  busy?: boolean;
  error?: string;
}) {
  const [reason, setReason] = useState("");
  const [replacement, setReplacement] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent title={"Deprecate " + name + "?"}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(reason, replacement);
          }}
        >
          <p className="text-label text-ink-faint">
            It keeps working. People and agents see your note.
          </p>
          <label className="text-label grid gap-1.5">
            Reason
            <Input
              required
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="text-label space-y-1.5">
            Use instead <span className="text-ink-faint">Optional</span>
            <Select
              aria-label="Use instead"
              size="md"
              className="w-full justify-between"
              value={replacement}
              onChange={setReplacement}
              options={[
                { value: "", label: "None" },
                ...choices.map((value) => ({ value, label: value })),
              ]}
            />
          </div>
          {error && <p role="alert">{error}</p>}
          <DialogFooter className="justify-end gap-2">
            <Button variant="bare" onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !reason.trim()}
            >
              Deprecate
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export const publicSkill = skillDetail.pick({
  kind: true,
  name: true,
  description: true,
  version: true,
  semver: true,
  state: true,
  reason: true,
  replacement: true,
  createdAt: true,
  instructions: true,
  files: true,
  attachments: true,
});
export function Files({
  data,
  source,
}: {
  source: string;
  data: Pick<
    z.infer<typeof publicSkill>,
    "instructions" | "files" | "attachments"
  >;
}) {
  const [path, setPath] = useState("SKILL.md");
  const download = useAction();
  const shown = data?.files.find((f) => f.path === path)?.content ?? "";
  return (
    <>
      {" "}
      <nav
        aria-label="Files"
        className="flex flex-wrap gap-0.5 lg:grid lg:w-58 lg:shrink-0"
      >
        {Array.from(
          byFolder(
            [...data.files, ...(data.attachments ?? [])].sort(
              (a, b) =>
                Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md") ||
                a.path.localeCompare(b.path),
            ),
            (f) => f.path,
          ),
          ([folder, files]) => (
            <Fragment key={folder}>
              {folder && (
                <span className="text-label text-ink-faint flex h-7 items-center truncate px-2 font-mono">
                  {folder}
                </span>
              )}
              {files.map((f) =>
                "content" in f ? (
                  <Button
                    key={f.path}
                    variant="bare"
                    className={
                      "text-label h-7 min-w-0 justify-start font-mono " +
                      (folder ? "pl-5 " : "") +
                      (path === f.path ? "bg-accent-tint" : "")
                    }
                    aria-pressed={path === f.path}
                    aria-label={f.path}
                    title={f.path}
                    onClick={() => setPath(f.path)}
                  >
                    <span className="min-w-0 truncate">
                      {f.path.slice(folder.length)}
                    </span>
                  </Button>
                ) : (
                  <div
                    key={f.path}
                    className="flex h-7 min-w-0 items-center gap-2 pr-2 pl-5"
                  >
                    <span
                      title={f.path}
                      className="text-label min-w-0 flex-1 truncate font-mono"
                    >
                      {f.path.slice(folder.length)}
                    </span>
                    <span className="text-caption text-ink-faint">
                      {fileSize(f.size)}
                    </span>
                    <a
                      aria-label="Download"
                      title="Download"
                      download={f.path.split("/").at(-1)}
                      onClick={(event) => {
                        event.preventDefault();
                        const href = event.currentTarget.href;
                        void download.run(async () => {
                          const response = await fetch(href, {
                            credentials: "same-origin",
                          });
                          if (!response.ok)
                            throw new Error("Attachment download failed.");
                          const bytes = await response.arrayBuffer();
                          const hash = Array.from(
                            new Uint8Array(
                              await crypto.subtle.digest("SHA-256", bytes),
                            ),
                            (b) => b.toString(16).padStart(2, "0"),
                          ).join("");
                          if (hash !== f.hash || bytes.byteLength !== f.size)
                            throw new Error("Attachment hash mismatch.");
                          const link = document.createElement("a");
                          link.href = URL.createObjectURL(new Blob([bytes]));
                          link.download = f.path.split("/").at(-1)!;
                          link.click();
                          setTimeout(() => URL.revokeObjectURL(link.href), 0);
                        });
                      }}
                      key={f.path}
                      href={"/api/" + source + "/attachments/" + f.hash}
                    >
                      <Download size={14} />
                    </a>
                  </div>
                ),
              )}
            </Fragment>
          ),
        )}
        {download.error && <p role="alert">{download.error}</p>}
      </nav>
      <Card className="min-w-0 flex-1 p-6">
        {path.endsWith(".md") ? (
          <article className="[&_h1]:text-title [&_code]:bg-sub [&_code]:rounded-tag [&_pre]:bg-sub [&_pre]:rounded-control [&_td]:border-line-soft space-y-1.5 leading-relaxed [&_code]:px-1 [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-auto [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_td]:border-t [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_td:first-child]:pl-0 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium [&_th:first-child]:pl-0 [&_ul]:list-disc [&_ul]:pl-5">
            <Markdown skipHtml remarkPlugins={[remarkGfm]}>
              {path === "SKILL.md" ? data.instructions : shown}
            </Markdown>
          </article>
        ) : (
          <pre className="overflow-auto font-mono">{shown}</pre>
        )}
      </Card>
    </>
  );
}
export function PublicSkill() {
  const { token } = useParams();
  return <PublicDetail key={token} token={token!} />;
}
function PublicDetail({ token }: { token: string }) {
  const path = "public/skills/" + encodeURIComponent(token);
  const { data, error } = useResource(path, publicSkill);
  if (!data)
    return error ? (
      <main className="grid min-h-dvh place-items-center">
        <Card className="grid w-80 gap-4 p-6">
          <img alt="Nimbase" src="/mark.svg" className="size-6" />
          <p role="alert">This link is no longer valid.</p>
          <Button asChild>
            <a href="/">Go to Nimbase</a>
          </Button>
        </Card>
      </main>
    ) : null;
  return (
    <>
      <header className="border-line-soft flex h-12 items-center gap-3 border-b px-6">
        <a href="/">
          <img src="/mark.svg" alt="Nimbase" className="size-6" />
        </a>
        <h1 className="font-mono">{data.name}</h1>
      </header>
      <main className="space-y-4 p-6">
        <p>{data.description}</p>
        <p className="text-ink-faint">
          {retirementNote(data, true) || "v" + data.semver} ·{" "}
          {ago(data.createdAt)}
        </p>
        <Button asChild>
          <a download href={"/api/" + path + "/download"}>
            Download
          </a>
        </Button>
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <Files data={data} source={path} />
        </div>
      </main>
    </>
  );
}

export function ServerSetup({
  name,
  server,
}: {
  name: string;
  server: ReturnType<typeof serverDocument>;
}) {
  const [agent, setAgent] = useState("Claude Code");
  const remote = server.url !== undefined;
  const address = remote ? server.url : server.command;
  const quote = (s: string) =>
    /^[a-z0-9:/._-]+$/i.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'";
  const claude = agent === "Claude Code";
  const json = agent === "Cursor" || agent === "VS Code";
  const env = server.secrets
    .map((s) => (claude ? " -e " : " --env ") + s.name + "=your-token")
    .join("");
  const snippet = json
    ? JSON.stringify(
        {
          [agent === "Cursor" ? "mcpServers" : "servers"]: {
            [name]: serverConfig(server, false, "your-token"),
          },
        },
        null,
        2,
      )
    : remote
      ? claude
        ? "claude mcp add --transport http " + name + " " + quote(address)
        : "codex mcp add " + name + " --url " + quote(address)
      : (claude
          ? "claude mcp add " + name + " --scope user"
          : "codex mcp add " + name) +
        env +
        " -- " +
        address;
  return (
    <section className="grid min-w-0 flex-1 gap-3">
      <h2 className="text-caption text-ink-faint font-medium">
        {remote ? "Web address" : "Command"}
      </h2>
      <CommandBlock command={address} prompt={false} />
      <div className="text-caption text-ink-faint mt-3 flex justify-between">
        <h2>Add it to your agent</h2>
        <span>A stack that has it adds it for you</span>
      </div>
      <Tabs value={agent} onValueChange={setAgent}>
        <TabsList>
          {["Claude Code", "Codex", "Cursor", "VS Code"].map((a) => (
            <TabsTrigger key={a} value={a}>
              {a}
            </TabsTrigger>
          ))}
        </TabsList>
        {json && (
          <p>
            {agent === "Cursor" ? "~/.cursor/mcp.json" : ".vscode/mcp.json"}
          </p>
        )}
        <CommandBlock
          className="mt-3 whitespace-pre-wrap"
          command={snippet}
          prompt={!json}
          wrap
        />
      </Tabs>
      {server.secrets.length > 0 &&
        (remote ? (
          server.secrets.map((s) => (
            <p key={s.name}>Set {s.name} where the server expects it.</p>
          ))
        ) : (
          <p>Put your own token in place of your-token.</p>
        ))}
    </section>
  );
}
