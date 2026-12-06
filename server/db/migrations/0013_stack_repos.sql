CREATE TABLE "stack_repo" (
	"id" text PRIMARY KEY NOT NULL,
	"stack_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"repo_id" text NOT NULL,
	"full_name" text NOT NULL,
	"default_branch" text NOT NULL,
	"folder" text NOT NULL,
	"pr_number" integer,
	"pr_url" text,
	"checked_at" timestamp with time zone,
	CONSTRAINT "stack_repo_stack_id_repo_id_unique" UNIQUE("stack_id","repo_id")
);
--> statement-breakpoint
CREATE TABLE "stack_repo_skill" (
	"stack_repo_id" text NOT NULL,
	"skill_id" text NOT NULL,
	"base" integer NOT NULL,
	"edited" boolean NOT NULL,
	"conflict" boolean NOT NULL,
	"pending" integer,
	CONSTRAINT "stack_repo_skill_stack_repo_id_skill_id_pk" PRIMARY KEY("stack_repo_id","skill_id")
);
--> statement-breakpoint
ALTER TABLE "stack_repo" ADD CONSTRAINT "stack_repo_stack_id_stack_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."stack"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stack_repo" ADD CONSTRAINT "stack_repo_installation_id_github_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."github_installation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stack_repo_skill" ADD CONSTRAINT "stack_repo_skill_stack_repo_id_stack_repo_id_fk" FOREIGN KEY ("stack_repo_id") REFERENCES "public"."stack_repo"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stack_repo_skill" ADD CONSTRAINT "stack_repo_skill_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;