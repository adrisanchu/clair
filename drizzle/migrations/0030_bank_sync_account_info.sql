ALTER TABLE "core"."bank_account_links" ADD COLUMN "product" text;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "cash_account_type" text;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "iban_last4" text;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "last_balance" numeric(15, 4);--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "last_balance_date" timestamp;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "last_sync_summary" jsonb;