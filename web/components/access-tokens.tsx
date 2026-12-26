import { useState } from "react";
import { z } from "zod";
import { ago, request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Segmented } from "./ui/segmented";
import { CommandBlock } from "./ui/command-block";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import {
  Table,
  TableHead,
  TableHeaderRow,
  TableRow,
  TableCell,
} from "./ui/table";

const token = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  stack: z.string().nullable(),
  creator: z.string(),
  created: z.string(),
  lastUsed: z.string().nullable(),
  expires: z.string().nullable(),
});
const tokens = z.array(token);
type Token = z.infer<typeof tokens>[number];
const stacksSchema = z.array(z.object({ name: z.string() }));
const choices = [
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "365", label: "In 1 year" },
  { value: "never", label: "Never" },
];
function daysUntil(value: string) {
  return Math.ceil((Date.parse(value) - Date.now()) / 86400000);
}
function dateLabel(value: string) {
  const date = new Date(value);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}
function NewToken({
  close,
  created,
}: {
  close: () => void;
  created: (row: Token) => void;
}) {
  const [name, setName] = useState(""),
    [scope, setScope] = useState("Whole workspace"),
    [stack, setStack] = useState(""),
    [expires, setExpires] = useState("90"),
    [value, setValue] = useState("");
  const stacks = useResource(
    scope === "One stack" ? "stacks" : null,
    stacksSchema,
  );
  const selected = stack || stacks.data?.[0]?.name;
  const action = useAction();
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title={value ? "Copy your token" : "New access token"}>
        {value ? (
          <>
            <p>You won't be able to see it again.</p>
            <CommandBlock prompt={false} command={value} />
            <p>
              Use it in CI:{" "}
              <code>NIMBASE_TOKEN=… nimbase install --frozen</code>
            </p>
            <DialogFooter className="justify-end">
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <p>It can read and download skills. It can't change anything.</p>
            <label className="grid gap-1">
              Name
              <Input
                required
                maxLength={60}
                value={name}
                placeholder="CI for web app"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="grid gap-1">
              Can read
              <div className="flex gap-2">
                <Segmented
                  aria-label="Can read"
                  options={["Whole workspace", "One stack"]}
                  value={scope}
                  onValueChange={setScope}
                />
                {scope === "One stack" && (
                  <Select
                    aria-label="Stack"
                    value={selected ?? ""}
                    onChange={setStack}
                    options={(stacks.data ?? []).map((s) => ({
                      value: s.name,
                      label: s.name,
                    }))}
                  />
                )}
              </div>
            </div>
            <div className="grid gap-1">
              Expires
              <Select
                aria-label="Expires"
                value={expires}
                onChange={setExpires}
                options={choices}
              />
            </div>
            {(action.error || stacks.error) && (
              <p role="alert">{action.error || stacks.error}</p>
            )}
            <DialogFooter className="justify-end gap-2">
              <Button variant="bare" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={
                  action.busy ||
                  !name.trim() ||
                  (scope === "One stack" && !selected)
                }
                onClick={() =>
                  action.run(async () => {
                    const result = await request(
                      "access-tokens",
                      token.extend({ value: z.string() }),
                      "POST",
                      {
                        name,
                        expires,
                        stack: scope === "One stack" ? selected : null,
                      },
                    );
                    const { value, ...row } = result;
                    setValue(value);
                    created(row);
                  })
                }
              >
                Create token
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
export function AccessTokens() {
  const [revision, refresh] = useState(0),
    [creating, create] = useState(false),
    [revoking, revoke] = useState<Token | null>(null);
  const list = useResource("access-tokens", tokens, revision),
    action = useAction();
  return (
    <section className="grid grid-cols-1 gap-3">
      <header className="flex items-center justify-between">
        <h2 className="text-lead font-semibold">Access tokens</h2>
        <Button onClick={() => create(true)}>New token</Button>
      </header>
      {list.error && <p role="alert">{list.error}</p>}
      {list.data && (
        <Card className="overflow-x-auto">
          {list.data.length === 0 ? (
            <p className="text-ink-faint py-5 text-center">
              No tokens yet. A token lets a CI job install skills without
              signing in.
            </p>
          ) : (
            <Table>
              <thead>
                <TableHeaderRow>
                  {[
                    "Name",
                    "Can read",
                    "Created by",
                    "Created",
                    "Last used",
                    "Expires",
                    "",
                  ].map((h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ))}
                </TableHeaderRow>
              </thead>
              <tbody>
                {list.data.map((t) => {
                  const days = t.expires ? daysUntil(t.expires) : Infinity;
                  const last = !t.lastUsed
                    ? "Never used"
                    : daysUntil(t.lastUsed) <= -7
                      ? dateLabel(t.lastUsed)
                      : ago(t.lastUsed);
                  return (
                    <TableRow
                      key={t.id}
                      className={days <= 0 ? "text-ink-faint" : undefined}
                    >
                      <TableCell>
                        {t.name}{" "}
                        <code className="text-ink-faint">
                          nb_live_{t.prefix}…
                        </code>
                      </TableCell>
                      <TableCell>
                        {t.stack ? <code>{t.stack}</code> : "Whole workspace"}
                      </TableCell>
                      <TableCell>{t.creator}</TableCell>
                      <TableCell>{dateLabel(t.created)}</TableCell>
                      <TableCell>
                        {last === "1d ago" ? "Yesterday" : last}
                      </TableCell>
                      <TableCell
                        className={
                          days <= 7 ? "text-ink font-medium" : undefined
                        }
                      >
                        {days <= 0
                          ? "Expired"
                          : days <= 7
                            ? "In " + days + (days === 1 ? " day" : " days")
                            : t.expires
                              ? dateLabel(t.expires)
                              : "Never"}
                      </TableCell>
                      <TableCell>
                        <Button variant="bare" onClick={() => revoke(t)}>
                          Revoke
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      )}
      {creating && (
        <NewToken
          close={() => create(false)}
          created={(row) => {
            list.setData((rows) => [row, ...(rows ?? [])]);
            refresh((r) => r + 1);
          }}
        />
      )}
      {revoking && (
        <Dialog open onOpenChange={() => revoke(null)}>
          <DialogContent title={"Revoke " + revoking.name + "?"}>
            <p>Jobs that use it stop working right away.</p>
            {action.error && <p role="alert">{action.error}</p>}
            <DialogFooter className="justify-end gap-2">
              <Button onClick={() => revoke(null)}>Cancel</Button>
              <Button
                variant="danger"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await request(
                      "access-tokens/" + revoking.id,
                      z.null(),
                      "DELETE",
                    );
                    list.setData((rows) =>
                      rows?.filter((t) => t.id !== revoking.id),
                    );
                    revoke(null);
                  })
                }
              >
                Revoke token
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
