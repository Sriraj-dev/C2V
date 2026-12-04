ALTER TABLE "tenants" ADD COLUMN "delivery_days_min" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "delivery_days_max" smallint DEFAULT 4 NOT NULL;