CREATE TYPE "public"."transaction_link_type" AS ENUM('reimburses', 'refunds');--> statement-breakpoint
CREATE TABLE "core"."transaction_links" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"from_tx_id" text NOT NULL,
	"to_tx_id" text NOT NULL,
	"type" "transaction_link_type" NOT NULL,
	"amount" numeric(15, 4),
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_links_not_self_chk" CHECK ("core"."transaction_links"."from_tx_id" <> "core"."transaction_links"."to_tx_id"),
	CONSTRAINT "transaction_links_amount_chk" CHECK ("core"."transaction_links"."amount" IS NULL OR "core"."transaction_links"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "core"."transaction_links" ADD CONSTRAINT "transaction_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."transaction_links" ADD CONSTRAINT "transaction_links_from_tx_id_transactions_id_fk" FOREIGN KEY ("from_tx_id") REFERENCES "core"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."transaction_links" ADD CONSTRAINT "transaction_links_to_tx_id_transactions_id_fk" FOREIGN KEY ("to_tx_id") REFERENCES "core"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_links_pair_idx" ON "core"."transaction_links" USING btree ("from_tx_id","to_tx_id");--> statement-breakpoint
CREATE INDEX "transaction_links_to_idx" ON "core"."transaction_links" USING btree ("to_tx_id");