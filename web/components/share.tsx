import { deliveryError } from "./invite";
import { Mail, UserMinus } from "lucide-react";
import { useContext, useState } from "react";
import { useNavigate } from "react-router";
import { z } from "zod";
import { people, teams, skillAccess } from "../../shared/skills";
import { Account } from "../session";
import { useResource, request } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ListRow } from "./ui/list-row";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import {
  Menu,
  MenuTrigger,
  MenuContent,
  MenuCheckboxItem,
  MenuSeparator,
  MenuItem,
} from "./ui/menu";
type Access = z.infer<typeof skillAccess>;
type Grant = Access["grants"][number];
export function grantName(g: Grant) {
  if (g.pending)
    return (
      <>
        {g.name}{" "}
        <span className="text-caption text-ink-faint border-line-soft rounded border px-1">
          Pending
        </span>
      </>
    );
  return g.kind === "workspace" ? "Everyone at " + g.name : g.name;
}
export function Share({
  useOnly = false,
  resource = "skills",
  onAccessLost,
  name,
  access,
  update,
  close,
}: {
  useOnly?: boolean;
  resource?: "skills" | "stacks";
  onAccessLost?: () => void;
  name: string;
  access: Access;
  update: (a: Access) => void;
  close: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const workspace = useContext(Account)!.session.workspace!;
  const url =
    location.origin + (resource === "skills" ? "/s/" : "/k/") + access.link;
  const action = useAction();
  const base = resource + "/" + name;
  async function refresh() {
    update(await request(base + "/access", skillAccess));
  }
  function save(grants: Grant[]) {
    return action.run(async () => {
      const next = await request(
        resource + "/" + name + "/access",
        skillAccess.nullable(),
        "PUT",
        {
          grants: grants
            .filter((g) => !g.pending)
            .map(({ kind, id, level }) => ({ kind, id, level })),
        },
      );
      if (!next) {
        onAccessLost?.();
        navigate("/");
        return;
      }
      update(next);
      if (!next.canChangeAccess) close();
    });
  }
  function changePending(g: Grant, level: Grant["level"] | null) {
    return action.run(async () => {
      await request(base + "/pending/" + g.id, z.null(), "PATCH", { level });
      await refresh();
    });
  }
  const error = action.error;
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!action.busy) close();
      }}
    >
      <DialogContent title={"Share " + name}>
        <SubjectPicker
          grants={access.grants}
          busy={action.busy}
          invite={
            workspace.role === "admin" && access.canChangeAccess
              ? (email) =>
                  action.run(async () => {
                    const { unsent } = await request(
                      base + "/invite-share",
                      z.object({ unsent: z.array(z.string()) }),
                      "POST",
                      { email },
                    );
                    await refresh();
                    if (unsent.length) throw new Error(deliveryError(unsent));
                  })
              : undefined
          }
          includeWorkspace
          add={(g) => save([...access.grants, g])}
        />
        {access.grants.length > 0 && (
          <div className="-mx-2 max-h-64 overflow-auto">
            {access.grants.map((g) => (
              <ListRow
                key={g.kind + g.id}
                title={grantName(g)}
                meta={g.detail}
                trailing={
                  <Menu>
                    <MenuTrigger disabled={action.busy}>
                      Can {g.level}
                    </MenuTrigger>
                    <MenuContent align="end">
                      {(useOnly
                        ? (["use"] as const)
                        : (["use", "edit"] as const)
                      ).map((level) => (
                        <MenuCheckboxItem
                          key={level}
                          checked={g.level === level}
                          onSelect={() =>
                            g.pending
                              ? changePending(g, level)
                              : save(
                                  access.grants.map((other) =>
                                    other === g ? { ...g, level } : other,
                                  ),
                                )
                          }
                        >
                          Can {level}
                        </MenuCheckboxItem>
                      ))}
                      <MenuSeparator />
                      <MenuItem
                        danger
                        onSelect={() =>
                          g.pending
                            ? changePending(g, null)
                            : save(access.grants.filter((other) => other !== g))
                        }
                      >
                        <UserMinus />
                        Remove access
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                }
              />
            ))}
          </div>
        )}
        {(access.publicLinks ?? workspace.publicLinks) !== false && (
          <div
            className={
              access.grants.length
                ? "border-line-soft border-t pt-2"
                : undefined
            }
          >
            <ListRow
              title="Anyone with the link"
              meta={
                resource === "stacks" && access.link
                  ? "Can view, download and add it to their Nimbase"
                  : undefined
              }
              trailing={
                <Menu>
                  <MenuTrigger disabled={action.busy}>
                    {access.link ? "Can view" : "Off"}
                  </MenuTrigger>
                  <MenuContent align="end">
                    {[false, true].map((enabled) => (
                      <MenuCheckboxItem
                        key={String(enabled)}
                        checked={Boolean(access.link) === enabled}
                        onSelect={() =>
                          action.run(async () => {
                            const { token } = await request(
                              resource + "/" + name + "/link",
                              z.object({ token: z.string().nullable() }),
                              "PUT",
                              { enabled },
                            );
                            setCopied(false);
                            update({ ...access, link: token });
                          })
                        }
                      >
                        {enabled ? "Can view" : "Off"}
                      </MenuCheckboxItem>
                    ))}
                  </MenuContent>
                </Menu>
              }
            />
            {resource === "stacks" && typeof access.link === "string" && (
              <div className="bg-code text-code-ink rounded-control flex items-center justify-between gap-2 px-3 py-1">
                <code className="truncate">{url}</code>
                <Button
                  variant="bare"
                  onClick={() =>
                    action.run(async () => {
                      await navigator.clipboard.writeText(url);
                      setCopied(true);
                    })
                  }
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <DialogFooter className="justify-end">
          {resource === "skills" &&
            (access.publicLinks ?? workspace.publicLinks) !== false &&
            typeof access.link === "string" && (
              <Button
                className="mr-auto"
                onClick={() =>
                  action.run(async () => {
                    await navigator.clipboard.writeText(
                      location.origin + "/s/" + access.link,
                    );
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1600);
                  })
                }
              >
                {copied ? "Copied" : "Copy link"}
              </Button>
            )}
          <Button disabled={action.busy} onClick={close}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SubjectPicker({
  grants,
  add,
  busy = false,
  includeWorkspace = false,
  invite,
}: {
  grants: Grant[];
  add: (g: Grant) => void;
  busy?: boolean;
  includeWorkspace?: boolean;
  invite?: (email: string) => void;
}) {
  const workspace = useContext(Account)!.session.workspace!;
  const members = useResource("people", people);
  const groups = useResource("teams", teams);
  const [query, search] = useState("");

  const subjects: Omit<Grant, "level">[] = [
    {
      id: workspace.id,
      kind: "workspace",
      name: workspace.name,
      detail: "Workspace",
    },
    ...(members.data ?? []).flatMap((p) =>
      p.id
        ? [{ id: p.id, kind: "user" as const, name: p.name, detail: p.email }]
        : [],
    ),
    ...(groups.data ?? []).map((t) => ({
      id: t.id,
      kind: "team" as const,
      name: t.name,
      detail: "Team",
    })),
  ];
  const email = query.trim().toLowerCase();
  const canInvite =
    invite &&
    z.email().safeParse(email).success &&
    !members.data?.some((p) => p.email.toLowerCase() === email) &&
    !grants.some((g) => g.pending && g.name === email);
  const matches = subjects
    .filter(
      (s) =>
        (includeWorkspace || s.kind !== "workspace") &&
        !grants.some((g) => g.id === s.id && g.kind === s.kind) &&
        (
          (s.kind === "workspace" ? "Everyone at " : "") +
          s.name +
          " " +
          s.detail
        )
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .slice(0, 6);
  return (
    <>
      {" "}
      <Input
        placeholder="Add a person or team"
        aria-label="Add a person or team"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {query.trim() && (
        <div className="grid">
          {members.data &&
            groups.data &&
            !matches.length &&
            (canInvite ? (
              <Button
                variant="bare"
                className="h-auto justify-start py-2 text-left"
                disabled={busy}
                onClick={() => {
                  invite(email);
                  search("");
                }}
              >
                <Mail />
                <span>
                  Invite {email} and share
                  <span className="text-label text-ink-faint block font-normal">
                    Not in {workspace.name} yet. Gets access when they join.
                  </span>
                </span>
              </Button>
            ) : (
              <p className="text-ink-faint">No people or teams found.</p>
            ))}
          {matches.map((s) => (
            <Button
              disabled={busy}
              variant="bare"
              className="justify-start"
              key={s.kind + s.id}
              onClick={() => {
                add({ ...s, level: "use" });
                search("");
              }}
            >
              {s.kind === "workspace" ? "Everyone at " : ""}
              {s.name}
            </Button>
          ))}
        </div>
      )}
      {(members.error || groups.error) && (
        <p role="alert">{members.error || groups.error}</p>
      )}
    </>
  );
}
