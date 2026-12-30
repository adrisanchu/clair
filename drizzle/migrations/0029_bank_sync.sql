CREATE TYPE "public"."bank_connection_status" AS ENUM('active', 'expired', 'revoked', 'error');--> statement-breakpoint
CREATE TYPE "public"."bank_sync_environment" AS ENUM('sandbox', 'production');--> statement-breakpoint
CREATE TYPE "public"."upload_source" AS ENUM('file', 'bank_sync');--> statement-breakpoint
ALTER TYPE "public"."sync_source" ADD VALUE 'bank_sync';--> statement-breakpoint
CREATE TABLE "core"."bank_account_links" (
	"id" text PRIMARY KEY NOT NULL,
	"bank_account_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"account_uid" text NOT NULL,
	"identification_hash" text,
	"synced_through" timestamp,
	"last_synced_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bank_account_links_bank_account_id_unique" UNIQUE("bank_account_id")
);
--> statement-breakpoint
CREATE TABLE "core"."bank_auth_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"bank_account_id" text NOT NULL,
	"aspsp_name" text NOT NULL,
	"aspsp_country" text NOT NULL,
	"connection_id" text,
	"session_accounts" jsonb,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bank_auth_requests_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE "core"."bank_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"aspsp_name" text NOT NULL,
	"aspsp_country" text NOT NULL,
	"session_id" text NOT NULL,
	"status" "bank_connection_status" DEFAULT 'active' NOT NULL,
	"valid_until" timestamp,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."bank_sync_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"app_id" text NOT NULL,
	"private_key_enc" text NOT NULL,
	"environment" "bank_sync_environment" DEFAULT 'production' NOT NULL,
	"verified_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bank_sync_credentials_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "core"."csv_uploads" ADD COLUMN "source" "upload_source" DEFAULT 'file' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."transactions" ADD COLUMN "provider_ref" text;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD CONSTRAINT "bank_account_links_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "core"."bank_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."bank_account_links" ADD CONSTRAINT "bank_account_links_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "core"."bank_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."bank_auth_requests" ADD CONSTRAINT "bank_auth_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."bank_auth_requests" ADD CONSTRAINT "bank_auth_requests_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "core"."bank_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."bank_auth_requests" ADD CONSTRAINT "bank_auth_requests_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "core"."bank_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."bank_connections" ADD CONSTRAINT "bank_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "core"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_provider_ref_idx" ON "core"."transactions" USING btree ("bank_account_id","provider_ref") WHERE "core"."transactions"."provider_ref" IS NOT NULL;