CREATE TYPE "public"."workspace_role" AS ENUM('owner', 'member');--> statement-breakpoint
CREATE TABLE "core"."workspace_members" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" "workspace_role" DEFAULT 'member' NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_members_workspace_user_idx" ON "core"."workspace_members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "core"."workspace_members" USING btree ("user_id");--> statement-breakpoint
-- Backfill: every user who has a workspace becomes a member of it. The workspace's creator, or a
-- user the old global role marked as owner, keeps owning it.
INSERT INTO "core"."workspace_members" ("id", "workspace_id", "user_id", "role", "joined_at")
SELECT gen_random_uuid()::text, u."workspace_id", u."id",
	(CASE WHEN w."owner_id" = u."id" OR u."role" = 'owner' THEN 'owner' ELSE 'member' END)::"workspace_role",
	u."created_at"
FROM "auth"."user" u
JOIN "core"."workspaces" w ON w."id" = u."workspace_id"
ON CONFLICT DO NOTHING;
