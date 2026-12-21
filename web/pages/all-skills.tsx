import { UsageCells, UsesHeader, sortedUses } from "./usage";
import type { StackContext } from "./stack";
import { SearchField } from "../components/ui/search-field";
import { Segmented } from "../components/ui/segmented";
import { Select } from "../components/ui/select";
import { EmptySkills } from "../components/empty-skills";
import { ZipImport } from "../components/zip-import";
import { matchesAgent, importPrompt, promptLink } from "../lib/agent-setup";
import { ImportSkill } from "../components/import-skill";
import {
  Menu,
  MenuTrigger,
  MenuSeparator,
  MenuCaption,
  MenuCheckboxItem,
  MenuItem,
  MenuContent,
} from "../components/ui/menu";
import { Account } from "../session";
import { GitHubMark } from "../components/ui/github-mark";
import { Fragment, useContext, useState } from "react";
import type { z } from "zod";
import { PageHeader } from "../components/page-header";
import {
  useNavigate,
  Link,
  useOutletContext,
  useSearchParams,
} from "react-router";
import { retirementNote, skillList, type agents } from "../../shared/skills";
import { ago, useResource } from "../lib/api";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import {
  Table,
  TableHead,
  TableHeaderRow,
  TableRow,
  TableCell,
} from "../components/ui/table";
import { SkillEditor } from "../components/skill-editor";
function audience(row: z.infer<typeof skillList>[number]) {
  if (row.offStack) return "In " + row.offStack + " · off";
  const sharing = row.sharedWith;
  const grants = sharing?.workspace
    ? "Everyone"
    : [
        sharing?.teams &&
          sharing.teams + (sharing.teams === 1 ? " team" : " teams"),
        sharing?.people &&
          sharing.people + (sharing.people === 1 ? " person" : " people"),
      ]
        .filter(Boolean)
        .join(", ");
  if (sharing?.link) return grants ? grants + ", link" : "Anyone with the link";
  return grants || (row.createdByMe ? "Only you" : "Not shared");
}
const sorts = [
  { value: "uses", label: "30d uses" },
  { value: "changed", label: "Last change" },
  { value: "name", label: "Name" },
];
const owners = ["All", "Created by me", "Shared with me"];
export function AllSkills() {
  const { stacks, agents: connected } = useOutletContext<
    StackContext & { agents?: z.infer<typeof agents> }
  >();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "",
    stack = params.get("stack") ?? "",
    owner = params.get("owner");
  const sort =
    sorts.find((option) => option.value === params.get("sort"))?.value ??
    "uses";
  const natural = sort === "name" ? 1 : -1;
  const direction =
    params.get("dir") === "asc"
      ? 1
      : params.get("dir") === "desc"
        ? -1
        : natural;
  function update(values: Record<string, string>, replace = false) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace });
  }
  function applySort(key: string, dir = key === "name" ? 1 : -1) {
    update({
      sort: key === "uses" ? "" : key,
      dir: dir === (key === "name" ? 1 : -1) ? "" : dir === 1 ? "asc" : "desc",
    });
  }
  function header(key: string, label: string) {
    return (
      <UsesHeader
        label={label}
        align={key === "uses" ? "right" : "left"}
        natural={key === "name" ? 1 : -1}
        direction={sort === key ? direction : 0}
        change={(dir) => applySort(key, dir)}
      />
    );
  }
  const [importing, setImporting] = useState<"github" | "zip" | null>(null),
    [revision, refresh] = useState(0),
    [message, setMessage] = useState("");
  const session = useContext(Account)?.session;
  async function bring() {
    const recent = [...(connected ?? [])].sort(
      (a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt),
    );
    for (const options of [
      ["Claude Code", "Codex"],
      ["Cursor", "VS Code"],
    ] as const) {
      for (const { name } of recent) {
        const agent = options.find((a) => matchesAgent(name, a));
        if (!agent) continue;
        if (agent === "Claude Code" || agent === "Codex")
          window.open(promptLink(agent, importPrompt), "_self");
        else
          try {
            await navigator.clipboard.writeText(importPrompt);
            setMessage("Copied — paste into " + agent);
          } catch {
            setMessage(
              "Couldn't copy. Paste into " + agent + ": " + importPrompt,
            );
          }
        return;
      }
    }
    setImporting("zip");
  }
  function saved(text: string) {
    setMessage(text);
    refresh((v) => v + 1);
  }
  const navigate = useNavigate();
  const [editing, setEditing] = useState<"skill" | "agent" | "mcp" | null>(
    null,
  );
  const { data, error } = useResource("skills", skillList, revision);
  const [showArchived, setShowArchived] = useState(false);
  const archiveList = useResource("skills?archived=only", skillList, revision);
  const archived = (archiveList.data ?? []).filter(
    (row) => row.state === "archived",
  );
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const kinds = ["skill", "agent", "mcp"];
  const counts = kinds.map(
    (k) => (data ?? []).filter((s) => (s.kind ?? "skill") === k).length,
  );
  const mixed = counts.filter(Boolean).length > 1;
  const kind =
    mixed && kinds.includes(params.get("kind") ?? "")
      ? params.get("kind")!
      : "";
  const matches = (row: z.infer<typeof skillList>[number]) => {
    const text = (row.name + " " + row.description).toLowerCase();
    return (
      (!kind || (row.kind ?? "skill") === kind) &&
      (!stack || row.stacks?.includes(stack)) &&
      words.every((word) => text.includes(word)) &&
      (owner === "me"
        ? row.createdByMe
        : owner === "shared"
          ? row.sharedWithMe
          : true)
    );
  };
  const filtered = (data ?? []).filter(matches);
  const rows =
    sort === "uses"
      ? sortedUses(filtered, direction)
      : filtered.sort(
          (a, b) =>
            direction *
            (sort === "name"
              ? a.name.localeCompare(b.name)
              : Date.parse(a.createdAt) - Date.parse(b.createdAt)),
        );
  const displayed = showArchived
    ? [...rows, ...archived.filter(matches)]
    : rows;
  const hasSkills = !!(data?.length || archived.length);
  const newMenu = (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="primary">New</Button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => setEditing("skill")}>Skill</MenuItem>
        <MenuItem onSelect={() => setEditing("agent")}>Subagent</MenuItem>
        <MenuItem onSelect={() => setEditing("mcp")}>MCP server</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => setImporting("zip")}>Upload a file</MenuItem>
        <MenuItem onSelect={() => setImporting("github")}>
          Import from a GitHub link
        </MenuItem>
        {session?.githubEnabled && session.workspace?.role === "admin" && (
          <>
            <MenuSeparator />
            <MenuItem asChild>
              <Link to="/integrations">Connect a GitHub repo</Link>
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
  return (
    <>
      <PageHeader actions={hasSkills && newMenu}>
        <h1 className="text-lead font-medium">Skills</h1>
        {data && hasSkills && (
          <span className="text-label text-ink-faint">
            {words.length || owner || stack || kind
              ? rows.length + " of " + data.length
              : data.length +
                (counts[1] || counts[2]
                  ? data.length === 1
                    ? " item"
                    : " items"
                  : data.length === 1
                    ? " skill"
                    : " skills")}
          </span>
        )}
      </PageHeader>
      <div className="p-6">
        {error ||
          (data && (
            <>
              {hasSkills && (
                <div className="mb-4 flex flex-wrap items-center gap-3">
                  <SearchField
                    placeholder="Search by name or what it does"
                    value={q}
                    change={(q) => update({ q }, true)}
                  />
                  <Segmented
                    aria-label="Ownership"
                    options={owners}
                    value={
                      owners[owner === "me" ? 1 : owner === "shared" ? 2 : 0]
                    }
                    onValueChange={(v) =>
                      update({
                        owner:
                          v === owners[1]
                            ? "me"
                            : v === owners[2]
                              ? "shared"
                              : "",
                      })
                    }
                  />
                  {mixed && (
                    <Menu>
                      <MenuTrigger aria-label="Kind">
                        <span className="text-ink-faint">Kind</span>
                        {{
                          skill: "Skills",
                          agent: "Subagents",
                          mcp: "MCP servers",
                        }[kind] ?? "All"}
                      </MenuTrigger>
                      <MenuContent>
                        {["", ...kinds].map((k, i) => (
                          <Fragment key={k}>
                            {i === 1 && <MenuSeparator />}
                            <MenuCheckboxItem
                              checked={kind === k}
                              onSelect={() => update({ kind: k })}
                            >
                              {["All", "Skills", "Subagents", "MCP servers"][i]}{" "}
                              <span className="text-ink-faint">
                                {i ? counts[i - 1] : data.length}
                              </span>
                            </MenuCheckboxItem>
                          </Fragment>
                        ))}
                      </MenuContent>
                    </Menu>
                  )}
                  <Menu>
                    <MenuTrigger className="h-8" aria-label="Stack">
                      <span className="text-ink-faint">Stack</span>
                      <span className={stack ? "font-mono" : undefined}>
                        {stack || "All"}
                      </span>
                    </MenuTrigger>
                    <MenuContent align="end" className="w-62">
                      <MenuCheckboxItem
                        checked={!stack}
                        onSelect={() => update({ stack: "" })}
                      >
                        All stacks
                      </MenuCheckboxItem>
                      {[true, false].map((on) => {
                        const group = stacks.filter((s) => s.on === on);
                        return (
                          group.length > 0 && (
                            <Fragment key={String(on)}>
                              <MenuCaption>
                                {on ? "On for your agents" : "Off"}
                              </MenuCaption>
                              {group.map(({ name }) => (
                                <MenuCheckboxItem
                                  key={name}
                                  checked={stack === name}
                                  onSelect={() => update({ stack: name })}
                                >
                                  <span className="font-mono">{name}</span>
                                </MenuCheckboxItem>
                              ))}
                            </Fragment>
                          )
                        );
                      })}
                    </MenuContent>
                  </Menu>
                  <Select
                    className="h-8"
                    prefix="Sort"
                    aria-label="Sort"
                    value={sort}
                    options={sorts}
                    onChange={(key) => applySort(key)}
                  />
                </div>
              )}
              {data.length || archived.length ? (
                <Card className="overflow-x-auto">
                  <Table className="min-w-250 table-fixed">
                    <colgroup>
                      <col className="w-56 max-lg:w-44" />
                      <col />
                      <col className="w-40 max-lg:w-32" />
                      <col className="w-24" />
                      <col className="w-24" />
                      <col className="w-56 max-lg:w-48" />
                    </colgroup>
                    <thead>
                      <TableHeaderRow>
                        {header("name", "Name")}
                        <TableHead>Description</TableHead>
                        <TableHead>Shared with</TableHead>
                        {header("uses", "30d uses")}
                        <TableHead>Last used</TableHead>
                        {header("changed", "Last change")}
                      </TableHeaderRow>
                    </thead>
                    <tbody>
                      {displayed.map((row) => (
                        <TableRow
                          key={row.name}
                          className={
                            row.state === "archived" ||
                            row.reachesAgents === false
                              ? "hover:bg-sub relative opacity-60"
                              : "hover:bg-sub relative"
                          }
                        >
                          <TableCell className="truncate font-mono">
                            <Link
                              className="after:absolute after:inset-0"
                              to={"/skills/" + row.name}
                            >
                              {row.name}{" "}
                              {row.kind && row.kind !== "skill" && (
                                <span className="text-ink-faint font-sans">
                                  {row.kind === "agent"
                                    ? "Subagent"
                                    : "MCP server"}
                                </span>
                              )}
                              {row.source && (
                                <GitHubMark
                                  className="text-ink-faint ml-2"
                                  label="Lives in GitHub"
                                />
                              )}
                            </Link>
                          </TableCell>
                          <TableCell className="truncate">
                            {row.state === "deprecated"
                              ? retirementNote(row)
                              : row.description}
                          </TableCell>
                          <TableCell className="truncate">
                            {audience(row)}
                          </TableCell>

                          <UsageCells row={row} />
                          <TableCell className="text-label text-ink-faint truncate">
                            {ago(row.createdAt)} ·{" "}
                            {row.authorAgent
                              ? `${row.authorName.trim().split(/\s+/)[0]}'s agent`
                              : row.authorName}
                          </TableCell>
                        </TableRow>
                      ))}
                      {!displayed.length && (
                        <tr>
                          <TableCell colSpan={6} className="py-12 text-center">
                            <p className="text-ink-soft mb-3">
                              {words.length ? (
                                <>
                                  No skills
                                  {stack && (
                                    <>
                                      {" "}
                                      in{" "}
                                      <span className="font-mono">{stack}</span>
                                    </>
                                  )}{" "}
                                  match “{q.trim()}”
                                </>
                              ) : (
                                "No skills match these filters"
                              )}
                            </p>
                            <Button
                              onClick={() =>
                                update({ q: "", owner: "", stack: "" })
                              }
                            >
                              Clear filters
                            </Button>
                          </TableCell>
                        </tr>
                      )}
                    </tbody>
                  </Table>
                </Card>
              ) : (
                <EmptySkills
                  bring={connected ? bring : undefined}
                  create={newMenu}
                  github={() => setImporting("github")}
                />
              )}
              {archived.length > 0 && (
                <div className="text-ink-faint mt-3">
                  {archived.length} archived{" "}
                  {archived.some((s) => s.kind && s.kind !== "skill")
                    ? archived.length === 1
                      ? "item"
                      : "items"
                    : archived.length === 1
                      ? "skill"
                      : "skills"}{" "}
                  <Button
                    variant="bare"
                    onClick={() => setShowArchived(!showArchived)}
                  >
                    {showArchived ? "Hide" : "Show"}
                  </Button>
                </div>
              )}
            </>
          ))}
      </div>
      {importing === "zip" && (
        <ZipImport
          visible={(data ?? []).map((row) => row.name)}
          close={() => setImporting(null)}
          saved={saved}
        />
      )}
      {importing === "github" && (
        <ImportSkill close={() => setImporting(null)} saved={saved} />
      )}
      {message && <p role="status">{message}</p>}
      {editing && (
        <SkillEditor
          kind={editing}
          close={() => setEditing(null)}
          saved={(s) => navigate("/skills/" + s.name)}
        />
      )}
    </>
  );
}
