import { deliveryError } from "./invite";
import {
  Building2,
  Globe,
  Link,
  Lock,
  Mail,
  Users,
  UserMinus,
} from "lucide-react";
import { useContext, useState } from "react";
import { useNavigate } from "react-router";
import { z } from "zod";
import { people, teams, skillAccess } from "../../shared/skills";
import { Account } from "../session";
import { useResource, request } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Avatar } from "./ui/avatar";
import type { ReactNode } from "react";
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
function subjectAvatar(s: Pick<Grant, "kind" | "name" | "pending">) {
  if (s.pending) return <Avatar icon={Mail} />;
  if (s.kind === "workspace") return <Avatar icon={Building2} />;
  if (s.kind === "team") return <Avatar icon={Users} />;
  const words = s.name.trim().split(/\s+/);
  return (
    <Avatar
      initials={(
        (words[0][0] ?? "") + (words.length > 1 ? words.at(-1)![0] : "")
      ).toUpperCase()}
    />
  );
}

export const shareRow =
  "rounded-control hover:bg-sub flex min-h-12 items-center gap-3 px-2 py-1.5 text-left";
export function ShareRowContent({
  avatar,
  title,
  meta,
  trailing,
}: {
  avatar: ReactNode;
  title: ReactNode;
  meta: string;
  trailing?: ReactNode;
}) {
  return (
    <>
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="text-body text-ink block truncate font-medium">
          {title}
        </span>
        <span className="text-label text-ink-faint block truncate font-normal">
          {meta}
        </span>
      </span>
      {trailing}
    </>
  );
}

export function GeneralAccess({
  enabled,
  stack,
  busy,
  onChange,
}: {
  enabled: boolean;
  stack?: boolean;
  busy?: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <section>
      <h3 className="text-caption text-ink-faint mb-1 font-medium">
        General access
      </h3>
      <div className={shareRow + " -mx-2"}>
        <ShareRowContent
          avatar={<Avatar icon={enabled ? Globe : Lock} />}
          meta={
            !enabled
              ? "Only people with access can open it"
              : stack
                ? "Can view, download and add it to their Nimbase"
                : "Anyone can open and view it"
          }
          title={
            <Menu>
              <MenuTrigger
                variant="bare"
                className="text-body text-ink h-auto pl-0 font-medium"
                disabled={busy}
              >
                {enabled ? "Anyone with the link" : "Restricted"}
              </MenuTrigger>
              <MenuContent align="end">
                {[false, true].map((choice) => (
                  <MenuCheckboxItem
                    key={String(choice)}
                    checked={enabled === choice}
                    onSelect={() => onChange(choice)}
                  >
                    {choice ? "Anyone with the link" : "Restricted"}
                  </MenuCheckboxItem>
                ))}
              </MenuContent>
            </Menu>
          }
        />
      </div>
    </section>
  );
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
  const { session } = useContext(Account)!;
  const workspace = session.workspace!;
  const user = session.user!;
  const own = access.grants.find((g) => g.kind === "user" && g.id === user.id);
  const rank = (g: Grant) =>
    g.pending ? 3 : { workspace: 0, team: 1, user: 2 }[g.kind];
  const ordered = access.grants
    .filter((g) => g !== own)
    .sort((a, b) => rank(a) - rank(b));
  if (own) ordered.unshift(own);
  const url =
    location.origin +
    (typeof access.link === "string"
      ? (resource === "skills" ? "/s/" : "/k/") + access.link
      : "/" + resource + "/" + name);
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
        <section>
          <h3 className="text-caption text-ink-faint mb-1 font-medium">
            People with access
          </h3>
          <div className="-mx-2 max-h-64 overflow-auto">
            {!own && (
              <div className={shareRow}>
                <ShareRowContent
                  avatar={subjectAvatar({ kind: "user", name: user.name })}
                  title={user.name + " (you)"}
                  meta={user.email}
                  trailing={
                    <span className="text-label text-ink-faint pr-7">
                      Can {access.level}
                    </span>
                  }
                />
              </div>
            )}
            {ordered.map((g) => (
              <div key={g.kind + g.id} className={shareRow}>
                <ShareRowContent
                  avatar={subjectAvatar(g)}
                  title={
                    (g.kind === "workspace" ? "Everyone at " : "") +
                    g.name +
                    (g === own ? " (you)" : "")
                  }
                  meta={g.pending ? "Invited, hasn't joined yet" : g.detail}
                  trailing={
                    <Menu>
                      <MenuTrigger variant="bare" disabled={action.busy}>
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
                              : save(
                                  access.grants.filter((other) => other !== g),
                                )
                          }
                        >
                          <UserMinus />
                          Remove access
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  }
                />
              </div>
            ))}
          </div>
        </section>
        {(access.publicLinks ?? workspace.publicLinks) !== false && (
          <GeneralAccess
            enabled={Boolean(access.link)}
            stack={resource === "stacks"}
            busy={action.busy}
            onChange={(enabled) =>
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
          />
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            icon={<Link />}
            onClick={() =>
              action.run(async () => {
                await navigator.clipboard.writeText(url);
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              })
            }
          >
            {copied ? "Copied" : "Copy link"}
          </Button>
          <Button variant="primary" disabled={action.busy} onClick={close}>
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
    <div className="relative">
      <Input
        className="w-full"
        placeholder={
          invite ? "Add people, teams or emails" : "Add people or teams"
        }
        aria-label={
          invite ? "Add people, teams or emails" : "Add people or teams"
        }
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {query.trim() && (
        <div className="rounded-card bg-surface shadow-pop absolute inset-x-0 top-full z-20 mt-1.5 grid p-1">
          {members.data &&
            groups.data &&
            !matches.length &&
            (canInvite ? (
              <Button
                variant="bare"
                type="button"
                className={shareRow + " font-normal"}
                disabled={busy}
                onClick={() => {
                  invite(email);
                  search("");
                }}
              >
                <ShareRowContent
                  avatar={<Avatar icon={Mail} />}
                  title={"Invite " + email}
                  meta={"Not in " + workspace.name + " yet"}
                />
              </Button>
            ) : (
              <p className="text-ink-faint px-2 py-1.5">
                No people or teams found.
              </p>
            ))}
          {matches.map((s) => (
            <Button
              variant="bare"
              type="button"
              disabled={busy}
              className={shareRow}
              aria-label={
                s.kind === "workspace" ? "Everyone at " + s.name : s.name
              }
              key={s.kind + s.id}
              onClick={() => {
                add({ ...s, level: "use" });
                search("");
              }}
            >
              <ShareRowContent
                avatar={subjectAvatar(s)}
                title={(s.kind === "workspace" ? "Everyone at " : "") + s.name}
                meta={s.detail}
              />
            </Button>
          ))}
        </div>
      )}
      {(members.error || groups.error) && (
        <p role="alert" className="text-danger">
          {members.error || groups.error}
        </p>
      )}
    </div>
  );
}
