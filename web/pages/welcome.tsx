import { Fragment, useContext, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { CircleCheck, LoaderCircle, ArrowUpRight } from "lucide-react";
import { Account } from "../session";
import { AccessFrame } from "../components/access-frame";
import { AgentChooser } from "../components/connect-dialog";
import {
  InviteEmails,
  sendInvites,
  useInviteEmails,
} from "../components/invite";
import { PromptCopy } from "../components/prompt-copy";
import { Button } from "../components/ui/button";
import { AgentLogo } from "../components/agent-logos";
import { Card } from "../components/ui/card";
import { useAction } from "../lib/action";
import { useOnboarding } from "../lib/onboarding";
import { agentOptions, matchesAgent, importPrompt } from "../lib/agent-setup";

function Team() {
  const navigate = useNavigate();
  const { field, recipients, canSend } = useInviteEmails();
  const [partial, setPartial] = useState(false);
  const action = useAction();
  return (
    <>
      <InviteEmails {...field} />
      {action.error && (
        <p role="alert" className="text-danger">
          {action.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          disabled={action.busy}
          onClick={() => navigate(partial ? "/people" : "/", { replace: true })}
        >
          {partial ? "Continue" : "Skip"}
        </Button>
        <Button
          variant="primary"
          disabled={action.busy || !canSend}
          onClick={() =>
            action.run(async () => {
              const { unsent } = await sendInvites(recipients);
              if (unsent.length) {
                setPartial(true);
                throw new Error(
                  "Couldn't email " +
                    unsent.join(", ") +
                    ". Copy their link in People.",
                );
              }
              navigate("/", { replace: true });
            })
          }
        >
          {action.busy ? "Sending…" : "Send invites"}
        </Button>
      </div>
    </>
  );
}

function Step({
  state,
  children,
}: {
  state: "done" | "active" | "pending";
  children: ReactNode;
}) {
  return (
    <li className="flex h-18 items-center gap-3 px-4">
      {state === "done" ? (
        <CircleCheck
          aria-hidden="true"
          className="text-success size-4 shrink-0"
        />
      ) : state === "active" ? (
        <LoaderCircle
          aria-hidden="true"
          className="text-ink-faint size-4 shrink-0 motion-safe:animate-spin"
        />
      ) : (
        <span className="border-line size-4 shrink-0 rounded-full border" />
      )}
      {children}
    </li>
  );
}

export function WelcomeContent({
  data,
  error,
  retry,
  admin,
  legal,
}: Pick<ReturnType<typeof useOnboarding>, "data" | "error" | "retry"> & {
  admin: boolean;
  legal?: React.ComponentProps<typeof AccessFrame>["legal"];
}) {
  const navigate = useNavigate();
  const [inviting, setInviting] = useState(false);
  const connected = data?.connected;
  const clients = data?.agents ?? [];
  const options = clients.map((client) =>
    agentOptions.find((option) => matchesAgent(client, option.name)),
  );
  const coding = options.find((option) => option?.group === "coding");
  const agent =
    coding?.name ??
    (options[0]?.name === "Other agent" ? clients[0] : options[0]?.name);
  const run = data?.import ?? null;
  const finished = connected && (!coding || run?.done || run?.found === 0);
  const importing = run && !finished && (run.current || run.imported > 0);
  const hint = !connected
    ? "Use your skills where you already work. Choose your agent to get started."
    : finished
      ? null
      : importing
        ? `Keep ${agent} open until it finishes.`
        : run
          ? `Answer ${agent} to import them.`
          : agent === "Cursor" || agent === "VS Code"
            ? `Paste the prompt into ${agent} to start.`
            : `Answer ${agent} when it asks.`;
  return (
    <AccessFrame wide legal={legal}>
      <div className="grid gap-2">
        <h1 className="text-title font-semibold">
          {inviting
            ? "Invite your team"
            : finished
              ? "You're set up"
              : connected
                ? "Bring in your skills"
                : "Connect your agent"}
        </h1>
        {!inviting && hint && <p className="text-ink-soft">{hint}</p>}
      </div>
      {inviting ? (
        <Team />
      ) : (
        <>
          {!connected ? (
            <AgentChooser />
          ) : (
            <Card>
              <ol className="divide-line-soft divide-y">
                <Step state="done">
                  <span className="flex items-center gap-2 [&>svg]:size-4">
                    <AgentLogo name={agent ?? ""} />
                    {agent} connected
                  </span>
                </Step>
                {coding && (
                  <>
                    <Step state={run ? "done" : "active"}>
                      <div>
                        {!run
                          ? "Finding your skills"
                          : run.found === 0
                            ? "No skills found on this laptop"
                            : `${run.found} ${run.found === 1 ? "skill" : "skills"} found`}
                        {run && run.found > 0 && run.folders.length > 0 && (
                          <p className="text-label text-ink-faint">
                            In{" "}
                            {run.folders.map((folder, i) => (
                              <Fragment key={i}>
                                {i === 0
                                  ? ""
                                  : i === run.folders.length - 1
                                    ? " and "
                                    : ", "}
                                <code className="font-mono">{folder}</code>
                              </Fragment>
                            ))}
                          </p>
                        )}
                      </div>
                    </Step>
                    <Step
                      state={
                        finished ? "done" : importing ? "active" : "pending"
                      }
                    >
                      {finished && run ? (
                        <div>
                          {run.imported} imported{" "}
                          {run.skipped > 0 && (
                            <span className="text-ink-faint ml-1">
                              {run.skipped} skipped
                            </span>
                          )}
                        </div>
                      ) : importing && run ? (
                        <>
                          <div className="min-w-0 flex-1">
                            Importing as private skills
                            <div className="text-label text-ink-faint flex items-center gap-2">
                              <div
                                role="progressbar"
                                aria-label="Imported skills"
                                aria-valuemin={0}
                                aria-valuemax={run.total}
                                aria-valuenow={run.imported}
                                className="rounded-track bg-deep h-1 w-60 shrink overflow-hidden"
                              >
                                <div
                                  className="bg-ink h-full"
                                  style={{
                                    width: `${(100 * run.imported) / Math.max(run.total, 1)}%`,
                                  }}
                                />
                              </div>
                              <span className="shrink-0">
                                {run.imported} of {run.total}
                              </span>
                            </div>
                          </div>
                          {run.current && (
                            <code className="text-label text-ink-faint max-w-1/3 truncate font-mono">
                              {run.current}
                            </code>
                          )}
                        </>
                      ) : (
                        <span className="text-ink-faint">
                          Import as private skills
                        </span>
                      )}
                    </Step>
                  </>
                )}
              </ol>
            </Card>
          )}
          {error && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-danger text-label">
                {error}
              </p>
              <Button variant="bare" onClick={retry}>
                Retry
              </Button>
            </div>
          )}
          <div
            className={
              "flex flex-wrap items-center gap-2 " +
              (connected ? "" : "border-line-soft border-t pt-4")
            }
          >
            <Button
              variant={finished ? "primary" : "bare"}
              onClick={() => navigate("/", { replace: true })}
            >
              {finished ? "View your skills" : "Explore Nimbase"}
              {!connected && <ArrowUpRight />}
            </Button>
            {admin && (
              <Button variant="bare" onClick={() => setInviting(true)}>
                Invite your team
              </Button>
            )}
            {coding && !run && (
              <div className="ml-auto">
                <PromptCopy prompt={importPrompt} quiet />
              </div>
            )}
          </div>
        </>
      )}
    </AccessFrame>
  );
}

export function Welcome() {
  const session = useContext(Account)?.session;
  return (
    <WelcomeContent
      {...useOnboarding()}
      admin={session?.workspace?.role === "admin"}
      legal={session?.legal}
    />
  );
}
