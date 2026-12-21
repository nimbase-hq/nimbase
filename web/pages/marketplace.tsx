import { Fragment, useState } from "react";
import { Link } from "react-router";
import { z } from "zod";
import { AgentLogo } from "../components/agent-logos";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { CommandBlock } from "../components/ui/command-block";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { GitHubMark } from "../components/ui/github-mark";
import { Tag } from "../components/ui/tag";
import { useAction } from "../lib/action";
import { request } from "../lib/api";
import { PullRequest } from "./stack-repos";

export const marketplaceState = z.object({
  fullName: z.string().nullable(),
  error: z.string().nullable().optional(),
  status: z.enum([
    "not set up",
    "pull request open",
    "needs review",
    "up to date",
  ]),
  refreshPending: z.boolean().optional(),
  prUrl: z.string().nullable(),
  stacks: z.array(z.object({ name: z.string(), id: z.string() })),
  reviews: z.array(
    z.object({ stack: z.string(), repoId: z.string(), skill: z.string() }),
  ),
  connections: z.array(
    z.object({
      platform: z.string(),
      instruction: z.string(),
      docs: z.string(),
      audience: z.enum(["team", "person"]),
    }),
  ),
});
export const marketplaceChoices = z.object({
  repos: z.array(z.object({ fullName: z.string(), public: z.boolean() })),
});
export function Marketplace({
  data,
  repos,
  changed,
}: {
  data: z.infer<typeof marketplaceState>;
  repos: z.infer<typeof marketplaceChoices>["repos"];
  changed: (state: z.infer<typeof marketplaceState>) => void;
}) {
  const [dialog, show] = useState<"picker" | "apps" | "off">();
  const [selected, select] = useState("");
  const action = useAction();
  function picker() {
    select(data.fullName ?? repos[0].fullName);
    show("picker");
  }
  function save(fullName: string | null) {
    void action.run(async () => {
      changed(
        await request("marketplace", marketplaceState, "PUT", { fullName }),
      );
      show(undefined);
    });
  }
  return (
    <section aria-label="Plugin marketplace" className="mt-4 grid gap-3">
      <header className="flex items-center justify-between">
        <h2 className="text-lead font-semibold">Plugin marketplace</h2>
        {data.fullName && (
          <Button onClick={() => show("apps")}>Connect apps</Button>
        )}
      </header>
      <Card>
        {data.fullName ? (
          <>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <GitHubMark />
              <span className="flex-1 font-mono">{data.fullName}</span>
              <span>
                {data.error
                  ? data.error
                  : data.refreshPending
                    ? "Refresh pending"
                    : data.status === "needs review"
                      ? (data.error ?? "Needs a look")
                      : data.status === "pull request open"
                        ? "Update open"
                        : "Up to date"}
              </span>
              {data.prUrl && (
                <PullRequest
                  bare
                  pr={{
                    url: data.prUrl,
                    number: Number(data.prUrl.split("/").pop()),
                  }}
                />
              )}
              {data.reviews.length > 0 && (
                <Button asChild>
                  <Link to="/integrations/marketplace">Review</Link>
                </Button>
              )}
              {repos.length > 0 && (
                <Button variant="bare" onClick={picker}>
                  Change
                </Button>
              )}
              <Button variant="bare" onClick={() => show("off")}>
                Turn off
              </Button>
            </div>
            <div className="border-line-soft flex gap-4 border-t px-4 py-3">
              <span className="text-ink-faint w-14">Stacks</span>
              <span>
                {data.stacks.length
                  ? data.stacks.map(({ name }, i) => (
                      <Fragment key={name}>
                        {i > 0 && ", "}
                        <Link
                          className="font-mono hover:underline"
                          to={"/stacks/" + encodeURIComponent(name)}
                        >
                          {name}
                        </Link>
                      </Fragment>
                    ))
                  : "None yet. Share a stack with the workspace to publish it."}
              </span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-3 p-4">
            <p className="text-ink-soft flex-1">
              Publish shared stacks to one repo your team's apps install from.
            </p>
            <Button variant="primary" onClick={picker}>
              Choose repo
            </Button>
          </div>
        )}
      </Card>
      {dialog && (
        <Dialog
          open
          onOpenChange={() => {
            if (!action.busy) show(undefined);
          }}
        >
          <DialogContent
            className={
              dialog === "apps"
                ? "top-[min(6rem,8dvh)] max-h-[92dvh] translate-y-0 overflow-y-auto sm:top-[min(6rem,12dvh)] sm:max-h-[88dvh]"
                : "max-h-dvh overflow-y-auto"
            }
            size={dialog === "apps" ? "wide" : undefined}
            title={
              dialog === "picker"
                ? "Choose marketplace repo"
                : dialog === "off"
                  ? "Stop publishing to this repo?"
                  : "Connect your apps"
            }
          >
            {dialog === "apps" ? (
              <>
                <p>
                  Add the repo once in each app. Updates arrive on their own.
                </p>
                {(["team", "person"] as const).map((group) => (
                  <section key={group} className="grid gap-2">
                    <h3 className="text-label text-ink-faint">
                      {group === "team"
                        ? "For the whole team"
                        : "For each person"}
                    </h3>
                    {group === "team" && (
                      <CommandBlock
                        prompt={false}
                        command={"https://github.com/" + data.fullName}
                      />
                    )}
                    {data.connections
                      .filter((c) => c.audience === group)
                      .map((c) => (
                        <div
                          key={c.platform}
                          className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-3 py-1"
                        >
                          <a
                            className="flex min-w-0 items-center gap-2 hover:underline [&_svg]:size-4 [&_svg]:shrink-0"
                            title={c.platform}
                            href={c.docs}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <AgentLogo name={c.platform} />
                            <span className="truncate">{c.platform}</span>
                          </a>
                          {group === "team" ? (
                            <span className="text-ink-soft">
                              {c.instruction}
                            </span>
                          ) : (
                            <CommandBlock
                              prompt={!c.instruction.startsWith("/")}
                              command={c.instruction}
                            />
                          )}
                        </div>
                      ))}
                  </section>
                ))}
              </>
            ) : (
              <>
                {dialog === "picker" ? (
                  <>
                    <p>
                      Nimbase opens a pull request with your workspace stacks.
                    </p>
                    <div className="grid max-h-[50dvh] overflow-auto">
                      {repos.map((r) => (
                        <Button
                          key={r.fullName}
                          aria-pressed={selected === r.fullName}
                          variant="bare"
                          className={
                            "justify-start gap-3 font-mono " +
                            (selected === r.fullName ? "bg-accent-tint" : "")
                          }
                          onClick={() => select(r.fullName)}
                        >
                          <GitHubMark />
                          {r.fullName}
                          {r.public && (
                            <Tag className="ml-auto font-sans">Public</Tag>
                          )}
                        </Button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p>The plugins stay in the repo.</p>
                )}
                {action.error && <p role="alert">{action.error}</p>}
                <DialogFooter className="justify-end gap-2">
                  <Button
                    variant="bare"
                    disabled={action.busy}
                    onClick={() => show(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={action.busy}
                    variant={dialog === "off" ? "danger" : "primary"}
                    onClick={() => save(dialog === "off" ? null : selected)}
                  >
                    {dialog === "off" ? "Turn off" : "Open pull request"}
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
