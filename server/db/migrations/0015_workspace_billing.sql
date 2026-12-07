CREATE TABLE "workspace_billing" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"customer" text NOT NULL,
	"method" text,
	"subscription" text,
	"setup_session" text,
	CONSTRAINT "workspace_billing_customer_unique" UNIQUE("customer"),
	CONSTRAINT "workspace_billing_subscription_unique" UNIQUE("subscription")
);
--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;