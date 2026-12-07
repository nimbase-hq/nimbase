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
export async function openBilling(mode: "setup" | "portal", draft?: string) {
  const result = await request(
    "billing/" + mode,
    z.object({ url: z.url(), session: z.string().nullish() }),
    "POST",
  );
  if (result.session && draft)
    sessionStorage.setItem("billing-invite-" + result.session, draft);
  window.location.assign(result.url);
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
      <Card>
        <div className="grid gap-3 p-4">
          <strong>{data?.organization ? "Organization" : "Free"}</strong>
          <p>
            {data?.organization
              ? data.members + " members · US$" + data.members * 10 + "/month"
              : (data?.members ?? 0) +
                " members · Up to 3 people free, including the owner."}
          </p>
          <p>
            Organization is US$10 per joined member per month. Agents and
            pending invitations are free.
          </p>
          {message && <p role="status">{message}</p>}
          {session && (
            <Button disabled={!message} onClick={() => setRetry((v) => v + 1)}>
              {message ? "Retry confirmation" : "Confirming payment method…"}
            </Button>
          )}
          {!session && !data?.organization && !data?.ready && (
            <Button
              disabled={action.busy}
              onClick={() => void action.run(() => openBilling("setup"))}
            >
              Set up Organization · $0 today
            </Button>
          )}
          {data?.ready && !data.organization && (
            <p>
              Payment method saved. Billing starts when your fourth member
              joins.
            </p>
          )}
          {data?.subscription && (
            <p>
              {data.subscription.ends
                ? "Organization ends "
                : "Current billing period ends "}
              {new Date(
                data.subscription.periodEnd * 1000,
              ).toLocaleDateString()}
              . Stripe status: {data.subscription.status}.
            </p>
          )}
          {data?.portal && (
            <Button
              disabled={action.busy}
              onClick={() => void action.run(() => openBilling("portal"))}
            >
              Manage billing in Stripe
            </Button>
          )}
        </div>
      </Card>
      <Card>
        <div className="grid gap-3 p-4">
          <strong>Enterprise</strong>
          <p>Custom annual agreement</p>
          {sales ? (
            <>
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
            </>
          ) : (
            <Button onClick={() => setSales(true)}>Contact sales</Button>
          )}
        </div>
      </Card>
      {action.error && <p role="alert">{action.error}</p>}
    </section>
  );
}
