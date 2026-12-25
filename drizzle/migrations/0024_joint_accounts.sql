CREATE TABLE "core"."bank_account_members" (
	"id" text PRIMARY KEY NOT NULL,
	"bank_account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"share" numeric(5, 4),
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bank_account_members_share_chk" CHECK ("core"."bank_account_members"."share" IS NULL OR ("core"."bank_account_members"."share" >= 0 AND "core"."bank_account_members"."share" <= 1))
);
--> statement-breakpoint
CREATE TABLE "core"."transaction_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"transaction_id" text NOT NULL,
	"user_id" text NOT NULL,
	"share" numeric(5, 4) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_shares_share_chk" CHECK ("core"."transaction_shares"."share" >= 0 AND "core"."transaction_shares"."share" <= 1)
);
--> statement-breakpoint
ALTER TABLE "core"."bank_account_members" ADD CONSTRAINT "bank_account_members_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "core"."bank_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."transaction_shares" ADD CONSTRAINT "transaction_shares_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "core"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_account_members_account_user_idx" ON "core"."bank_account_members" USING btree ("bank_account_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_shares_tx_user_idx" ON "core"."transaction_shares" USING btree ("transaction_id","user_id");--> statement-breakpoint
-- Backfill: every existing account is 100% its owner's (one member, equal split = 1/1).
INSERT INTO "core"."bank_account_members" ("id", "bank_account_id", "user_id", "share")
SELECT gen_random_uuid()::text, "id", "owner_user_id", NULL FROM "core"."bank_accounts"
ON CONFLICT DO NOTHING;
