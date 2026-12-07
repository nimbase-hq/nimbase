import { ArrowUpRight, UserRound } from "lucide-react";
import { Invite } from "./invite";
import { openBilling } from "../lib/billing";
import { Tag } from "./ui/tag";
import { useState, useEffect } from "react";
import { z } from "zod";
import { request, useResource } from "../lib/api";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Card } from "./ui/card";
import { useAction } from "../lib/action";
import { inviteResult } from "../../shared/skills";
const billing = z.object({
  subscription: z
    .object({ status: z.string(), ends: z.boolean(), periodEnd: z.number() })
    .nullish(),
  enabled: z.boolean(),
  members: z.number(),
  organization: z.boolean(),
  ready: z.boolean(),
  portal: z.boolean(),
});
export function Billing({ workspaceId }: { workspaceId: string }) {
  const [revision, refresh] = useState(0);
  const { data, error } = useResource("billing", billing, revision);
  const action = useAction();
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const session = new URLSearchParams(window.location.search).get(
    "billing_session",
  );
  const [inviting, setInviting] = useState(false);
  const [sales, setSales] = useState(false);
  const [need, setNeed] = useState("");
  useEffect(() => {
    if (!session) return;
    let current = true;
    const finish = async () => {
      await request("billing/confirm", z.null(), "POST", { session });
      if (!current) return;
      const key = "billing-invite-" + session;
      const draft = sessionStorage.getItem(key);
      let notice =
        "Payment method saved. Organization starts when the fourth person joins.";
      if (draft) {
        const result = await request("invites", inviteResult, "POST", {
          emails: draft.split(/[,\s]+/).filter(Boolean),
        });
        notice = result.unsent.length
          ? "Payment method saved. Copy the pending invitation link from People."
          : "Payment method saved and invitation sent. Only joined members are billed.";
        sessionStorage.removeItem(key);
      }
      if (!current) return;
      window.history.replaceState(null, "", "/settings");
      setMessage(notice);
      refresh((v) => v + 1);
    };
    void finish().catch((e) => {
      if (current) setMessage(e.message);
    });
    return () => {
      current = false;
    };
  }, [session, workspaceId, retry]);
  if (!session && !data?.enabled)
    return error ? <p role="alert">{error}</p> : null;
  return (
    <section className="grid gap-3">
      <h2 className="text-lead font-semibold">Plan</h2>
      {data?.enabled && (
        <Card className="divide-line-soft @container divide-y">
          <div className="flex items-center justify-between gap-4 px-4 py-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lead font-semibold">
                  {data.organization ? "Organization" : "Free"}
                </h3>
                <Tag>Current plan</Tag>
              </div>
              <p className="text-ink-soft mt-1">
                {data.organization
                  ? "Agents and pending invites are free."
                  : "Up to 3 people, including you."}
              </p>
            </div>
            <div className="shrink-0 text-right">
              {data.subscription ? (
                <strong className="text-lead">
                  US${data.members * 10} / month
                </strong>
              ) : (
                !data.organization && (
                  <div
                    aria-hidden="true"
                    className="mb-1 flex justify-end gap-1"
                  >
                    {[0, 1, 2].map((seat) => (
                      <span
                        key={seat}
                        className={
                          seat < data.members
                            ? "bg-accent-tint text-accent grid size-6 place-items-center rounded-full"
                            : "border-line size-6 rounded-full border border-dashed"
                        }
                      >
                        {seat < data.members && (
                          <UserRound className="size-3.5" />
                        )}
                      </span>
                    ))}
                  </div>
                )
              )}
              <p className="text-label text-ink-soft">
                {data.members}
                {data.organization ? " people" : " of 3 people"}
                {data.subscription && " × US$10"}
              </p>
            </div>
          </div>
          {!data.organization && (
            <div className="grid items-center gap-4 px-4 py-5 @md:grid-cols-[1fr_auto] @md:gap-8">
              <div>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <h3 className="font-semibold">Organization</h3>
                  {data.ready ? (
                    <Tag className="text-success bg-success-wash">Ready</Tag>
                  ) : (
                    <span className="text-ink-soft">
                      US$10 per person / month
                    </span>
                  )}
                </div>
                <p className="text-ink-soft mt-1 max-w-[52ch]">
                  {data.ready ? "Payment method saved. " : "Add a card now. "}
                  Billing starts when a fourth person joins. Four people cost
                  US$40 a month. Agents and pending invites are free.
                </p>
              </div>
              {!session && (
                <div className="grid gap-1 text-center @md:justify-items-end">
                  <Button
                    variant="primary"
                    className="h-10 @md:h-8"
                    disabled={action.busy}
                    onClick={() =>
                      data.ready
                        ? setInviting(true)
                        : void action.run(() => openBilling("setup"))
                    }
                  >
                    {data.ready ? "Invite people" : "Set up Organization"}
                  </Button>
                  {!data.ready && (
                    <span className="text-label text-ink-soft">US$0 today</span>
                  )}
                </div>
              )}
            </div>
          )}
          {data.subscription && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4">
              <strong className="font-medium">
                {data.subscription.ends
                  ? "Organization ends"
                  : "Current period ends"}
              </strong>
              <span>
                {new Date(
                  data.subscription.periodEnd * 1000,
                ).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
              {data.subscription.status !== "active" && (
                <Tag>{data.subscription.status}</Tag>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div>
              <h3 className="font-medium">Payment method</h3>
              <p className="text-ink-soft">
                {data.ready ? "Saved in Stripe" : "None saved"}
              </p>
            </div>
            {data.portal && (
              <Button
                variant={data.ready ? "default" : "bare"}
                disabled={action.busy}
                onClick={() => void action.run(() => openBilling("portal"))}
              >
                Manage in Stripe <ArrowUpRight aria-hidden="true" />
              </Button>
            )}
          </div>
        </Card>
      )}
      {message && <p role="status">{message}</p>}
      {session && (
        <Button
          className="justify-self-start"
          disabled={!message}
          onClick={() => setRetry((v) => v + 1)}
        >
          {message ? "Retry confirmation" : "Confirming payment method…"}
        </Button>
      )}
      {inviting && (
        <Invite
          close={() => setInviting(false)}
          refresh={() => refresh((v) => v + 1)}
        />
      )}
      <Card className="px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-medium">Enterprise</h3>
            <p className="text-ink-soft">Custom annual agreement</p>
          </div>
          {!sales && (
            <Button onClick={() => setSales(true)}>Contact sales</Button>
          )}
        </div>
        {sales && (
          <div className="mt-4 grid gap-3">
            <label>
              What does your team need?
              <Textarea
                className="block w-full border p-2"
                value={need}
                maxLength={3800}
                onChange={(e) => setNeed(e.target.value)}
              />
            </label>
            <Button
              disabled={action.busy || !need.trim()}
              onClick={() =>
                void action.run(async () => {
                  await request("feedback", z.null(), "POST", {
                    message: "Enterprise inquiry: " + need,
                  });
                  setSales(false);
                  setNeed("");
                  setMessage("Enterprise inquiry received.");
                })
              }
            >
              Send inquiry
            </Button>
          </div>
        )}
      </Card>
      {action.error && <p role="alert">{action.error}</p>}
    </section>
  );
}
