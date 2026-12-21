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
} from "../components/ui/menu";
import { ListRow } from "../components/ui/list-row";
import { useMatch, useNavigate, useParams } from "react-router";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { skillAccess, skillDetail } from "../../shared/skills";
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
                  {data.usage && (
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
              {data.source && !data.source.writeBack ? (
                <Button asChild>
                  <a href={data.source.url}>Edit on GitHub</a>
                </Button>
              ) : (
                (access.data?.level ?? data.access) === "edit" && (
                  <Button onClick={() => setEditing(true)}>Edit</Button>
                )
              )}
              {access.data?.canChangeAccess && (
                <Button variant="primary" onClick={() => share(true)}>
                  Share
                </Button>
              )}
              <Menu>
                <MenuTrigger asChild>
                  <IconButton aria-label="More">
                    <Ellipsis />
                  </IconButton>
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem asChild>
                    <a download href={"/api/skills/" + name + "/download"}>
                      Download
                    </a>
                  </MenuItem>
                  {!data.source && access.data?.canDelete && (
                    <MenuItem danger onSelect={() => confirm(true)}>
                      Delete skill
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            </header>
            <Tabs
              value={history ? "History" : "Files"}
              onValueChange={(v) =>
                navigate(
                  "/skills/" + name + (v === "History" ? "/history" : ""),
                )
              }
            >
              <TabsList>
                <TabsTrigger value="Files">Files</TabsTrigger>
                <TabsTrigger value="History">History</TabsTrigger>
              </TabsList>
              <TabsPanel value="History" className="py-5">
                <History
                  name={name}
                  branch={data.source?.branch}
                  edit={
                    (!data.source || data.source.writeBack === true) &&
                    (access.data?.level ?? data.access) === "edit"
                  }
                  restored={(saved) => setData({ ...saved, usage: data.usage })}
                />
              </TabsPanel>
              <TabsPanel value="Files" className="py-5">
                <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
                  <Files data={data} source={"skills/" + data.name} />
                  <aside className="min-w-0 lg:w-72 [&>section]:mb-6">
                    <Needs needs={data.needs} />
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

export const publicSkill = skillDetail.pick({
  name: true,
  description: true,
  version: true,
  semver: true,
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
          v{data.semver} · {ago(data.createdAt)}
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
