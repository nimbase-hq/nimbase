import { Fragment } from "react";
import { Tag } from "../components/ui/tag";
import { Checkbox } from "../components/ui/checkbox";
import {
  HeldNotice,
  RunningFiles,
  PluginFiles,
  pluginSummary,
} from "../components/plugin-files";
import { RepoTabs, AddRepos } from "./stack-repos";
import { Needs } from "../components/needs";
import {
  itemGroups,
  kindCount,
  runningGroups,
  retirementNote,
  stackNeed,
  requiredPlugin,
  stackRepos,
} from "../../shared/skills";
import { UsageCells, UsesHeader, sortedUses } from "./usage";
import { GitHubMark } from "../components/ui/github-mark";
import { Account } from "../session";
import { ago } from "../lib/api";
import { useId, useContext, useEffect, useState } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router";
import { SearchField } from "../components/ui/search-field";
import { Ellipsis } from "lucide-react";
import { z } from "zod";
import {
  description,
  level,
  skillAccess,
  skillList,
  skillName,
} from "../../shared/skills";
import { request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { grantName, Share } from "../components/share";
import { PageHeader } from "../components/page-header";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
import { IconButton } from "../components/ui/icon-button";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Segmented } from "../components/ui/segmented";
import {
  GitHubPicker,
  importNotes,
  noteLines,
  leftOutLine,
  importReasonLabels,
  importReasonCode,
  SkillChecklistRow,
  useGitHubPicker,
  type Preview,
} from "../components/import-skill";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
} from "../components/ui/menu";
import { Card } from "../components/ui/card";
import {
  Table,
  TableHeaderRow,
  TableHead,
  TableRow,
  TableCell,
} from "../components/ui/table";
const status = z.object({
  name: skillName,
  on: z.boolean().default(true),
  isNew: z.boolean().default(false),
  sharedBy: z.string().nullish(),
});
export const stackList = z.array(status);
export type StackContext = {
  refresh: () => void;
  stacks: z.infer<typeof stackList>;
};
function AgentSwitch({
  labeled = false,
  name,
  on,
  changed,
}: {
  labeled?: boolean;
  name: string;
  on: boolean;
  changed: (on: boolean) => void;
}) {
  const action = useAction();
  const id = useId();
  return (
    <>
      {labeled && (
        <span
          id={id}
          className="text-label text-ink-faint border-line-soft border-l pl-2"
        >
          Used by my agents
        </span>
      )}
      <Segmented
        aria-label={labeled ? undefined : "Used by my agents"}
        aria-labelledby={labeled ? id : undefined}
        className="text-caption [&>button:first-child[data-state=on]]:bg-ink [&>button:first-child[data-state=on]]:text-paper h-6"
        options={["On", "Off"]}
        value={on ? "On" : "Off"}
        disabled={action.busy}
        onValueChange={(value) =>
          action.run(async () => {
            const result = await request(
              "stacks/" + encodeURIComponent(name) + "/state",
              z.object({ on: z.boolean() }),
              "PUT",
              { on: value === "On" },
            );
            changed(result.on);
          })
        }
      />
      {action.error && <span role="alert">{action.error}</span>}
    </>
  );
}
const changeGroups = z
  .array(z.object({ label: z.string(), changes: z.array(z.string()) }))
  .optional();
