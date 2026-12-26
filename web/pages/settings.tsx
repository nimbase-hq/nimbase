import { Security } from "../components/security";
import { AccessTokens } from "../components/access-tokens";
import { Billing } from "../components/billing";
import { type ReactNode, useContext, useState } from "react";
import { Link, useNavigate } from "react-router";
import { z } from "zod";
import { people, workspace, named } from "../../shared/skills";
import { Account } from "../session";
import { request } from "../lib/api";
import { useAction } from "../lib/action";
import { PageHeader } from "../components/page-header";
import { Card } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Segmented } from "../components/ui/segmented";
import { Tooltip } from "../components/ui/tooltip";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";

function Row({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <div className="border-line-soft flex min-h-14 items-center justify-between gap-4 border-b px-4 py-3 last:border-0">
      <div className="flex items-center gap-1 font-medium">
        {label}
        {tip && <Tooltip label={"About " + label.toLowerCase()} text={tip} />}
      </div>
      {children}
    </div>
  );
}
function Field({
  label,
  value,
  save,
  tip,
  maxLength,
}: {
  label: string;
  value: string;
  save: (v: string) => Promise<string>;
  tip?: string;
  maxLength?: number;
}) {
  const [draft, setDraft] = useState(value);
  const action = useAction();
  return (
    <Row label={label} tip={tip}>
      <div className="grid w-75 max-w-1/2 grid-cols-1 gap-1">
        <Input
          aria-label={label}
          value={draft}
          maxLength={maxLength}
          disabled={action.busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={() => {
            if (draft !== value)
              void action.run(async () => setDraft(await save(draft)));
          }}
        />
        {action.error && (
          <p className="text-danger" role="alert">
            {action.error}
          </p>
        )}
      </div>
    </Row>
  );
}
export function Settings() {
  const account = useContext(Account)!,
    ws = account.session.workspace!,
    user = account.session.user!,
    navigate = useNavigate();
  const [dialog, setDialog] = useState<
      "workspace" | "account" | "alone" | "blocked" | null
    >(null),
    [confirm, setConfirm] = useState("");
  const opening = useAction(),
    deleting = useAction(),
    links = useAction();
  async function patch(values: Record<string, string | boolean>) {
    const saved = await request("workspace", workspace, "PATCH", values);
    account.setWorkspace(saved);
    return saved;
  }
  function remove(kind: "account" | "workspace") {
    return (
      <Card>
        <Row label={"Delete " + kind}>
          <Button
            variant="danger"
            disabled={opening.busy}
            onClick={() => {
              setConfirm("");
              if (kind === "workspace") setDialog(kind);
              else
                void opening.run(async () => {
                  const members = await request("people", people);
                  setDialog(
                    members.length === 1
                      ? "alone"
                      : members.some(
                            (p) => p.role === "admin" && p.email !== user.email,
                          )
                        ? "account"
                        : "blocked",
                  );
                });
            }}
          >
            Delete
          </Button>
        </Row>
        {kind === "account" && opening.error && (
          <p role="alert">{opening.error}</p>
        )}
      </Card>
    );
  }
  return (
    <>
      <PageHeader>Settings</PageHeader>
      <div className="grid max-w-200 grid-cols-1 gap-8 p-6">
        {ws.role === "admin" && <Billing workspaceId={ws.id} />}
        {ws.role === "admin" && <Security key={ws.id} />}
        <section className="grid grid-cols-1 gap-3">
          <h2 className="text-lead font-semibold">Account</h2>
          <Card>
            <Field
              label="Name"
              maxLength={60}
              value={user.name}
              save={async (name) => {
                const saved = await request("account", named, "PATCH", {
                  name,
                });
                account.setName(saved.name);
                return saved.name;
              }}
            />
            <Row label="Email">
              <span className="text-ink-soft w-75 max-w-1/2 px-3 break-all">
                {user.email}
              </span>
            </Row>
          </Card>
          {remove("account")}
        </section>
        {ws.role === "admin" && (
          <section className="grid grid-cols-1 gap-3">
            <h2 className="text-lead font-semibold">Workspace</h2>
            <Card>
              <Field
                label="Workspace name"
                maxLength={60}
                value={ws.name}
                save={async (name) => (await patch({ name })).name}
              />
              <Field
                label="Join by email domain"
                tip="Anyone who signs in with an email at this domain joins without an invite."
                value={ws.joinDomain ?? ""}
                save={async (joinDomain) =>
                  (await patch({ joinDomain })).joinDomain ?? ""
                }
              />
              <Row
                label="Public skill links"
                tip="People can turn on a link that lets anyone view a skill without signing in."
              >
                <div>
                  <Segmented
                    aria-label="Public skill links"
                    options={["Off", "On"]}
                    value={ws.publicLinks === false ? "Off" : "On"}
                    disabled={links.busy}
                    onValueChange={(v) =>
                      links.run(async () => {
                        await patch({ publicLinks: v === "On" });
                      })
                    }
                  />
                  {links.error && <p role="alert">{links.error}</p>}
                </div>
              </Row>
              <Row label="Export skills">
                <Button asChild>
                  <a href="/api/workspace/export" download>
                    Download zip
                  </a>
                </Button>
              </Row>
            </Card>
            <AccessTokens key={ws.id} />
            {remove("workspace")}
          </section>
        )}
      </div>
      {dialog && (
        <Dialog open onOpenChange={() => setDialog(null)}>
          <DialogContent
            className="top-[min(10rem,18vh)] translate-y-0"
            title={
              dialog === "workspace"
                ? "Delete " + ws.name + "?"
                : dialog === "blocked"
                  ? "Make someone else an admin first"
                  : "Delete your account?"
            }
          >
            {dialog !== "blocked" && (
              <p className="text-caption text-ink-faint -mt-3">
                {dialog === "workspace"
                  ? "Every skill and stack in it is deleted for good."
                  : dialog === "alone"
                    ? ws.name + " and every skill in it are deleted for good."
                    : "Your private skills are deleted. Skills you shared stay in " +
                      ws.name +
                      "."}
              </p>
            )}
            {dialog === "workspace" && (
              <label className="grid gap-2">
                <span>
                  Type <strong>{ws.name}</strong> to confirm
                </span>
                <Input
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </label>
            )}
            {deleting.error && (
              <p role="alert" className="text-danger">
                {deleting.error}
              </p>
            )}
            <DialogFooter className="justify-end gap-2">
              <Button onClick={() => setDialog(null)}>Cancel</Button>
              {dialog === "blocked" ? (
                <Button variant="primary" asChild>
                  <Link to="/people">Go to People</Link>
                </Button>
              ) : (
                <Button
                  variant="danger"
                  disabled={
                    deleting.busy ||
                    (dialog === "workspace" && confirm !== ws.name)
                  }
                  onClick={() =>
                    deleting.run(async () => {
                      const isWorkspace = dialog === "workspace";
                      await request(
                        isWorkspace ? "workspace" : "account",
                        z.null(),
                        "DELETE",
                        isWorkspace ? { name: confirm } : undefined,
                      );
                      await account.refresh();
                      navigate("/", { replace: true });
                    })
                  }
                >
                  Delete {dialog === "workspace" ? "workspace" : "account"}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
