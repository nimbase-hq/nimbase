ALTER TABLE "marketplace" ADD COLUMN "branch_head" text;--> statement-breakpoint
ALTER TABLE "marketplace" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "marketplace" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketplace" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "marketplace" ADD COLUMN "retry_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketplace" ADD COLUMN "failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "stack_skill_skill_id_index" ON "stack_skill" USING btree ("skill_id");
--> statement-breakpoint
CREATE FUNCTION mark_marketplace_permissions_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME = 'membership' THEN
 UPDATE marketplace SET dirty=true WHERE workspace_id=COALESCE(NEW.workspace_id,OLD.workspace_id);
 ELSIF TG_TABLE_NAME = 'team_member' THEN
 UPDATE marketplace SET dirty=true WHERE workspace_id IN (SELECT workspace_id FROM team WHERE id=COALESCE(NEW.team_id,OLD.team_id));
 ELSE
 UPDATE marketplace SET dirty=true WHERE workspace_id IN (SELECT s.workspace_id FROM stack_skill m JOIN stack s ON s.id=m.stack_id WHERE m.skill_id=COALESCE(NEW.skill_id,OLD.skill_id));
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER marketplace_permissions AFTER INSERT OR UPDATE OR DELETE ON skill_grant FOR EACH ROW EXECUTE FUNCTION mark_marketplace_permissions_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_permissions AFTER INSERT OR UPDATE OF role OR DELETE ON membership FOR EACH ROW EXECUTE FUNCTION mark_marketplace_permissions_dirty();
--> statement-breakpoint
CREATE TRIGGER marketplace_permissions AFTER INSERT OR DELETE ON team_member FOR EACH ROW EXECUTE FUNCTION mark_marketplace_permissions_dirty();
