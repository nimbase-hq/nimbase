CREATE TABLE "marketplace" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"repo_id" text NOT NULL,
	"full_name" text NOT NULL,
	"pr_number" integer,
	"pr_url" text,
	"owned" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dirty" boolean DEFAULT true NOT NULL,
	CONSTRAINT "marketplace_repo_id_unique" UNIQUE("repo_id")
);
--> statement-breakpoint
ALTER TABLE "stack_repo" DROP CONSTRAINT "stack_repo_stack_id_repo_id_unique";--> statement-breakpoint
ALTER TABLE "stack_repo" ADD COLUMN "marketplace_id" text;--> statement-breakpoint
ALTER TABLE "marketplace" ADD CONSTRAINT "marketplace_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketplace" ADD CONSTRAINT "marketplace_installation_id_github_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."github_installation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stack_repo" ADD CONSTRAINT "stack_repo_marketplace_id_marketplace_workspace_id_fk" FOREIGN KEY ("marketplace_id") REFERENCES "public"."marketplace"("workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stack_repo_delivery_unique" ON "stack_repo" USING btree ("stack_id","repo_id") WHERE "stack_repo"."marketplace_id" is null;--> statement-breakpoint
ALTER TABLE "stack_repo" ADD CONSTRAINT "stack_repo_stack_id_marketplace_id_unique" UNIQUE("stack_id","marketplace_id");
--> statement-breakpoint
CREATE FUNCTION mark_marketplace_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws text;
BEGIN
 IF TG_TABLE_NAME = 'workspace' THEN ws := NEW.id;
 ELSIF TG_TABLE_NAME = 'stack' THEN
 SELECT subject_id INTO ws FROM stack_grant WHERE stack_id=COALESCE(NEW.id, OLD.id) AND kind='workspace';
 ELSIF TG_TABLE_NAME = 'skill_version' THEN
 SELECT s.workspace_id INTO ws FROM stack_skill m JOIN stack s ON s.id=m.stack_id JOIN stack_grant g ON g.stack_id=s.id AND g.kind='workspace' WHERE m.skill_id=NEW.skill_id LIMIT 1;
 ELSIF TG_TABLE_NAME = 'stack_grant' THEN
 IF COALESCE(NEW.kind,OLD.kind)='workspace' THEN ws := COALESCE(NEW.subject_id,OLD.subject_id); END IF;
 ELSE
 SELECT subject_id INTO ws FROM stack_grant WHERE stack_id=COALESCE(NEW.stack_id,OLD.stack_id) AND kind='workspace';
 END IF;
 UPDATE marketplace SET dirty=true WHERE workspace_id=ws;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER UPDATE OF description,name OR DELETE ON stack FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER INSERT OR DELETE ON stack_grant FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER INSERT OR UPDATE OR DELETE ON stack_plugin_file FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER INSERT OR UPDATE OR DELETE ON stack_skill FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER INSERT ON skill_version FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_dirty AFTER UPDATE OF name ON workspace FOR EACH ROW EXECUTE FUNCTION mark_marketplace_dirty();