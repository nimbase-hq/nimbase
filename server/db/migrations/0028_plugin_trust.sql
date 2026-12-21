ALTER TABLE "stack" ADD COLUMN "accepted_source" jsonb;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "allowed_by" text;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "allowed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "held_folders" text[];--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "held_sha" text;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "held_fingerprint" text;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "held_changes" text;--> statement-breakpoint
ALTER TABLE "stack" ADD COLUMN "declined_fingerprint" text;--> statement-breakpoint
ALTER TABLE "stack" ADD CONSTRAINT "stack_allowed_by_user_id_fk" FOREIGN KEY ("allowed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;