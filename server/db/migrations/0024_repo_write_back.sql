ALTER TABLE "github_repo" ADD COLUMN "write_back" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "pr_number" integer;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "branch_head" text;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "dirty" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "retry_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "github_repo" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "repo_base" integer;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "repo_pending" integer;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "repo_conflict" boolean DEFAULT false NOT NULL;