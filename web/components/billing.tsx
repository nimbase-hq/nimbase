import { ArrowUpRight, Minus, Plus } from "lucide-react";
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
function TeamEstimate() {
  const [people, setPeople] = useState(4);
  return (
    <div className="bg-sub rounded-control mt-3 p-3">
      <div className="flex flex-wrap items-end justify-between gap-3 @md:items-center">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-ink-soft w-full @md:w-auto">Estimate for</span>
          <div
            role="group"
            aria-label="Estimated team size"
            className="bg-surface rounded-control shadow-ring flex items-center"
          >
            <Button
              variant="bare"
              className="size-10 @md:size-8"
              aria-label="Fewer people"
              disabled={people === 1}
              onClick={() => setPeople((n) => Math.max(1, n - 1))}
            >
              <Minus />
            </Button>
            <span className="min-w-8 text-center font-semibold tabular-nums">
              {people}
            </span>
            <Button
              variant="bare"
              className="size-10 @md:size-8"
              aria-label="More people"
              onClick={() => setPeople((n) => n + 1)}
            >
              <Plus />
            </Button>
          </div>
          <span className="text-ink-soft">people</span>
        </div>
        <output
          aria-label="Estimated monthly cost"
          className="whitespace-nowrap tabular-nums"
        >
          <strong className="text-lead">
            US${people > 3 ? people * 10 : 0}
          </strong>{" "}
          / month
        </output>
      </div>
      <p className="text-ink-soft mt-2">
        {people > 3
          ? "Organization · US$10 per person once a fourth joins"
          : "Free covers up to 3 people"}{" "}
        · agents and pending invites are free
      </p>
    </div>
  );
}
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
          <div className="p-4 @md:p-5">
            <p>
              <strong className="font-semibold">
                {data.organization ? "Organization" : "Free"}
              </strong>
              <span className="text-ink-soft">
                {" "}
                · {data.members}
                {data.organization ? " people" : " of 3 people"}
              </span>
            </p>
            {data.subscription && (
              <p className="mt-2">
                US${data.members * 10} / month · US$10 per person
              </p>
            )}
            {!data.organization && (
              <>
                <TeamEstimate />
                {!session && (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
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
                    <span className="text-ink-soft">
                      {data.ready
                        ? "Billing starts when the fourth person joins."
                        : "US$0 today"}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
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
          <div className="flex flex-col gap-1 px-4 py-2 @md:flex-row @md:flex-wrap @md:items-center @md:justify-between">
            <div className="flex flex-wrap items-center justify-between gap-x-2 @md:justify-start">
              <span className="text-ink-soft">
                {data.ready
                  ? "Payment method saved"
                  : "No payment method saved"}
              </span>
              {data.portal && (
                <Button
                  variant="bare"
                  disabled={action.busy}
                  onClick={() => void action.run(() => openBilling("portal"))}
                >
                  Manage in Stripe <ArrowUpRight aria-hidden="true" />
                </Button>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-soft">Enterprise</span>
              <Button
                variant="bare"
                onClick={() => setSales(!sales)}
                aria-expanded={sales}
              >
                Contact sales
              </Button>
            </div>
          </div>
          {sales && (
            <div className="grid gap-3 p-4">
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
      {action.error && <p role="alert">{action.error}</p>}
    </section>
  );
}
