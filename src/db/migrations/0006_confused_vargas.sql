DROP INDEX "payments_order_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "payments_order_uq" ON "payments" USING btree ("order_id") WHERE "payments"."order_id" is not null;