const stack = status.extend({
  published: z.boolean().optional(),
  needs: z.array(stackNeed),
  requires: z.array(requiredPlugin).default([]),
  name: skillName,
  description,
  level,
  canDelete: z.boolean(),
  connection: z
    .object({
      id: z.string(),
      syncedAt: z.string().nullable(),
      problems: z.array(z.object({ folder: z.string(), reason: z.string() })),
    })
    .optional(),
  origin: z
    .object({
      url: z.string(),
      repo: z.string(),
      folder: z.string(),
      sha: z.string(),
      version: z.string().optional(),
    })
    .optional(),
  allowedBy: z.string().optional(),
  allowedAt: z.string().nullish(),
  held: z
    .object({
      fingerprint: z.string(),
      changes: z.array(z.string()),
      groups: changeGroups,
      summary: runningGroups.optional(),
    })
    .optional(),
  pluginFiles: pluginSummary.optional(),
  skills: skillList,
});
const updateRow = z.object({
  name: z.string(),
  description: z.string(),
  kind: z.string().optional(),
  conversion: z.boolean().optional(),
  optional: z.boolean().optional(),
  edited: z.boolean().optional(),
  reason: z.string().optional(),
  reasonCode: importReasonCode.optional(),
});
const updatePreview = z.object({
  sha: z.string(),
  version: z.string().optional(),
  differs: z.boolean(),
  pluginFilesChanged: z.boolean().optional(),
  fingerprint: z.string().nullable().optional(),
  groups: changeGroups,
  summary: runningGroups.optional(),
  codeChanges: z.array(z.string()).optional(),
  added: z.array(updateRow),
  changed: z.array(updateRow),
  removed: z.array(updateRow),
});
const groups = [
  ["added", "New", "add"],
  ["changed", "Changed", "update"],
  ["removed", "Removed in source", "remove"],
] as const;
function UpdateStack({
  path,
  close,
  applied,
}: {
  path: string;
  close: () => void;
  applied: (result: z.infer<typeof stack> & { skipped: string[] }) => void;
}) {
  const admin = useContext(Account)?.session?.workspace?.role === "admin";
  const [preview, setPreview] = useState<z.infer<typeof updatePreview>>();
  const [error, setError] = useState("");
  const [declined, setDeclined] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const action = useAction();
  useEffect(() => {
    let active = true;
    request(path + "/preview", updatePreview, "POST")
      .then((data) => {
        if (!active) return;
        setPreview(data);
        setSelected(
          groups.flatMap(([group]) =>
            data[group]
              .filter(
                (row) =>
                  (data.codeChanges?.length ||
                    (group !== "removed" && !row.edited)) &&
                  !row.optional &&
                  !row.reason,
              )
              .map((row) => group + "/" + row.name),
          ),
        );
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [path]);
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!action.busy) close();
      }}
    >
      <DialogContent
        title="Update from GitHub"
        showClose={false}
        className="max-h-dvh overflow-y-auto"
      >
        {!preview &&
          !error &&
          [0, 1, 2].map((i) => (
            <div key={i} aria-hidden className="bg-sub h-8 rounded" />
          ))}
        {!!preview?.codeChanges?.length && (
          <HeldNotice
            summary={preview.summary}
            groups={preview.groups}
            changes={preview.codeChanges}
            admin={admin}
          />
        )}
        {preview &&
          (preview.differs ? (
            groups.map(
              ([group, title]) =>
                preview[group].length > 0 && (
                  <section key={group}>
                    <h3 className="text-caption text-ink-faint">{title}</h3>
                    {preview[group].map((row, i) => {
                      const key = group + "/" + row.name;
                      return (
                        <Fragment key={key + i}>
                          <SkillChecklistRow
                            showKind
                            skill={row}
                            available={
                              !row.reason && !declined.includes(row.name)
                            }
                            busy={
                              action.busy ||
                              (!!preview.codeChanges?.length && !row.optional)
                            }
                            checked={selected.includes(key)}
                            label={
                              row.reasonCode
                                ? importReasonLabels[row.reasonCode]
                                : (row.reason ??
                                  (row.edited
                                    ? "Edited here"
                                    : row.conversion
                                      ? "Becomes a subagent"
                                      : undefined))
                            }
                            onToggle={(checked) =>
                              setSelected((values) =>
                                checked
                                  ? [...values, key]
                                  : values.filter((v) => v !== key),
                              )
                            }
                          />
                          {row.conversion &&
                            !row.reason &&
                            !selected.includes(key) && (
                              <Button
                                variant="bare"
                                disabled={action.busy}
                                onClick={() =>
                                  setDeclined((names) =>
                                    names.includes(row.name)
                                      ? names.filter((n) => n !== row.name)
                                      : [...names, row.name],
                                  )
                                }
                              >
                                {declined.includes(row.name)
                                  ? "Undo decline"
                                  : "Keep as a plugin file"}
                              </Button>
                            )}
                        </Fragment>
                      );
                    })}
                  </section>
                ),
            )
          ) : (
            <p>
              Up to date.{" "}
              <span className="text-ink-faint font-mono">
                {preview.version ?? preview.sha.slice(0, 7)}
              </span>
            </p>
          ))}
        {(error || action.error) && (
          <p role="alert" className="text-danger">
            {error || action.error}
          </p>
        )}
        <DialogFooter className="justify-end gap-2">
          <Button
            variant={preview?.codeChanges?.length && admin ? "default" : "bare"}
            disabled={action.busy}
            onClick={close}
          >
            {preview?.codeChanges?.length && admin
              ? "Keep current"
              : preview && !preview.differs
                ? "Close"
                : "Cancel"}
          </Button>
          {preview?.differs && (!preview.codeChanges?.length || admin) && (
            <Button
              variant={preview.codeChanges?.length ? "default" : "primary"}
              disabled={
                (!selected.length &&
                  !declined.length &&
                  !preview.pluginFilesChanged &&
                  !preview.codeChanges?.length) ||
                action.busy
              }
              onClick={() =>
                action.run(async () => {
                  applied(
                    await request(
                      path,
                      stack.extend({ skipped: z.array(z.string()) }),
                      "POST",
                      {
                        ...(declined.length && { decline: declined }),
                        sha: preview.sha,
                        fingerprint: preview.fingerprint,
                        allow_code: !!preview.codeChanges?.length,
                        ...Object.fromEntries(
                          groups.map(([group, , field]) => [
                            field,
                            preview[group]
                              .filter(
                                (row) =>
                                  !row.reason &&
                                  selected.includes(group + "/" + row.name),
                              )
                              .map((row) => row.name),
                          ]),
                        ),
                      },
                    ),
                  );
                  close();
                })
              }
            >
              {action.busy
                ? "Updating…"
                : preview.codeChanges?.length
                  ? "Accept"
                  : "Update (" + selected.length + ")"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function defaultName({ repo, folder, plugin }: Preview) {
  return (
    (
      plugin?.name?.trim() ||
      folder.split("/").at(-1) ||
      repo.split("/").at(-1) ||
      ""
    )
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/-+$/, "") || "stack"
  );
}
export function NewStack({
  close,
  refresh,
}: {
  close: () => void;
  refresh: () => void;
}) {
  const [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [mode, setMode] = useState("Empty");
  const action = useAction(),
    navigate = useNavigate(),
    picker = useGitHubPicker();
  const [confirm, setConfirm] = useState(false),
    [allow, setAllow] = useState(false);
  const admin = useContext(Account)?.session?.workspace?.role === "admin";
  const [selectionReview, setSelectionReview] =
    useState<NonNullable<Preview["carried"]>["running"]>();
  const running = confirm ? selectionReview : picker.result?.carried?.running;
  const blockedAgents =
    picker.result?.skills
      .filter(
        (s) =>
          s.kind === "agent" &&
          s.reason &&
          !s.reusable &&
          !picker.result?.skills.some(
            (other) =>
              other.name === s.name && (!other.reason || other.reusable),
          ),
      )
      .map((s) => s.name) ?? [];
  const importNames = [...picker.names, ...blockedAgents];
  const github = mode === "From GitHub";
  const error = action.error && (
    <p className="text-danger" role="alert">
      {action.error}
    </p>
  );
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent
        onBack={
          confirm
            ? () => {
                setConfirm(false);
                setAllow(false);
              }
            : undefined
        }
        title={confirm ? "This plugin runs code" : "New stack"}
        className="max-h-dvh overflow-y-auto"
      >
        {!confirm && (
          <Segmented
            aria-label="Start"
            className="self-start"
            options={["Empty", "From GitHub"]}
            value={mode}
            disabled={action.busy}
            onValueChange={setMode}
          />
        )}
        {github && !confirm && (
          <GitHubPicker
            picker={picker}
            action={action}
            found={(data) => {
              setName(defaultName(data));
              setDescription(
                data.plugin?.description?.trim().slice(0, 1024) ||
                  "Skills from " + data.repo,
              );
            }}
          />
        )}
        {github && (!picker.result || picker.result.plugins) ? (
          error
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (confirm && (!allow || !admin)) return;
              void action.run(async () => {
                if (github && running?.fingerprint && !confirm) {
                  const eligible = picker.result?.skills.filter(
                    (s) => !s.reason || s.reusable,
                  );
                  const selected =
                    eligible?.length === picker.names.length
                      ? running
                      : (
                          await request(
                            "imports/github/preview",
                            z.object({ carried: pluginSummary }),
                            "POST",
                            {
                              url: picker.url,
                              names: importNames,
                              stack: { name, description },
                            },
                          )
                        ).carried.running;
                  if (selected?.fingerprint) {
                    setSelectionReview(selected);
                    setConfirm(true);
                    return;
                  }
                }
                let skipped: string[] = [];
                let notes: string[] = [];
                let created: string;
                if (github) {
                  const result = await request(
                    "imports/github",
                    z.object({
                      stack: skillName,
                      notes: importNotes,
                      skipped: z.array(z.string()),
                    }),
                    "POST",
                    {
                      url: picker.url,
                      ...(confirm
                        ? {
                            allow_code: allow,
                            fingerprint: running?.fingerprint,
                          }
                        : {}),
                      names: importNames,
                      stack: { name, description },
                    },
                  );
                  created = result.stack;
                  skipped = result.skipped;
                  notes = noteLines(result.notes);
                } else {
                  created = (
                    await request("stacks", stack, "POST", {
                      name,
                      description,
                    })
                  ).name;
                }
                refresh();
                close();
                navigate("/stacks/" + created, {
                  state: {
                    skipped,
                    notes,
                    leftOut: github
                      ? leftOutLine(picker.result?.leftOut)
                      : undefined,
                  },
                });
              });
            }}
          >
            {confirm ? (
              <>
                <p className="text-ink-faint">
                  It runs on the computer of everyone who uses the stack.
                </p>
                <p className="bg-sub rounded-row flex items-center gap-2 px-3 py-2 font-mono">
                  <GitHubMark />
                  {[picker.result?.repo, picker.result?.folder]
                    .filter(Boolean)
                    .join("/")}
                </p>
                {running && <RunningFiles groups={running.summary} />}
                {admin ? (
                  <label className="border-line rounded-row flex items-center gap-2 border p-3">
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
            ) : (
              <>
                <label className="grid gap-1.5">
                  <span className="text-label font-medium">Name</span>
                  <Input
                    mono
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-label font-medium">Description</span>
                  <Input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
              </>
            )}
            {error}
            <DialogFooter className="justify-end gap-2">
              <Button disabled={action.busy} variant="bare" onClick={close}>
                Cancel
              </Button>
              {(!confirm || admin) && (
                <Button
                  variant="primary"
                  type="submit"
                  disabled={
                    action.busy ||
                    (confirm && !allow) ||
                    !name ||
                    !description ||
                    (github && !importNames.length && !running?.fingerprint)
                  }
                >
                  {action.busy ? "Creating…" : confirm ? "Import" : "Create"}
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
function AddSkills({
  current,
  save,
  close,
}: {
  current: string[];
  save: (names: string[]) => Promise<void>;
  close: () => void;
}) {
  const list = useResource("skills", skillList);
  const [selected, select] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const action = useAction();
  const editable = list.data?.filter(
    (skill) => skill.access === "edit" || current.includes(skill.name),
  );
  const search = query.toLowerCase();
  const matches = editable?.filter(
    ({ name, description }) =>
      name.toLowerCase().includes(search) ||
      description.toLowerCase().includes(search),
  );
  const picks =
    editable
      ?.filter((s) => selected.includes(s.name) && !current.includes(s.name))
      .map((s) => s.name) ?? [];
  const empty = editable?.length === 0;
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title="Add to stack" className="max-h-dvh overflow-y-auto">
        {empty ? (
          <p className="text-ink-faint grid h-30 place-items-center">
            No skills you can edit yet.
          </p>
        ) : (
          <>
            <SearchField placeholder="Search" value={query} change={setQuery} />
            <div className="border-line-soft relative border-t">
              <div className="h-[min(372px,50dvh)] overflow-auto pr-4 [&>label:first-child]:border-t-0 [&>label:last-child]:mb-10">
                {matches ? (
                  matches.length ? (
                    itemGroups(matches).map(({ label, items }) => (
                      <Fragment key={label}>
                        <h3>{label}</h3>
                        {items.map((skill) => {
                          const inStack = current.includes(skill.name);
                          return (
                            <SkillChecklistRow
                              key={skill.name}
                              skill={{
                                name: skill.name,
                                description: skill.description,
                              }}
                              available={!inStack}
                              busy={action.busy}
                              checked={selected.includes(skill.name)}
                              label={inStack && "In stack"}
                              onToggle={(checked) =>
                                select((names) =>
                                  checked
                                    ? [...names, skill.name]
                                    : names.filter((n) => n !== skill.name),
                                )
                              }
                            />
                          );
                        })}
                      </Fragment>
                    ))
                  ) : (
                    <p className="text-ink-faint grid h-full place-items-center text-center">
                      No skills match “{query}”.
                    </p>
                  )
                ) : (
                  !list.error &&
                  [0, 1, 2].map((i) => (
                    <div
                      key={i}
                      aria-hidden
                      className="border-line-soft flex items-start gap-2 border-b py-3"
                    >
                      <span className="bg-deep size-4 rounded-sm" />
                      <span className="grid gap-2">
                        <span className="bg-deep h-3 w-24 rounded" />
                        <span className="bg-sub h-2 w-48 rounded" />
                      </span>
                    </div>
                  ))
                )}
              </div>
              {!!matches?.length && (
                <div
                  aria-hidden
                  className="from-surface pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t to-transparent"
                />
              )}
            </div>
          </>
        )}
        {(action.error || list.error) && (
          <p className="text-danger" role="alert">
            {action.error || list.error}
          </p>
        )}
        <DialogFooter className="justify-end gap-2">
          <Button variant="bare" onClick={close}>
            {empty ? "Close" : "Cancel"}
          </Button>
          {!empty && (
            <Button
              variant="primary"
              disabled={!picks.length || action.busy}
              onClick={() => action.run(() => save([...current, ...picks]))}
            >
              {picks.length ? `Add ${picks.length}` : "Add"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const stacksIndex = z.array(
  status.extend({
    description,
    skillCount: z.number(),
    creator: z.string().nullish(),
    createdByMe: z.boolean().optional(),
    originUrl: z.string().nullish(),
  }),
);
export function Stacks() {
  const { data, error, setData } = useResource("stacks", stacksIndex);
  const { refresh } = useOutletContext<StackContext>();
  const [creating, create] = useState(false);
  return (
    <>
      <PageHeader
        actions={
          <Button variant="primary" onClick={() => create(true)}>
            New stack
          </Button>
        }
      >
        Stacks
      </PageHeader>
      <div className="p-6">
        {error ||
          (data && (
            <Card className="overflow-x-auto">
              {data.length ? (
                <Table className="min-w-170 table-fixed">
                  <colgroup>
                    <col className="w-[19%]" />
                    <col />
                    <col className="w-[7%]" />
                    <col className="w-[21%]" />
                    <col className="w-26" />
                  </colgroup>
                  <thead>
                    <TableHeaderRow>
                      {[
                        "Name",
                        "Description",
                        "Skills",
                        "From",
                        "My agents",
                      ].map((label) => (
                        <TableHead
                          key={label}
                          className={
                            label === "My agents" ? "text-right" : undefined
                          }
                        >
                          {label}
                        </TableHead>
                      ))}
                    </TableHeaderRow>
                  </thead>
                  <tbody>
                    {data.map((row) => (
                      <TableRow
                        key={row.name}
                        className={row.on ? "hover:bg-sub" : "text-ink-faint"}
                      >
                        <TableCell className="font-mono">
                          <Link
                            className="hover:underline"
                            to={"/stacks/" + row.name}
                          >
                            {row.name}
                          </Link>
                          {row.isNew && (
                            <span className="text-caption text-accent ml-2 font-sans">
                              New
                            </span>
                          )}
                        </TableCell>
                        <TableCell>{row.description}</TableCell>
                        <TableCell>{row.skillCount}</TableCell>
                        <TableCell>
                          {row.createdByMe ? (
                            "Created by you"
                          ) : row.originUrl ? (
                            <span className="inline-flex gap-1">
                              <GitHubMark />
                              {new URL(row.originUrl).pathname
                                .split("/")
                                .slice(1, 3)
                                .join("/")}
                            </span>
                          ) : (
                            (row.sharedBy ?? row.creator)
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <AgentSwitch
                            {...row}
                            changed={(on) => {
                              setData((rows) =>
                                rows?.map((r) =>
                                  r.name === row.name
                                    ? { ...r, on, isNew: false }
                                    : r,
                                ),
                              );
                              refresh();
                            }}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="p-4">No stacks yet.</p>
              )}
            </Card>
          ))}
      </div>
      {creating && <NewStack close={() => create(false)} refresh={refresh} />}
    </>
  );
}
export function StackPage() {
  const { name } = useParams();
  return <Detail key={name} name={name!} />;
}
function Detail({ name }: { name: string }) {
  const [direction, sort] = useState(0);
  const path = "stacks/" + encodeURIComponent(name),
    detail = useResource(path, stack),
    access = useResource(path + "/access", skillAccess);
  const { refresh } = useOutletContext<StackContext>();
  const [dialog, setDialog] = useState("");
  const close = () => setDialog("");
  const navigate = useNavigate(),
    action = useAction();
  const [updateSkipped, setUpdateSkipped] = useState<string[]>();
  const {
    leftOut,
    notes,
    skipped: importSkipped,
  } = (useLocation().state ?? {}) as {
    leftOut?: string;
    notes?: string[];
    skipped?: string[];
  };
  const skipped = updateSkipped ?? importSkipped;
  const data = detail.data;
  const session = useContext(Account)?.session;
  const admin = session?.workspace?.role === "admin";
  const enabled = admin && session.githubEnabled;
  const repos = useResource(enabled ? path + "/repos" : null, stackRepos);
  const groups = itemGroups(data?.skills ?? []);
  const filesOnly = !data?.skills.length && !!data?.pluginFiles?.paths.length;
  const showEmptyCard = !groups.length && !filesOnly;
  const uses = data?.skills.reduce((sum, row) => sum + (row.uses ?? 0), 0) ?? 0;
  const loaded = !!data;
  useEffect(() => {
    if (loaded) refresh?.();
  }, [loaded, refresh]);
  const editable = (access.data?.level ?? data?.level) === "edit";
  async function saveSkills(skills: string[]) {
    detail.setData(await request(path, stack, "PUT", { skills }));
  }
  const showSharing =
    access.data && (data?.connection || access.data.grants.length > 0);
  const sharing = showSharing && access.data && (
    <section className="grid gap-2">
      <h2 className="text-label text-ink-faint">Shared with</h2>
      {access.data.grants.length ? (
        access.data.grants.map((g) => (
          <p key={g.kind + g.id} className="flex justify-between gap-2">
            <span>
              {grantName(g)}
              {g.pending && (
                <span className="text-label text-ink-faint block">
                  {g.detail}
                </span>
              )}
            </span>{" "}
            <span className="text-ink-faint">Can {g.level}</span>
          </p>
        ))
      ) : (
        <p>Only the owner</p>
      )}
      {data?.published && (
        <p className="flex items-center gap-2 py-1">
          <GitHubMark />
          Plugin marketplace
        </p>
      )}
    </section>
  );
  const skills = data && (
    <div
      className={
        data.needs.length || data.requires.length
          ? "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_18.75rem]"
          : showSharing
            ? "grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]"
            : undefined
      }
    >
      <div>
        {data.held && (
          <HeldNotice
            admin={admin}
            groups={data.held.groups}
            summary={data.held.summary}
            changes={data.held.changes}
          >
            {[false, true].map((accept) => (
              <Button
                key={String(accept)}
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    try {
                      await request(
                        path + "/code-update",
                        z.unknown(),
                        "POST",
                        {
                          accept,
                          fingerprint: data.held?.fingerprint,
                        },
                      );
                    } finally {
                      detail.setData(await request(path, stack));
                    }
                  })
                }
              >
                {accept ? "Accept" : "Keep current"}
              </Button>
            ))}
          </HeldNotice>
        )}
        {(showEmptyCard ? [{ label: "Skills", items: [] }] : groups).map(
          ({ label, items }, index) => (
            <Fragment key={label}>
              {groups.length > 1 && (
                <h2 className="text-caption mt-4">{label}</h2>
              )}
              <Card className="overflow-x-auto">
                {data.skills.length ? (
                  <Table
                    className={
                      data.on
                        ? "min-w-150 table-fixed"
                        : "min-w-150 table-fixed opacity-60"
                    }
                  >
                    <colgroup>
                      <col className="w-56 max-lg:w-44" />
                      <col />
                      <col className="w-20" />
                      <col className="w-24" />
                      <col className="w-24" />
                      {editable && !data.connection && <col className="w-14" />}
                    </colgroup>
                    {index === 0 && (
                      <thead>
                        <TableHeaderRow>
                          {["Name", "Description", "Version"].map((label) => (
                            <TableHead key={label}>{label}</TableHead>
                          ))}
                          <UsesHeader direction={direction} change={sort} />
                          <TableHead>Last used</TableHead>
                          {editable && !data.connection && (
                            <TableHead aria-label="Skill actions" />
                          )}
                        </TableHeaderRow>
                      </thead>
                    )}
                    <tbody>
                      {sortedUses(items, direction).map((s) => (
                        <TableRow
                          className="hover:bg-sub cursor-pointer"
                          key={s.name}
                          onClick={() => navigate("/skills/" + s.name)}
                        >
                          <TableCell className="truncate">
                            <Link
                              className="font-mono"
                              to={"/skills/" + s.name}
                            >
                              {s.name}{" "}
                              {data.connection && (
                                <GitHubMark className="text-ink-faint size-3" />
                              )}
                            </Link>
                          </TableCell>
                          <TableCell className="truncate">
                            {s.description}
                          </TableCell>
                          <TableCell>
                            {retirementNote(s, true) || "v" + s.semver}
                          </TableCell>
                          <UsageCells row={s} />
                          {editable && !data.connection && (
                            <TableCell onClick={(e) => e.stopPropagation()}>
                              <Menu>
                                <MenuTrigger asChild>
                                  <IconButton
                                    disabled={action.busy}
                                    aria-label={"Actions for " + s.name}
                                  >
                                    <Ellipsis />
                                  </IconButton>
                                </MenuTrigger>
                                <MenuContent>
                                  <MenuItem
                                    danger
                                    onSelect={() =>
                                      void action.run(() =>
                                        saveSkills(
                                          data.skills
                                            .filter(
                                              (skill) => skill.name !== s.name,
                                            )
                                            .map((skill) => skill.name),
                                        ),
                                      )
                                    }
                                  >
                                    Remove from stack
                                  </MenuItem>
                                </MenuContent>
                              </Menu>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </tbody>
                  </Table>
                ) : (
                  <p className="p-4">No skills in this stack yet.</p>
                )}
              </Card>
            </Fragment>
          ),
        )}
        <PluginFiles
          summary={data.pluginFiles}
          source={path}
          allowed={
            data.allowedBy && data.allowedAt
              ? "Allowed by " +
                data.allowedBy +
                " on " +
                new Date(data.allowedAt).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                }) +
                "."
              : undefined
          }
        />
        {data.connection?.problems.map((p) => (
          <div
            key={p.folder}
            className="text-ink-faint bg-sub rounded-row mt-2 grid grid-cols-[14rem_1fr] items-center px-3 py-2"
          >
            <span className="font-mono">{p.folder}</span>
            <span>Not synced: {p.reason}</span>
          </div>
        ))}
        {data.connection && data.origin && (
          <p className="text-caption text-ink-faint mt-3">
            Edited in GitHub. <a href={data.origin.url}>Open repo</a>
          </p>
        )}
      </div>
      {(data.needs.length > 0 || data.requires.length > 0 || showSharing) && (
        <aside className="grid min-w-0 gap-6">
          <Needs needs={data.needs} plugins={data.requires} />
          {sharing}
        </aside>
      )}
    </div>
  );
  return (
    <>
      <PageHeader>
        <Breadcrumb
          parents={[{ label: "Stacks", href: "/stacks" }]}
          current={{ label: name, mono: true }}
        />
      </PageHeader>
      {detail.error && <p className="text-danger">{detail.error}</p>}
      {data && (
        <section className="px-6 py-5">
          {leftOut && (
            <p role="status" className="text-caption text-ink-faint mb-4">
              {leftOut}
            </p>
          )}
          {!!notes?.length && (
            <p role="status" className="mb-4">
              {notes.join(" ")}
            </p>
          )}
          {!!skipped?.length && (
            <p role="status" className="mb-4">
              Skipped: {skipped.join(" ")}
            </p>
          )}
          <header className="mb-5 flex items-center gap-2">
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <h1 className="text-title font-mono font-semibold">{name}</h1>
                <AgentSwitch
                  labeled
                  {...data}
                  changed={(on) => {
                    detail.setData({ ...data, on, isNew: false });
                    refresh();
                  }}
                />
                {(data.pluginFiles?.running?.description ||
                  data.skills.some(
                    (s) => s.kind === "mcp" && s.state !== "archived",
                  )) && <Tag>Runs code</Tag>}
              </div>
              <p>{data.description}</p>
              <p className="text-label text-ink-faint">
                {!filesOnly && (
                  <>
                    {groups.length
                      ? groups
                          .map(({ kind, items }) =>
                            kindCount(kind, items.length),
                          )
                          .join(" · ")
                      : "0 skills"}{" "}
                    ·{" "}
                  </>
                )}
                {uses} {uses === 1 ? "use" : "uses"} in 30 days
                {!data.on &&
                  " · Off for my agents" +
                    (data.sharedBy
                      ? " · " + data.sharedBy + " shared this with you"
                      : "")}
              </p>
              {data.origin && (
                <a
                  className="text-caption text-ink-faint inline-flex items-center gap-1 font-mono"
                  href={data.origin.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <GitHubMark />
                  {data.connection ? "Synced from " : "Imported from "}
                  {[data.origin.repo, data.origin.folder]
                    .filter(Boolean)
                    .join("/")}{" "}
                  {data.origin.version &&
                    " · " + data.origin.version.replace(/^v?/, "v")}{" "}
                  {data.connection?.syncedAt &&
                    " · " + ago(data.connection.syncedAt)}{" "}
                  {data.connection?.problems.length
                    ? " · " +
                      data.connection.problems.length +
                      " skill" +
                      (data.connection.problems.length === 1 ? "" : "s") +
                      " not synced"
                    : ""}
                </a>
              )}
            </div>
            {editable && (
              <>
                {!data.connection && (
                  <Button
                    disabled={action.busy}
                    onClick={() => setDialog("add")}
                  >
                    Add
                  </Button>
                )}
                {data.connection && admin && (
                  <Button
                    disabled={action.busy}
                    onClick={() =>
                      action.run(async () => {
                        await request(
                          "github/repos/" + data.connection!.id + "/sync",
                          z.unknown(),
                          "POST",
                        );
                        detail.setData(await request(path, stack));
                      })
                    }
                  >
                    Sync now
                  </Button>
                )}
                {!data.connection && data.origin && (
                  <Button onClick={() => setDialog("update")}>
                    Check for updates
                  </Button>
                )}
              </>
            )}
            {enabled && (
              <Button onClick={() => setDialog("repos")}>Add to repos</Button>
            )}
            {editable && (
              <Button
                variant="primary"
                disabled={!access.data}
                onClick={() => setDialog("share")}
              >
                Share
              </Button>
            )}
            {!data.connection && (access.data?.canDelete ?? data.canDelete) && (
              <Menu>
                <MenuTrigger asChild>
                  <IconButton aria-label="More">
                    <Ellipsis />
                  </IconButton>
                </MenuTrigger>
                <MenuContent>
                  {(access.data?.canDelete ?? data.canDelete) && (
                    <MenuItem danger onSelect={() => setDialog("delete")}>
                      Delete stack
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            )}
          </header>
          {access.error && <p className="text-danger">{access.error}</p>}
          {action.error && !dialog && (
            <p className="text-danger" role="alert">
              {action.error}
            </p>
          )}
          {enabled ? (
            <RepoTabs
              sidebar={data.published && sharing}
              name={name}
              count={data.skills.length}
              list={repos}
              add={() => setDialog("repos")}
            >
              {skills}
            </RepoTabs>
          ) : (
            skills
          )}
          {enabled && dialog === "repos" && (
            <AddRepos
              name={name}
              close={close}
              applied={(result) => {
                repos.setData(result);
                close();
                navigate("?tab=repos");
              }}
            />
          )}
          {dialog === "update" && (
            <UpdateStack
              path={path + "/update-from-origin"}
              close={close}
              applied={(result) => {
                detail.setData(result);
                setUpdateSkipped(result.skipped);
                refresh();
              }}
            />
          )}
          {dialog === "add" && (
            <AddSkills
              current={data.skills.map((s) => s.name)}
              close={close}
              save={async (skills) => {
                await saveSkills(skills);
                close();
              }}
            />
          )}
          {dialog === "share" && access.data && (
            <Share
              useOnly={!!data.connection}
              resource="stacks"
              onAccessLost={refresh}
              name={name}
              access={access.data}
              update={(a) => {
                access.setData(a);
                refresh();
              }}
              close={close}
            />
          )}
          {dialog === "delete" && (
            <Dialog open onOpenChange={close}>
              <DialogContent title={"Delete " + name + "?"}>
                <p>This removes the stack. Its skills stay.</p>
                {action.error && <p className="text-danger">{action.error}</p>}
                <DialogFooter>
                  <Button variant="bare" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    disabled={action.busy}
                    onClick={() =>
                      action.run(async () => {
                        await request(path, z.unknown(), "DELETE");
                        refresh();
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
        </section>
      )}
    </>
  );
}
