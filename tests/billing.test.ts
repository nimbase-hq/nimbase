import Stripe from "stripe";
import { expect, test, vi } from "vitest";
import { app, db, person } from "./app.js";
import { membership, workspaceBilling } from "../server/db/schema.js";
import { billingRecord } from "../server/billing.js";

test("only admins manage billing and cancellation requires a signed matching event", async () => {
  const owner = await person("Rin", "billing-owner@example.test");
  const member = await person("Ash", "billing-member@example.test");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Willow" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
  await db.client.insert(workspaceBilling).values({
    workspaceId: ws.id,
    customer: "cus_fixture",
    subscription: "sub_current",
    method: "pm_fixture",
  });
  expect((await member.request("billing/portal", "POST")).status).toBe(403);
  expect((await member.request("billing/setup", "POST")).status).toBe(403);
  const secret = crypto.randomUUID();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  try {
    const event = (id: string) =>
      JSON.stringify({
        object: "event",
        type: "customer.subscription.deleted",
        data: { object: { id, object: "subscription" } },
      });
    const deliver = (payload: string, signature: string) =>
      app.request("/api/stripe/webhook", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": signature },
      });
    const signed = (payload: string) =>
      deliver(
        payload,
        Stripe.webhooks.generateTestHeaderString({ payload, secret }),
      );
    expect((await deliver(event("sub_current"), "invalid")).status).toBe(400);
    expect((await signed(event("sub_old"))).status).toBe(204);
    expect((await billingRecord(db.client, ws.id)).subscription).toBe(
      "sub_current",
    );
    expect((await signed(event("sub_current"))).status).toBe(204);
    expect((await signed(event("sub_current"))).status).toBe(204);
    expect((await billingRecord(db.client, ws.id)).method).toBe(null);
  } finally {
    vi.unstubAllEnvs();
  }
});
