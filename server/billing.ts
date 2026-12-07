import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { membership, workspaceBilling } from "./db/schema.js";
import { lockWorkspace, SkillError, type Db } from "./skills.js";
import { env } from "./env.js";

export const billingEnabled = () => process.env.NIMBASE_HOSTED_PLANS === "1";
export const manualOrganization = (id: string) =>
  (process.env.NIMBASE_ORGANIZATION_WORKSPACES ?? "")
    .split(",")
    .some((value) => value.trim() === id);
function stripe() {
  if (!process.env.STRIPE_SECRET_KEY)
    throw new SkillError(409, "Stripe billing is not configured yet.");
  return new Stripe(process.env.STRIPE_SECRET_KEY, {
    timeout: 10000,
    maxNetworkRetries: 1,
  });
}
function priceId() {
  const price = process.env.STRIPE_ORGANIZATION_PRICE_ID;
  if (!price)
    throw new SkillError(
      409,
      "The Organization price has not been configured.",
    );
  return price;
}
export const memberCount = (tx: Db, id: string) =>
  tx.$count(membership, eq(membership.workspaceId, id));
export async function billingRecord(tx: Db, id: string) {
  const [row] = await tx
    .select()
    .from(workspaceBilling)
    .where(eq(workspaceBilling.workspaceId, id));
  return row;
}
export async function subscriptionDetails(tx: Db, id: string) {
  const row = await billingRecord(tx, id);
  if (!row?.subscription) return null;
  const sub = await stripe().subscriptions.retrieve(row.subscription);
  if (sub.status === "canceled") {
    await clearSubscription(tx, sub.id);
    return null;
  }
  return {
    status: sub.status,
    ends: sub.cancel_at_period_end || !!sub.cancel_at,
    periodEnd: sub.cancel_at ?? sub.items.data[0].current_period_end,
  };
}
async function clearSubscription(tx: Db, subscription: string) {
  await tx
    .update(workspaceBilling)
    .set({ subscription: null, method: null, setupSession: null })
    .where(eq(workspaceBilling.subscription, subscription));
}
export async function startBilling(tx: Db, id: string, portal: boolean) {
  if (!billingEnabled())
    throw new SkillError(404, "Hosted billing is disabled.");
  const client = stripe();
  let row = await billingRecord(tx, id);
  const home = new URL("/settings", env.APP_URL).href;
  if (portal) {
    if (!row) throw new SkillError(409, "Set up billing first.");
    return (
      await client.billingPortal.sessions.create({
        customer: row.customer,
        return_url: home,
      })
    ).url;
  }
  if (manualOrganization(id) || row?.subscription)
    throw new SkillError(409, "This workspace already has Organization.");
  const price = await client.prices.retrieve(priceId());
  if (
    !price.active ||
    price.currency !== "usd" ||
    price.unit_amount !== 1000 ||
    price.recurring?.interval !== "month" ||
    price.recurring.interval_count !== 1 ||
    price.recurring.usage_type !== "licensed" ||
    price.transform_quantity
  )
    throw new SkillError(
      409,
      "The configured price does not match Organization.",
    );
  if (!row) {
    const customer = await client.customers.create(
      { metadata: { workspace: id } },
      { idempotencyKey: "workspace-customer-" + id },
    );
    [row] = await tx
      .insert(workspaceBilling)
      .values({ workspaceId: id, customer: customer.id })
      .returning();
  }
  const session = await client.checkout.sessions.create({
    mode: "setup",
    customer: row.customer,
    currency: "usd",
    client_reference_id: id,
    success_url: home + "?billing_session={CHECKOUT_SESSION_ID}",
    cancel_url: home,
    custom_text: {
      submit: {
        message:
          "US$0 due at setup. Organization starts at US$10 per joined member per month when your fourth member joins. Agents and pending invites are free.",
      },
    },
  });
  await tx
    .update(workspaceBilling)
    .set({ setupSession: session.id })
    .where(eq(workspaceBilling.workspaceId, id));
  return session.url!;
}
export async function confirmSetup(tx: Db, id: string, sessionId: string) {
  const row = await billingRecord(tx, id);
  if (!row || row.setupSession !== sessionId)
    throw new SkillError(409, "This setup link is no longer current.");
  const session = await stripe().checkout.sessions.retrieve(sessionId, {
    expand: ["setup_intent"],
  });
  const intent = session.setup_intent;
  if (
    session.mode !== "setup" ||
    session.status !== "complete" ||
    session.customer !== row.customer ||
    session.client_reference_id !== id ||
    !intent ||
    typeof intent === "string" ||
    intent.status !== "succeeded" ||
    typeof intent.payment_method !== "string"
  )
    throw new SkillError(
      409,
      "Stripe is still confirming your payment method.",
    );
  await tx
    .update(workspaceBilling)
    .set({ method: intent.payment_method })
    .where(eq(workspaceBilling.workspaceId, id));
}
export async function syncSeats(tx: Db, id: string) {
  if (!billingEnabled() || manualOrganization(id)) return;
  const row = await billingRecord(tx, id);
  if (!row?.method) return;
  const quantity = await memberCount(tx, id);
  if (!row.subscription && quantity <= 3) return;
  const client = stripe();
  if (!row.subscription) {
    const sub = await client.subscriptions.create(
      {
        customer: row.customer,
        default_payment_method: row.method,
        items: [{ price: priceId(), quantity }],
        metadata: { workspace: id },
        payment_behavior: "error_if_incomplete",
        off_session: true,
      },
      {
        idempotencyKey: "workspace-start-" + row.setupSession + "-" + quantity,
      },
    );
    await tx
      .update(workspaceBilling)
      .set({ subscription: sub.id })
      .where(eq(workspaceBilling.workspaceId, id));
  } else {
    const sub = await client.subscriptions.retrieve(row.subscription);
    if (
      quantity > sub.items.data[0].quantity! &&
      !["active", "trialing"].includes(sub.status)
    )
      throw new SkillError(
        409,
        "Update billing in Stripe before changing seats.",
      );
    const item = sub.items.data[0];
    if (item.quantity !== quantity)
      await client.subscriptionItems.update(item.id, {
        quantity,
        proration_behavior: "create_prorations",
      });
  }
}
export async function cancelWorkspaceBilling(tx: Db, id: string) {
  const row = await billingRecord(tx, id);
  if (row?.subscription) {
    const client = stripe();
    if (
      (await client.subscriptions.retrieve(row.subscription)).status !==
      "canceled"
    )
      await client.subscriptions.cancel(row.subscription);
  }
}
export async function billingWebhook(
  db: Db,
  payload: string,
  signature: string,
) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new SkillError(404, "Stripe webhook is disabled.");
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, secret);
  } catch {
    throw new SkillError(400, "Invalid Stripe signature.");
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.mode === "setup" && session.client_reference_id) {
      const id = session.client_reference_id;
      await db.transaction(async (tx) => {
        await lockWorkspace(tx, id);
        const row = await billingRecord(tx, id);
        if (row?.setupSession === session.id)
          await confirmSetup(tx, id, session.id);
      });
    }
  }
  if (event.type === "customer.subscription.deleted") {
    const sub = event.data.object;
    await clearSubscription(db, sub.id);
  }
}
