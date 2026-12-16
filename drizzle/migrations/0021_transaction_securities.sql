CREATE TYPE "public"."security_event" AS ENUM('buy', 'sell', 'dividend', 'other');--> statement-breakpoint
CREATE TABLE "core"."transaction_securities" (
	"transaction_id" text PRIMARY KEY NOT NULL,
	"event_type" "security_event" NOT NULL,
	"isin" text,
	"name" text NOT NULL,
	"asset_class" text,
	"shares" numeric(20, 10),
	"price" numeric(20, 10)
);
--> statement-breakpoint
ALTER TABLE "core"."transactions" ADD COLUMN "tax" numeric(15, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."transactions" ADD COLUMN "counterparty_iban_last4" text;--> statement-breakpoint
ALTER TABLE "core"."transaction_securities" ADD CONSTRAINT "transaction_securities_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "core"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transaction_securities_isin_idx" ON "core"."transaction_securities" USING btree ("isin");