ALTER TABLE "orders" ADD COLUMN "out_for_delivery_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "next_order_date" date;--> statement-breakpoint
CREATE INDEX "subscriptions_tenant_status_next_idx" ON "subscriptions" USING btree ("tenant_id","status","next_order_date");