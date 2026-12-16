CREATE TABLE "pending_share" (
	"invite_id" text NOT NULL,
	"skill_id" text,
	"stack_id" text,
	"level" "grant_level" NOT NULL,
	"shared_by" text,
	CONSTRAINT "pending_share_invite_id_skill_id_unique" UNIQUE("invite_id","skill_id"),
	CONSTRAINT "pending_share_invite_id_stack_id_unique" UNIQUE("invite_id","stack_id"),
	CONSTRAINT "one_resource" CHECK (num_nonnulls("pending_share"."skill_id", "pending_share"."stack_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "pending_share" ADD CONSTRAINT "pending_share_invite_id_invite_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."invite"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_share" ADD CONSTRAINT "pending_share_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_share" ADD CONSTRAINT "pending_share_stack_id_stack_id_fk" FOREIGN KEY ("stack_id") REFERENCES "public"."stack"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_share" ADD CONSTRAINT "pending_share_shared_by_user_id_fk" FOREIGN KEY ("shared_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;