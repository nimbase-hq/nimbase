ALTER TABLE "skill_version" ADD COLUMN "version" text;--> statement-breakpoint
UPDATE "skill_version" SET "version" = '0.' || "number" || '.0';--> statement-breakpoint
ALTER TABLE "skill_version" ALTER COLUMN "version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_id_version_unique" UNIQUE("skill_id","version");--> statement-breakpoint
CREATE FUNCTION set_legacy_skill_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := '0.' || NEW.number || '.0';
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER set_legacy_skill_version BEFORE INSERT ON "skill_version"
FOR EACH ROW WHEN (NEW.version IS NULL) EXECUTE FUNCTION set_legacy_skill_version();
