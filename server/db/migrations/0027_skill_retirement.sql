ALTER TABLE "skill" ADD COLUMN "state" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "replacement_id" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "state_changed_by" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "state_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_replacement_id_skill_id_fk" FOREIGN KEY ("replacement_id") REFERENCES "public"."skill"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_state_changed_by_user_id_fk" FOREIGN KEY ("state_changed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;