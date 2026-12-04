DROP INDEX "subscriptions_tenant_status_next_idx";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "delivery_weekday";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "next_delivery_date";