import { useState } from "react";
import { openBilling } from "../lib/billing";
import { inviteResult } from "../../shared/skills";
import { request } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { Textarea } from "./ui/textarea";
export function deliveryError(unsent: string[]) {
  return (
    "Couldn't email " + unsent.join(", ") + ". Copy their link from the list."
  );
}
export function sendInvites(emails: string) {
  return request("invites", inviteResult, "POST", {
    emails: emails.split(/[,\s]+/).filter(Boolean),
  });
}
export function InviteEmails({
  emails,
  setEmails,
}: {
  emails: string;
  setEmails: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-2">
      Emails
      <Textarea
        placeholder="name@company.com, name@company.com"
        value={emails}
        onChange={(e) => setEmails(e.target.value)}
      />
    </label>
  );
}
export function Invite({
  close,
  refresh,
}: {
  close: () => void;
  refresh: () => void;
}) {
  const [emails, setEmails] = useState("");
  const [sent, setSent] = useState(false);
  const upgrade = useAction();
  const action = useAction();
  function send() {
    return action.run(async () => {
      const { unsent } = await sendInvites(emails);
      refresh();
      if (unsent.length) throw new Error(deliveryError(unsent));
      setSent(true);
      setTimeout(close, 1200);
    });
  }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title="Invite people">
        <InviteEmails emails={emails} setEmails={setEmails} />
        {action.error && (
          <p role="alert" className="text-danger">
            {action.error}
          </p>
        )}
        {action.error?.includes("Free includes 3 people") && (
          <div className="grid gap-3">
            <p>
              $0 due today. When the fourth person joins, Organization starts at
              US$40/month for four members. Each additional joined member adds
              US$10/month.
            </p>
            <Button
              disabled={upgrade.busy}
              onClick={() =>
                void upgrade.run(async () => {
                  await openBilling("setup", emails);
                })
              }
            >
              Continue to Stripe
            </Button>
            {upgrade.error && <p role="alert">{upgrade.error}</p>}
          </div>
        )}
        <DialogFooter>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={action.busy || sent || !emails.trim()}
            onClick={send}
          >
            {action.busy ? "Sending…" : sent ? "Sent" : "Send invites"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
