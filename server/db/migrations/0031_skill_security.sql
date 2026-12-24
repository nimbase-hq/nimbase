CREATE TABLE "security_event" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"actor" text,
	"name" text,
	"version" text,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "skill_version" ADD COLUMN "findings" jsonb;--> statement-breakpoint
ALTER TABLE "skill_version" ADD COLUMN "review" text;--> statement-breakpoint
ALTER TABLE "skill_version" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "review_skills" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "security_event" ADD CONSTRAINT "security_event_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_events" ON "security_event" USING btree ("workspace_id","created_at");--> statement-breakpoint
UPDATE skill_version v SET description = s.description FROM skill s WHERE v.skill_id = s.id AND v.number = (SELECT max(number) FROM skill_version WHERE skill_id = s.id);
