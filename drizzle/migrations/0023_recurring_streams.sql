CREATE TYPE "public"."stream_kind" AS ENUM('income', 'transfer');--> statement-breakpoint
CREATE TYPE "public"."stream_status" AS ENUM('suggested', 'confirmed', 'rejected');--> statement-breakpoint
CREATE TABLE "core"."recurring_streams" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"bank_account_id" text NOT NULL,
	"match_key" text NOT NULL,
	"label" text NOT NULL,
	"kind" "stream_kind",
	"status" "stream_status" DEFAULT 'suggested' NOT NULL,
	"category_label" text,
	"cadence" text NOT NULL,
	"occurrences" integer NOT NULL,
	"median_amount" numeric(15, 4) NOT NULL,
	"currency" text NOT NULL,
	"day_of_month" integer,
	"first_seen" timestamp NOT NULL,
	"last_seen" timestamp NOT NULL,
	"decided_by_id" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."recurring_streams" ADD CONSTRAINT "recurring_streams_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."recurring_streams" ADD CONSTRAINT "recurring_streams_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "core"."bank_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_streams_account_key_idx" ON "core"."recurring_streams" USING btree ("bank_account_id","match_key");