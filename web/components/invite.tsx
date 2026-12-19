import { useState } from "react";
import { openBilling } from "../lib/billing";
import { inviteResult } from "../../shared/skills";
import { request } from "../lib/api";
import { useAction } from "../lib/action";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";
import { z } from "zod";
import { Input } from "./ui/input";
import { EmailChip } from "./ui/email-chip";
export function deliveryError(unsent: string[]) {
  return (
    "Couldn't email " + unsent.join(", ") + ". Copy their link from the list."
  );
}
const address = z.email();
function valid(email: string) {
  return address.safeParse(email).success;
}
function addEmails(emails: string[], text: string) {
  const seen = new Set(emails.map((email) => email.toLowerCase()));
  const result = [...emails];
  for (const email of text.split(/[,;\s]+/).filter(Boolean)) {
    const key = email.toLowerCase();
    if (!seen.has(key)) result.push(email);
    seen.add(key);
  }
  return result;
}
export function useInviteEmails() {
  const [emails, setEmails] = useState<string[]>([]);
  const [pending, setPending] = useState("");
  const recipients = addEmails(emails, pending);
  const count = recipients.filter(valid).length;
  return {
    field: { emails, setEmails, pending, setPending },
    recipients,
    count,
    canSend: count > 0 && count === recipients.length,
  };
}
export function sendInvites(emails: string[]) {
  return request("invites", inviteResult, "POST", {
    emails: emails.filter(valid),
  });
}
export function InviteEmails({
  emails,
  setEmails,
  pending,
  setPending,
}: ReturnType<typeof useInviteEmails>["field"]) {
  const invalid = emails.filter((email) => !valid(email));
  function commit(text: string) {
    if (!text) return;
    setEmails(addEmails(emails, text));
    setPending("");
  }
  return (
    <div className="grid gap-2">
      <div className="rounded-row border-line bg-surface focus-within:border-accent focus-within:shadow-focus flex min-h-8 flex-wrap items-center gap-1.5 border px-1 py-[3px]">
        {emails.map((email) => (
          <EmailChip
            key={email}
            email={email}
            invalid={invalid.includes(email)}
            remove={() => setEmails(emails.filter((value) => value !== email))}
          />
        ))}
        <Input
          aria-label="Emails"
          placeholder={
            emails.length ? undefined : "Emails, separated by commas"
          }
          className={
            "h-6 min-w-8 flex-1 rounded-none border-0 bg-transparent focus:shadow-none " +
            (emails.length ? "px-1" : "px-2")
          }
          value={pending}
          onChange={(e) => setPending(e.target.value)}
          onBlur={() => commit(pending)}
          onPaste={(e) => {
            e.preventDefault();
            const input = e.currentTarget;
            commit(
              pending.slice(0, input.selectionStart ?? pending.length) +
                e.clipboardData.getData("text") +
                pending.slice(input.selectionEnd ?? pending.length),
            );
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (
              [",", ";", " ", "Enter"].includes(e.key) ||
              (e.key === "Tab" && pending)
            ) {
              e.preventDefault();
              commit(pending);
            } else if (e.key === "Backspace" && !pending)
              setEmails(emails.slice(0, -1));
          }}
        />
      </div>
      {invalid.length > 0 && (
        <p role="alert" className="text-label text-danger">
          {invalid.length === 1
            ? invalid[0] + " isn't an email"
            : invalid.length + " aren't emails"}
        </p>
      )}
    </div>
  );
}
export function Invite({
  close,
  refresh,
}: {
  close: () => void;
  refresh: () => void;
}) {
  const { field, recipients, count, canSend } = useInviteEmails();
  const [sent, setSent] = useState(false);
  const upgrade = useAction();
  const action = useAction();
  function send() {
    return action.run(async () => {
      const { unsent } = await sendInvites(recipients);
      refresh();
      if (unsent.length) throw new Error(deliveryError(unsent));
      setSent(true);
      setTimeout(close, 1200);
    });
  }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title="Invite people">
        <InviteEmails {...field} />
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
                  await openBilling("setup", recipients.join(", "));
                })
              }
            >
              Continue to Stripe
            </Button>
            {upgrade.error && <p role="alert">{upgrade.error}</p>}
          </div>
        )}
        <DialogFooter className="justify-end gap-2">
          <Button variant="bare" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={action.busy || sent || !canSend}
            onClick={send}
          >
            {action.busy
              ? "Sending…"
              : sent
                ? "Sent"
                : count === 1
                  ? "Send invite"
                  : count
                    ? `Send ${count} invites`
                    : "Send invites"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
