CREATE TABLE "stack_plugin_file" (
	"stack_id" text NOT NULL,
	"path" text NOT NULL,
	"blob_hash" text NOT NULL,
	CONSTRAINT "stack_plugin_file_stack_id_path_pk" PRIMARY KEY("stack_id","path")
);
--> statement-breakpoint
ALTER TABLE "stack_skill" ADD COLUMN "folder" text;--> statement-breakpoint
ALTER TABLE "stack_plugin_file" ADD CONSTRAINT "stack_plugin_file_stack_id_stack_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."stack"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stack_plugin_file" ADD CONSTRAINT "stack_plugin_file_blob_hash_blob_hash_fk" FOREIGN KEY ("blob_hash") REFERENCES "public"."blob"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stack_plugin_file_blob_hash_index" ON "stack_plugin_file" USING btree ("blob_hash");