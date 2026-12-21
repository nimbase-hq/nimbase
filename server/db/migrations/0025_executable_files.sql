ALTER TABLE "marketplace" ADD COLUMN "plugin_modes" jsonb DEFAULT '{"base":{},"pending":{}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_version_file" ADD COLUMN "executable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_version_file" ADD COLUMN "mode_known" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stack_plugin_file" ADD COLUMN "executable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stack_plugin_file" ADD COLUMN "mode_known" boolean DEFAULT false NOT NULL;
