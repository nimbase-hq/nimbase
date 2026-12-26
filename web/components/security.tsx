import { useState } from "react";
import { z } from "zod";
import { securityOverview, type Finding } from "../../shared/security";
import { skillDetail } from "../../shared/skills";
import { request, useResource } from "../lib/api";
import { useAction } from "../lib/action";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

export function Findings({ findings }: { findings: Finding[] }) {
  return (
    <ul className="text-label grid gap-1 break-words">
      {findings.map((f) => (
        <li key={JSON.stringify([f.path, f.rule, f.line])}>
          <bdi className="font-mono">{f.path}</bdi>
          {f.line && " · line " + f.line} — {f.message}
        </li>
      ))}
    </ul>
  );
}
const snapshot = skillDetail.pick({ files: true, attachments: true });
type Pending = z.infer<typeof securityOverview>["pending"][number];
function Review({
  item,
  busy,
  decide,
}: {
  item: Pending;
  busy: boolean;
  decide: (decision: "approved" | "rejected") => void;
}) {
  const [open, setOpen] = useState(false);
  const { data, error } = useResource(
    open ? "skills/" + item.name + "/versions/" + item.version : null,
    snapshot,
  );
  return (
    <div className="grid gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {item.name} · v{item.version} {item.author && " · " + item.author}
        </span>
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Review"}
        </Button>
      </div>
      <Findings findings={item.findings} />
      {open &&
        (error ? (
          <p role="alert">{error}</p>
        ) : data ? (
          <>
            <div className="max-h-80 overflow-auto">
              {data.files.map((f) => (
                <details key={f.path}>
                  <summary className="cursor-pointer py-1 font-mono break-all">
                    <bdi>{f.path}</bdi>
                  </summary>
                  <pre className="bg-sub text-label p-3 break-all whitespace-pre-wrap">
                    {f.content}
                  </pre>
                </details>
              ))}
              {data.attachments?.map((f) => (
                <p key={f.path} className="break-all">
                  {f.path} · {f.size} bytes · No preview
                </p>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                disabled={busy}
                variant="danger"
                onClick={() => decide("rejected")}
              >
                Reject
              </Button>
              <Button
                disabled={busy}
                variant="primary"
                onClick={() => decide("approved")}
              >
                Approve v{item.version}
              </Button>
            </div>
          </>
        ) : (
          <p>Loading files…</p>
        ))}
    </div>
  );
}
const actions: Record<string, string> = {
  review: "Enabled approval",
  warn: "Enabled warnings only",
  approved: "Approved",
  rejected: "Rejected",
  pending: "Held for review",
  warning: "Flagged",
  "warning-package": "Package scan flagged",
  "pending-package": "Held after package scan",
  "warning-incomplete": "Package scan incomplete",
  "pending-incomplete": "Held after incomplete package scan",
};
export function Security() {
  const { data, error, setData } = useResource("security", securityOverview);
  const action = useAction();
  const save = (method: string, input: unknown) =>
    action.run(async () =>
      setData(await request("security", securityOverview, method, input)),
    );
  return (
    <section id="security" className="grid grid-cols-1 gap-3">
      <h2 className="text-lead font-semibold">Skill security</h2>
      {(error || action.error) && (
        <p role="alert" className="text-danger">
          {error || action.error}
        </p>
      )}
      {data && (
        <>
          <Card className="grid gap-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">Flagged versions</span>
              {data.eligible || data.policy === "review" ? (
                <Segmented
                  aria-label="Flagged versions"
                  disabled={action.busy}
                  options={["Warn", "Require approval"]}
                  value={data.policy === "review" ? "Require approval" : "Warn"}
                  onValueChange={(v) =>
                    void save("PUT", {
                      policy: v === "Warn" ? "warn" : "review",
                    })
                  }
                />
              ) : (
                <span>Warn</span>
              )}
            </div>
            <p className="text-ink-soft text-label">
              {data.packageScanning
                ? "Built-in and offline package checks are enabled. "
                : "Only built-in checks are enabled. "}
              {data.policy === "review"
                ? "Agents keep the last released version until an admin approves a flagged update. New flagged skills stay unavailable."
                : "New versions reach agents even when flagged. Existing holds stay in place."}{" "}
              {!data.eligible && "Approval is available on Organization."}
            </p>
          </Card>
          {data.pending.length > 0 && (
            <>
              <h3 className="font-medium">
                Awaiting review ({data.pending.length})
              </h3>
              <Card className="divide-line-soft min-w-0 divide-y">
                {data.pending.map((item) => (
                  <Review
                    key={item.id}
                    item={item}
                    busy={action.busy}
                    decide={(decision) =>
                      void save("POST", { id: item.id, decision })
                    }
                  />
                ))}
              </Card>
            </>
          )}
          <details>
            <summary className="cursor-pointer font-medium">
              Security history
            </summary>
            <ol className="divide-line-soft text-label mt-2 divide-y">
              {data.events.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap justify-between gap-2 py-2"
                >
                  <span>
                    {actions[e.action]} {e.name && e.name + " v" + e.version} ·{" "}
                    {e.actor ?? "Former member"}
                  </span>
                  <time className="text-ink-soft" dateTime={e.createdAt}>
                    {new Date(e.createdAt).toLocaleString()}
                  </time>
                </li>
              ))}
            </ol>
            <p className="text-label text-ink-soft">
              {data.events.length
                ? "Showing up to 100 recent events."
                : "No security events yet."}
            </p>
          </details>
        </>
      )}
    </section>
  );
}
