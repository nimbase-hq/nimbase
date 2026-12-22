import { serverDocument } from "../../shared/item-document";
import { Checkbox } from "../components/ui/checkbox";
import {
  PluginFiles,
  RunningFiles,
  pluginSummary,
} from "../components/plugin-files";
import { useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { z } from "zod";
import { retirementNote, session } from "../../shared/skills";
import { request, useResource, ago } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { SkillChecklistRow } from "../components/import-skill";
import { Files, publicSkill, ServerSetup } from "./skill";
const memberSchema = publicSkill.pick({
  kind: true,
  name: true,
  description: true,
  version: true,
  semver: true,
  state: true,
  reason: true,
  replacement: true,
});
const schema = z.object({
  name: z.string(),
  description: z.string(),
  workspace: z.string(),
  updatedAt: z.string(),
  pluginFiles: pluginSummary.optional(),
  skills: z.array(memberSchema),
});
const preview = z.object({
  open: z.boolean(),
  admin: z.boolean().optional(),
  local: z.boolean(),
  taken: z.array(z.string()),
});
const selectionReview = z.object({
  selection: z.string(),
  running: pluginSummary.shape.running.unwrap(),
});
const unavailable = (
  <main className="grid min-h-[80dvh] place-content-center gap-2 text-center">
    <h1 className="text-title font-semibold">This link is not available</h1>
    <p>It was turned off or has expired.</p>
  </main>
);
export default function PublicStack({ resume = false }: { resume?: boolean }) {
  const { token, member } = useParams();
  if (resume) return <Navigate to={"/k/" + token} replace />;
  return <Page key={token + "/" + member} token={token!} member={member} />;
}
function Page({ token, member }: { token: string; member?: string }) {
  const path = "public/stacks/" + token,
    base = "/k/" + token;
  const { data, error } = useResource(path, schema);
  const account = useResource("session", session).data;
  const workspace = account?.workspace;
  const index = data?.skills.findIndex((s) => s.name === member) ?? -1;
  return (
    <>
      <header className="flex h-14 items-center gap-3 px-6">
        <Link to="/" className="mr-auto flex items-center gap-2 font-semibold">
          <img alt="" src="/mark.svg" className="size-5" />
          Nimbase
        </Link>
        {account?.user && (
          <span className="text-ink-faint">
            {account.user.name}
            {workspace && " · " + workspace.name}
          </span>
        )}
        <Link to={account?.user ? "/" : base + "/action/signin"}>
          {account?.user ? "Open Nimbase" : "Sign in"}
        </Link>
      </header>
      {error || (data && member && index < 0)
        ? unavailable
        : data && (
            <main className="mx-auto max-w-4xl space-y-5 px-6 py-12">
              {member ? (
                <>
                  <nav>
                    <Link to={base}>{data.name}</Link> / {member}
                  </nav>
                  <Member
                    path={path + "/skills/" + member}
                    position={
                      index +
                      1 +
                      " of " +
                      data.skills.length +
                      " in " +
                      data.name
                    }
                  />
                </>
              ) : (
                <>
                  <section className="space-y-1">
                    <p className="text-ink-faint">
                      Published by {data.workspace}
                    </p>
                    <h1 className="font-mono text-2xl font-semibold">
                      {data.name}
                    </h1>
                    <p>{data.description}</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="text-ink-faint mr-auto">
                        {data.skills.length > 0 && (
                          <>
                            {data.skills.length}{" "}
                            {data.skills.some(
                              (s) => s.kind && s.kind !== "skill",
                            )
                              ? "items"
                              : "skills"}{" "}
                            ·{" "}
                          </>
                        )}
                        Updated {ago(data.updatedAt)}
                        <PluginFiles summary={data.pluginFiles} source={path} />
                      </div>
                      <Download path={path} />
                      {workspace ? (
                        <Add
                          token={token}
                          data={data}
                          workspace={workspace.name}
                        />
                      ) : (
                        <Button variant="primary" asChild>
                          <Link to={base + "/action/signin"}>
                            Add to Nimbase
                          </Link>
                        </Button>
                      )}
                    </div>
                  </section>
                  {data.skills.length > 0 && (
                    <Card className="overflow-hidden">
                      <table className="w-full text-left [&_td]:px-4 [&_th]:px-4 [&_tr]:h-10">
                        <thead className="text-ink-faint">
                          <tr>
                            <th>Skill</th>
                            <th>What it does</th>
                            <th>Version</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.skills.map((s) => (
                            <tr
                              key={s.name}
                              className="border-line-soft hover:bg-sub relative border-t"
                            >
                              <td className="font-mono">
                                <Link
                                  className="after:absolute after:inset-0"
                                  to={base + "/" + s.name}
                                >
                                  {s.name}{" "}
                                  {s.kind && s.kind !== "skill" && (
                                    <span className="text-ink-faint">
                                      {s.kind === "agent"
                                        ? "Subagent"
                                        : "MCP server"}
                                    </span>
                                  )}
                                </Link>
                              </td>
                              <td>{s.description}</td>
                              <td>
                                {retirementNote(s, true) || "v" + s.semver}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Card>
                  )}
                </>
              )}
            </main>
          )}
    </>
  );
}
function Download({ path }: { path: string }) {
  return (
    <Button asChild>
      <a download href={"/api/" + path + "/download"}>
        Download
      </a>
    </Button>
  );
}
function Member({ path, position }: { path: string; position: string }) {
  const { data, error } = useResource(path, publicSkill);
  return error
    ? unavailable
    : data && (
        <>
          <h1 className="text-title font-mono font-semibold">{data.name}</h1>
          <p>{data.description}</p>
          <div className="flex items-center justify-between">
            <span>
              {retirementNote(data, true) || "v" + data.semver} · {position}
            </span>
            {(!data.kind || data.kind === "skill") && <Download path={path} />}
          </div>
          <div className="grid gap-3">
            {data.kind === "mcp" ? (
              <ServerSetup
                name={data.name}
                server={serverDocument(data.files[0].content)}
              />
            ) : data.kind === "agent" ? (
              <p className="whitespace-pre-wrap">{data.instructions}</p>
            ) : (
              <Files data={data} source={path} />
            )}
          </div>
        </>
      );
}
function Add({
  token,
  data,
  workspace,
}: {
  token: string;
  data: z.infer<typeof schema>;
  workspace: string;
}) {
  const path = "imports/stack/" + token;
  const { data: info, error } = useResource(path, preview);
  const [names, select] = useState<string[]>([]),
    [name, rename] = useState(data.name),
    [open, show] = useState(false);
  const [allow, setAllow] = useState(false);
  const partial = names.length > 0 && names.length !== data.skills.length;
  const selection = new URLSearchParams(
    names.map((name) => ["member", name]),
  ).toString();
  const review = useResource(
    open && partial ? path + "?" + selection : null,
    selectionReview,
  );
  const running = partial
    ? review.data?.selection === selection
      ? review.data.running
      : undefined
    : data.pluginFiles?.running;
  const action = useAction();
  if (error) return <span role="alert">{error}</span>;
  if (info?.local)
    return info.open ? (
      <Button asChild>
        <Link to={"/stacks/" + data.name}>Open stack</Link>
      </Button>
    ) : null;
  return (
    <>
      <Button
        variant="primary"
        disabled={!info}
        onClick={() => {
          select(
            data.skills
              .map((s) => s.name)
              .filter((n) => !info?.taken.includes(n)),
          );
          setAllow(false);
          show(true);
        }}
      >
        Add to {workspace}
      </Button>
      <Dialog open={open} onOpenChange={show}>
        <DialogContent title={"Add to " + workspace}>
          <label>
            Stack name
            <Input value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          {data.skills.length > 0 && (
            <div className="max-h-[50dvh] overflow-auto">
              {data.skills.map((s) => (
                <SkillChecklistRow
                  key={s.name}
                  skill={{ name: s.name, description: s.description }}
                  available={!info?.taken.includes(s.name)}
                  busy={action.busy}
                  checked={names.includes(s.name)}
                  label={
                    info?.taken.includes(s.name) ? "Name taken" : undefined
                  }
                  onToggle={(on) => {
                    setAllow(false);
                    select(
                      on
                        ? [...names, s.name]
                        : names.filter((n) => n !== s.name),
                    );
                  }}
                />
              ))}
            </div>
          )}
          {running?.fingerprint && (
            <>
              <p>Runs code on your computer: {running.description}.</p>
              <RunningFiles groups={running.summary} />
              {info?.admin ? (
                <label>
                  <Checkbox
                    checked={allow}
                    onChange={(e) => setAllow(e.target.checked)}
                  />{" "}
                  Let this code run for everyone who uses the stack
                </label>
              ) : (
                <p>An admin needs to import it.</p>
              )}
            </>
          )}
          {(action.error || (partial && review.error)) && (
            <p role="alert">{action.error || review.error}</p>
          )}
          <DialogFooter className="justify-end gap-2">
            <Button onClick={() => show(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={
                action.busy ||
                (partial && !running) ||
                (data.skills.length > 0 && !names.length) ||
                !name ||
                (!!running?.fingerprint && !allow)
              }
              onClick={() =>
                action.run(async () => {
                  const result = await request(
                    path,
                    z.object({ stack: z.string() }),
                    "POST",
                    {
                      name,
                      names,
                      ...(allow
                        ? {
                            allow_code: true,
                            fingerprint: running?.fingerprint,
                          }
                        : {}),
                    },
                  );
                  location.assign("/stacks/" + result.stack);
                })
              }
            >
              {action.busy
                ? "Adding…"
                : data.skills.length === 0
                  ? "Add stack"
                  : "Add " +
                    names.length +
                    (names.length === 1 ? " skill" : " skills")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
