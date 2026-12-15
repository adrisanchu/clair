CREATE TYPE "public"."category_kind" AS ENUM('expense', 'income', 'investment');--> statement-breakpoint
ALTER TABLE "core"."categories" ADD COLUMN "kind" "category_kind";--> statement-breakpoint
-- Backfill (idempotent), before the constraint below. Top-level categories always carry a
-- kind; subcategories stay NULL ("same as parent"). Every top-level starts as 'expense'…
UPDATE "core"."categories" SET "kind" = 'expense' WHERE "parent_id" IS NULL AND "kind" IS NULL;--> statement-breakpoint
-- …except the canonical income category, which reports used to recognise by name.
UPDATE "core"."categories" SET "kind" = 'income' WHERE "parent_id" IS NULL AND "name" = 'Income';--> statement-breakpoint
ALTER TABLE "core"."categories" ADD CONSTRAINT "categories_top_level_kind_chk" CHECK ("core"."categories"."parent_id" IS NOT NULL OR "core"."categories"."kind" IS NOT NULL);
