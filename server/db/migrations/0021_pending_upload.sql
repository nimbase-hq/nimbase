CREATE TABLE "pending_upload" (
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"hash" text NOT NULL,
	"size" integer NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"disposable" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_upload_user_id_workspace_id_hash_pk" PRIMARY KEY("user_id","workspace_id","hash")
);
--> statement-breakpoint
CREATE INDEX "pending_upload_created_at_index" ON "pending_upload" USING btree ("created_at");
