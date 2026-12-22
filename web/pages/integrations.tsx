import {
  Marketplace,
  marketplaceState,
  marketplaceChoices,
} from "./marketplace";
import { z } from "zod";
import { Fragment, useContext, useEffect, useState } from "react";
import { Account } from "../session";
import { PageHeader } from "../components/page-header";
import { GitHubMark } from "../components/ui/github-mark";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import {
  Table,
  TableHead,
  TableHeaderRow,
  TableRow,
  TableCell,
} from "../components/ui/table";
import { ago, request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { Link } from "react-router";
import { PullRequest } from "./stack-repos";
import { IconButton } from "../components/ui/icon-button";
import {
  Menu,
  MenuCheckboxItem,
  MenuSeparator,
  MenuTrigger,
  MenuContent,
  MenuItem,
} from "../components/ui/menu";
import { Layers, Ellipsis } from "lucide-react";
import { Tag } from "../components/ui/tag";
import { Select } from "../components/ui/select";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { SubjectPicker } from "../components/share";
import {
  connectionPreview,
  skillAccess,
  skillName,
  repoProblems,
} from "../../shared/skills";
const installations = z.array(
  z.object({
    installationId: z.string(),
    account: z.string(),
    repos: z.array(
      z.object({
        id: z.string().nullable(),
        repoId: z.string(),
        fullName: z.string(),
        writeBack: z.boolean().default(false),
        unsent: z.number().default(0),
        prUrl: z.string().nullish(),
        lastError: z.string().nullish(),
        status: z
          .enum([
            "up to date",
            "needs review",
            "edits not sent",
            "pull request open",
          ])
          .default("up to date"),
        skillCount: z.number(),
        syncedAt: z.string().nullable(),
        problems: repoProblems,
        legacy: z.boolean().optional(),
        stacks: z
          .array(
            z.object({
              name: z.string(),
              skillCount: z.number(),
              audience: z.string().nullable(),
              owner: z.string().nullable().optional(),
            }),
          )
          .default([]),
        warnings: z.array(z.string()).default([]),
      }),
    ),
  }),
);
export function Integrations() {
  const session = useContext(Account)?.session;
  if (!session?.githubEnabled || session.workspace?.role !== "admin")
    return <PageHeader>Page not found</PageHeader>;
  return (
    <>
      <PageHeader>Integrations</PageHeader>
      <GitHubAccounts />
    </>
  );
}
function InstallLink({
  children,
  primary = false,
}: {
  children: string;
  primary?: boolean;
}) {
  return (
    <Button variant={primary ? "primary" : "default"} asChild>
      <a href="/api/github/install">{children}</a>
    </Button>
  );
}
function GitHubAccounts() {
  const [connecting, setConnecting] = useState<RepoTarget>();
  const [revision, refresh] = useState(0);
  const { data, error } = useResource("github/repos", installations, revision);

  const choices = useResource(
    "marketplace/available",
    marketplaceChoices,
    revision,
  );
  const market = useResource("marketplace", marketplaceState, revision);
  const [selected, select] = useState<{
    id: string;
    name: string;
    count: number;
  }>();
  const [toggle, setToggle] = useState<{
    id: string;
    name: string;
    on: boolean;
    unsent: number;
  }>();
  const [message] = useState(() => {
    const flag = new URLSearchParams(window.location.search).get("github");
    return !flag
      ? ""
      : flag === "pending"
        ? "Approval pending."
        : flag === "connected"
          ? "GitHub connected."
          : "GitHub connection failed.";
  });
  const action = useAction();
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("github")) return;
    url.searchParams.delete("github");
    window.history.replaceState(window.history.state, "", url);
  }, []);
  function change(path: string, method: string, body?: unknown) {
    void action.run(async () => {
      await request("github/repos" + path, z.unknown(), method, body);
      select(undefined);
      setToggle(undefined);
      refresh((v) => v + 1);
    });
  }
  return (
    <section className="grid max-w-200 gap-4 p-6">
      {data?.length === 0 && (
        <Card className="flex items-center gap-3 p-4">
          <GitHubMark large />
          <div className="flex-1">
            <h2 className="font-semibold">GitHub</h2>
            <p className="text-ink-faint">Keep skills in a GitHub repo</p>
          </div>
          <InstallLink primary>Connect GitHub</InstallLink>
        </Card>
      )}
      {!!data?.length && (
        <div className="flex items-center justify-between">
          <h2 className="text-lead font-semibold">GitHub</h2>
          <InstallLink>Add account</InstallLink>
        </div>
      )}
      {data?.map((i) => (
        <Card key={i.installationId} className="overflow-x-auto">
          <header className="flex items-center gap-3 p-4">
            <GitHubMark large />
            <span className="flex-1 font-semibold">{i.account}</span>
            <InstallLink>Choose repos</InstallLink>
          </header>
          <Table>
            <thead>
              <TableHeaderRow>
                {["Repo", "Stacks", "Status", ""].map((label) => (
                  <TableHead key={label}>{label}</TableHead>
                ))}
              </TableHeaderRow>
            </thead>
            <tbody>
              {[...i.repos]
                .sort((a, b) => Number(!!b.id) - Number(!!a.id))
                .map((r) => (
                  <Fragment key={r.repoId}>
                    <TableRow>
                      <TableCell
                        className={
                          r.id ? "font-mono" : "text-ink-faint font-mono"
                        }
                      >
                        {r.fullName}
                      </TableCell>
                      <TableCell>
                        {r.id && !r.legacy ? r.stacks.length : "–"}
                      </TableCell>

                      <TableCell
                        className={r.problems.length ? "" : "text-ink-faint"}
                      >
                        {r.writeBack ? (
                          <span
                            className={
                              r.status === "needs review" ||
                              r.status === "edits not sent"
                                ? "text-ink font-medium"
                                : undefined
                            }
                          >
                            {r.status[0].toUpperCase() + r.status.slice(1)}
                          </span>
                        ) : market.data?.fullName === r.fullName ? (
                          "Marketplace"
                        ) : !r.id ? (
                          "Not connected"
                        ) : r.problems.length ? (
                          r.problems.length +
                          (r.problems.length === 1
                            ? " folder skipped"
                            : " folders skipped")
                        ) : r.syncedAt ? (
                          "Synced " + ago(r.syncedAt)
                        ) : (
                          "–"
                        )}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {r.id ? (
                          <>
                            {r.legacy && (
                              <Button
                                variant="bare"
                                onClick={() =>
                                  setConnecting({
                                    legacy: true,
                                    installationId: i.installationId,
                                    repoId: r.repoId,
                                    fullName: r.fullName,
                                  })
                                }
                              >
                                Make stacks
                              </Button>
                            )}
                            {r.prUrl && <PullRequest pr={r.prUrl} />}
                            <Button
                              variant="bare"
                              disabled={action.busy}
                              onClick={() =>
                                change("/" + r.id + "/sync", "POST")
                              }
                            >
                              Sync now
                            </Button>
                            <Menu>
                              <MenuTrigger asChild>
                                <IconButton
                                  className="inline-grid align-middle"
                                  aria-label="More"
                                  disabled={action.busy}
                                >
                                  <Ellipsis />
                                </IconButton>
                              </MenuTrigger>
                              <MenuContent align="end">
                                <MenuCheckboxItem
                                  checked={r.writeBack}
                                  onSelect={() => {
                                    if (r.writeBack && !r.unsent)
                                      change("/" + r.id, "PATCH", {
                                        writeBack: false,
                                      });
                                    else
                                      setToggle({
                                        id: r.id!,
                                        name: r.fullName,
                                        on: !r.writeBack,
                                        unsent: r.unsent,
                                      });
                                  }}
                                >
                                  Two-way sync
                                </MenuCheckboxItem>
                                <MenuSeparator />
                                <MenuItem
                                  danger
                                  onSelect={() =>
                                    select({
                                      id: r.id!,
                                      name: r.fullName,
                                      count: r.skillCount,
                                    })
                                  }
                                >
                                  Disconnect
                                </MenuItem>
                              </MenuContent>
                            </Menu>
                          </>
                        ) : market.data?.fullName === r.fullName ? null : (
                          <Button
                            disabled={action.busy}
                            onClick={() =>
                              setConnecting({
                                fullName: r.fullName,
                                installationId: i.installationId,
                                repoId: r.repoId,
                              })
                            }
                          >
                            Connect
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                    {r.writeBack && r.status === "edits not sent" && (
                      <TableRow>
                        <TableCell colSpan={4} className="text-ink-faint">
                          {r.lastError ||
                            "GitHub did not respond. Nimbase will try again."}
                        </TableCell>
                      </TableRow>
                    )}
                    {r.stacks.map((s) => (
                      <TableRow key={s.name} className="bg-sub text-ink-soft">
                        <TableCell>
                          <Link
                            className="flex items-center gap-2 pl-4 font-mono"
                            to={"/stacks/" + s.name}
                          >
                            <Layers size={14} />
                            {s.name}
                          </Link>
                        </TableCell>
                        <TableCell>
                          {s.skillCount}{" "}
                          {s.skillCount === 1 ? "skill" : "skills"}
                        </TableCell>
                        <TableCell colSpan={2}>
                          {s.audience ??
                            (s.owner ? "Only " + s.owner : "Only me")}
                        </TableCell>
                      </TableRow>
                    ))}
                    {!!r.warnings.length && (
                      <TableRow>
                        <TableCell colSpan={4} className="text-ink-soft py-2">
                          {r.warnings.map((warning) => (
                            <p key={warning}>{warning}</p>
                          ))}
                        </TableCell>
                      </TableRow>
                    )}
                    {!!r.problems.length && (
                      <TableRow>
                        <TableCell colSpan={4} className="pb-3">
                          <dl className="rounded-control bg-sub grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 p-3">
                            {r.problems.map(({ folder, reason }, index) => (
                              <Fragment key={index}>
                                <dt className="font-mono">{folder}</dt>
                                <dd className="text-ink-soft">{reason}</dd>
                              </Fragment>
                            ))}
                          </dl>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
            </tbody>
          </Table>
        </Card>
      ))}
      {market.data && (market.data.fullName || choices.data?.repos.length) ? (
        <Marketplace
          data={market.data}
          repos={choices.data?.repos ?? []}
          changed={market.setData}
        />
      ) : null}
      {(action.error || error || message) && (
        <p role="status">{action.error || error || message}</p>
      )}
      {connecting && (
        <ConnectRepo
          target={connecting}
          close={() => setConnecting(undefined)}
          connected={() => {
            setConnecting(undefined);
            refresh((v) => v + 1);
          }}
        />
      )}
      {toggle && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setToggle(undefined);
          }}
        >
          <DialogContent
            title={`Turn ${toggle.on ? "on" : "off"} two-way sync for ${toggle.name}?`}
          >
            <p>
              {toggle.on
                ? "Edits made in Nimbase go to the repo as one pull request. Pushes to the repo keep coming in."
                : `${toggle.unsent} ${toggle.unsent === 1 ? "skill has" : "skills have"} edits not yet in the repo. They go back to the repo's version. Their edits stay in History.`}
            </p>
            {action.error && <p role="alert">{action.error}</p>}
            <DialogFooter className="justify-end gap-2">
              <Button onClick={() => setToggle(undefined)}>Cancel</Button>
              <Button
                disabled={action.busy}
                variant={toggle.on ? "primary" : "danger"}
                onClick={() =>
                  change("/" + toggle.id, "PATCH", { writeBack: toggle.on })
                }
              >
                Turn {toggle.on ? "on" : "off"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) select(undefined);
        }}
      >
        <DialogContent title={"Disconnect " + selected?.name + "?"}>
          <p>
            Its {selected?.count ? selected.count + " " : ""}
            {selected?.count === 1 ? "skill stays" : "skills stay"} in Nimbase
            and {selected?.count === 1 ? "becomes" : "become"} editable here.
          </p>
          <DialogFooter className="justify-end gap-2">
            <Button onClick={() => select(undefined)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={action.busy}
              onClick={() => change("/" + selected!.id, "DELETE")}
            >
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
type RepoTarget = {
  legacy?: boolean;
  installationId: string;
  repoId: string;
  fullName: string;
};
type Grant = z.infer<typeof skillAccess>["grants"][number];
type Choice = {
  name: string;
  checked: boolean;
  audience: string;
  people: Grant[];
};
function ConnectRepo({
  target,
  close,
  connected,
}: {
  target: RepoTarget;
  close: () => void;
  connected: () => void;
}) {
  const workspace = useContext(Account)!.session.workspace!;
  const [preview, setPreview] = useState<z.infer<typeof connectionPreview>>();
  const [rows, setRows] = useState<Choice[]>([]);
  const [error, setError] = useState("");
  const action = useAction();
  useEffect(() => {
    let active = true;
    request("github/repos/preview", connectionPreview, "POST", target)
      .then((p) => {
        if (active) {
          setRows(
            p.groups.map((g) => ({
              name:
                g.name
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")
                  .slice(0, 64)
                  .replace(/^-|-$/g, "") || "skills",
              checked: g.folders.length > 0 || !!g.runsCode,
              audience: target.legacy ? "workspace" : "me",
              people: [],
            })),
          );
          setPreview(p);
        }
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [target]);
  const market = preview?.kind === "Marketplace";
  const picked = rows.filter((r) => r.checked);
  const empty =
    preview && !preview.groups.some((g) => g.folders.length || g.runsCode);
  function change(i: number, values: Partial<Choice>) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...values } : r)));
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!action.busy) close();
      }}
    >
      <DialogContent
        size={market ? "wide" : undefined}
        title={"Connect " + target.fullName}
        className="max-h-dvh overflow-y-auto"
      >
        {preview && !empty && (
          <div className="flex items-center gap-2">
            <Tag>{preview.kind}</Tag>
            {market ? (
              preview.groups.length + " plugins"
            ) : (
              <>
                <span className="font-mono">{preview.groups[0].name}</span>
                {preview.groups[0].runsCode && <Tag>Runs code</Tag>}
                <span className="text-ink-faint">
                  {preview.groups[0].version &&
                    preview.groups[0].version.replace(/^v?/, "v")}
                  {preview.groups[0].version &&
                    preview.groups[0].folders.length > 0 &&
                    " · "}
                  {preview.groups[0].folders.length > 0 &&
                    preview.groups[0].folders.length +
                      (preview.groups[0].folders.length === 1
                        ? " skill"
                        : " skills")}
                </span>
              </>
            )}
          </div>
        )}
        {!preview && !error && <p>Loading…</p>}
        {empty && <p>No skills found in this repo.</p>}
        {!empty &&
          preview?.groups.map((g, i) => {
            const row = rows[i];
            return (
              <div
                className={
                  market
                    ? "grid grid-cols-[1rem_minmax(0,1fr)_5rem_4rem_10rem] items-center gap-3"
                    : "grid gap-3"
                }
                key={g.folder}
              >
                {market && (
                  <Checkbox
                    aria-label={"Connect " + g.name}
                    checked={row.checked}
                    onChange={(e) => change(i, { checked: e.target.checked })}
                  />
                )}
                {preview.kind !== "Skill" && (
                  <label className="grid gap-1">
                    {!market && "Stack name"}
                    <Input
                      mono
                      className={
                        market
                          ? "border-transparent bg-transparent px-0 focus:px-2"
                          : undefined
                      }
                      aria-label={
                        market ? "Stack name for " + g.name : "Stack name"
                      }
                      disabled={!row.checked}
                      value={row.name}
                      onChange={(e) => change(i, { name: e.target.value })}
                    />
                    {market && (
                      <span className="text-caption text-ink-faint truncate">
                        {g.description}
                      </span>
                    )}
                  </label>
                )}
                {market && (
                  <>
                    <span className="justify-self-end">
                      {g.runsCode && <Tag>Runs code</Tag>}
                    </span>
                    <span className="text-ink-faint text-right">
                      {g.folders.length > 0 &&
                        g.folders.length +
                          (g.folders.length === 1 ? " skill" : " skills")}
                    </span>
                  </>
                )}
                <label className="grid gap-1">
                  {!market && "Who gets it"}
                  <Select
                    aria-label={
                      "Who gets it" + (market ? " for " + g.name : "")
                    }
                    disabled={!row.checked}
                    value={row.audience}
                    className="w-full justify-between text-left"
                    onChange={(audience) => change(i, { audience })}
                    options={[
                      { value: "me", label: "Only me" },
                      { value: "specific", label: "Specific people" },
                      {
                        value: "workspace",
                        label: "Everyone at " + workspace.name,
                      },
                    ]}
                  />
                </label>
                {row.checked && row.audience === "specific" && (
                  <div className="col-span-full grid gap-2">
                    <SubjectPicker
                      grants={row.people}
                      add={(g) => change(i, { people: [...row.people, g] })}
                    />
                    {row.people.map((g) => (
                      <div key={g.kind + g.id} className="flex justify-between">
                        {g.name}
                        <Button
                          variant="bare"
                          onClick={() =>
                            change(i, {
                              people: row.people.filter((p) => p !== g),
                            })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        {(error || action.error) && <p role="alert">{error || action.error}</p>}
        <DialogFooter className="justify-end gap-2">
          <Button disabled={action.busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              action.busy ||
              !picked.length ||
              picked.some(
                (r) =>
                  !skillName.safeParse(r.name).success ||
                  (r.audience === "specific" && !r.people.length),
              )
            }
            onClick={() =>
              action.run(async () => {
                await request("github/repos", z.unknown(), "POST", {
                  ...target,
                  sha: preview!.sha,
                  choices: rows.flatMap((r, i) =>
                    r.checked
                      ? [
                          {
                            folder: preview!.groups[i].folder,
                            name: r.name,
                            grants:
                              r.audience === "workspace"
                                ? [
                                    {
                                      kind: "workspace",
                                      subjectId: workspace.id,
                                    },
                                  ]
                                : r.audience === "specific"
                                  ? r.people.map((g) => ({
                                      kind: g.kind,
                                      subjectId: g.id,
                                    }))
                                  : [],
                          },
                        ]
                      : [],
                  ),
                });
                connected();
              })
            }
          >
            {market
              ? "Connect " +
                picked.length +
                (picked.length === 1 ? " stack" : " stacks")
              : "Connect"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
