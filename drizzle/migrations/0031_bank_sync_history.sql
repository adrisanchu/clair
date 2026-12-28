CREATE TYPE "public"."bank_auth_purpose" AS ENUM('connect', 'history', 'preview_history');--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD COLUMN "history_from" timestamp;--> statement-breakpoint
ALTER TABLE "core"."bank_auth_requests" ADD COLUMN "purpose" "bank_auth_purpose" DEFAULT 'connect' NOT NULL;