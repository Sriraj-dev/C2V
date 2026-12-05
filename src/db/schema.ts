import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** `phone` (10-digit Indian mobile) is only stored for customers without a WhatsApp phone (BSUID-only). */
/** Backlog #40: `line1` = flat / house no., `apartment` = apartment + area (required on new orders; older ones have neither split). */
/** Backlog #38: a pickup point copied onto the order, so editing or deleting the point never changes past orders. */
export type PickupSnapshot = { id: string; name: string; description: string; mapsUrl: string | null; latitude: number | null; longitude: number | null };
export type Address = { name: string; line1: string; apartment?: string; landmark?: string; pincode: string; phone?: string };
/** `pincode`: the delivery pincode the pin was shared for (backlog #23); absent on pins saved before 2026-12-04. */
export type GeoLocation = { lat: number; lng: number; pincode?: string };
export type ChargeItem = {
  productId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
};

export const orderSourceEnum = pgEnum('order_source', ['one_time', 'subscription']);
export const orderStatusEnum = pgEnum('order_status', [
  'payment_pending',
  'confirmed',
  'assigned',
  'out_for_delivery',
  'delivered',
  'cancelled',
  'payment_failed',
  'expired',
]);
export const subscriptionStatusEnum = pgEnum('subscription_status', [
  'pending_authorization',
  'active',
  'cancelled',
  'authorization_failed',
]);
export const subscriptionFrequencyEnum = pgEnum('subscription_frequency', [
  'weekly',
  'biweekly',
  'monthly',
]);
export const paymentKindEnum = pgEnum('payment_kind', ['link', 'subscription_charge']);
export const paymentStatusEnum = pgEnum('payment_status', [
  'created',
  'paid',
  'failed',
  'expired',
  'refunded',
  'cancelled',
]);
export const messageDirectionEnum = pgEnum('message_direction', ['in', 'out']);

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());
const tenantId = () => text('tenant_id').notNull().references(() => tenants.id);

export const tenants = pgTable('tenants', {
  id: text('id').primaryKey(),
  supportPhone: text('support_phone'),
  welcomeImageUrl: text('welcome_image_url'),
  deliveryFeePaise: integer('delivery_fee_paise').notNull().default(0),
  minOrderPaise: integer('min_order_paise').notNull().default(0),
  /** Vendor switch (backlog #28): while true the bot takes no new orders or subscriptions and skips subscription deliveries. */
  farmClosed: boolean('farm_closed').notNull().default(false),
  /** Backlog #37: closed through this IST date (inclusive), then open again by itself. Null = until switched off. */
  farmClosedUntil: date('farm_closed_until', { mode: 'string' }),
  /** Backlog #26: customers are told "within min–max days"; deliver-by = order day + max. */
  deliveryDaysMin: smallint('delivery_days_min').notNull().default(3),
  deliveryDaysMax: smallint('delivery_days_max').notNull().default(4),
  /** Backlog #41: percent off product prices for subscriptions, 0-50 (0 = none). */
  subscriptionDiscountPercent: smallint('subscription_discount_percent').notNull().default(0),
  /** Order/Subscribe form banner (backlog #29): a small JPEG as base64, already shrunk to fit WhatsApp; null = no banner. */
  orderFormImage: text('order_form_image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}).enableRLS();

export const customers = pgTable(
  'customers',
  {
    id: id(),
    tenantId: tenantId(),
    waKey: text('wa_key').notNull(),
    waId: text('wa_id'),
    bsuid: text('bsuid'),
    profileName: text('profile_name'),
    email: text('email'),
    defaultAddress: jsonb('default_address').$type<Address>(),
    defaultLocation: jsonb('default_location').$type<GeoLocation>(),
    createdAt: createdAt(),
  },
  (t) => [unique('customers_tenant_wa_key_uq').on(t.tenantId, t.waKey)],
).enableRLS();

export const products = pgTable(
  'products',
  {
    id: id(),
    tenantId: tenantId(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    pricePaise: integer('price_paise').notNull(),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [unique('products_tenant_sku_uq').on(t.tenantId, t.sku)],
).enableRLS();

/**
 * Backlog #42: one picture per product, shown next to it in the order/subscribe forms. Kept out of `products` so
 * the many product reads never load it. A small square JPEG as base64, already shrunk to fit WhatsApp.
 */
export const productImages = pgTable('product_images', {
  productId: uuid('product_id')
    .primaryKey()
    .references(() => products.id, { onDelete: 'cascade' }),
  tenantId: tenantId(),
  imageB64: text('image_b64').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

export const pincodes = pgTable(
  'pincodes',
  {
    id: id(),
    tenantId: tenantId(),
    pincode: char('pincode', { length: 6 }).notNull(),
    /** Vendor's own planning day (0=Sun..6=Sat), optional; the bot doesn't use it (backlog #26). */
    deliveryWeekday: smallint('delivery_weekday'),
    active: boolean('active').notNull().default(true),
    note: text('note'),
    /** Area name shown with the pincode, e.g. 'Koramangala' (backlog #24). Filled from the bundled list on create; vendor-editable. */
    areaName: text('area_name'),
    createdAt: createdAt(),
  },
  (t) => [unique('pincodes_tenant_pincode_uq').on(t.tenantId, t.pincode)],
).enableRLS();

/** Backlog #38: places a customer can collect a one-time order from (e.g. an event stall). Orders keep a snapshot. */
export const pickupPoints = pgTable(
  'pickup_points',
  {
    id: id(),
    tenantId: tenantId(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    mapsUrl: text('maps_url'),
    /** From the maps link, for the WhatsApp location pin; null when the link has none (or there's no link). */
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    createdAt: createdAt(),
  },
  (t) => [index('pickup_points_tenant_idx').on(t.tenantId)],
).enableRLS();

export const deliveryPartners = pgTable('delivery_partners', {
  id: id(),
  tenantId: tenantId(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  active: boolean('active').notNull().default(true),
  accessToken: text('access_token').unique(),
  accessTokenCreatedAt: timestamp('access_token_created_at', { withTimezone: true }),
  createdAt: createdAt(),
}).enableRLS();

export const vendorUsers = pgTable(
  'vendor_users',
  {
    id: id(),
    tenantId: tenantId(),
    username: text('username').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    active: boolean('active').notNull().default(true),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('vendor_users_tenant_idx').on(t.tenantId)],
).enableRLS();

export const vendorSessions = pgTable(
  'vendor_sessions',
  {
    id: id(),
    vendorUserId: uuid('vendor_user_id')
      .notNull()
      .references(() => vendorUsers.id),
    tenantId: tenantId(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('vendor_sessions_user_idx').on(t.vendorUserId)],
).enableRLS();

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: id(),
    tenantId: tenantId(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    status: subscriptionStatusEnum('status').notNull(),
    frequency: subscriptionFrequencyEnum('frequency').notNull().default('weekly'),
    address: jsonb('address').$type<Address>().notNull(),
    location: jsonb('location').$type<GeoLocation>(),
    pincode: char('pincode', { length: 6 }).notNull(),
    perDeliveryTotalPaise: integer('per_delivery_total_paise').notNull(),
    /**
     * IST day the next cycle's order is created and charged (for the day after); null while a cycle is in progress
     * (waiting for delivery/skip/failure, spec §11), before AutoPay approval, and once cancelled.
     */
    nextOrderDate: date('next_order_date', { mode: 'string' }),
    cfSubscriptionId: text('cf_subscription_id').unique(),
    authLink: text('auth_link'),
    /** Cashfree `subscription_session_id`, used by the authorisation page. */
    cfSessionId: text('cf_session_id'),
    /** Random token in the `/subscribe/:token` authorisation page URL. */
    authToken: text('auth_token').unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('subscriptions_tenant_status_next_idx').on(t.tenantId, t.status, t.nextOrderDate),
    index('subscriptions_customer_idx').on(t.customerId),
  ],
).enableRLS();

export const subscriptionItems = pgTable(
  'subscription_items',
  {
    id: id(),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    quantity: integer('quantity').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('subscription_items_subscription_idx').on(t.subscriptionId),
    index('subscription_items_product_idx').on(t.productId),
  ],
).enableRLS();

export const orders = pgTable(
  'orders',
  {
    id: id(),
    tenantId: tenantId(),
    orderCode: text('order_code').notNull(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    source: orderSourceEnum('source').notNull(),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id),
    status: orderStatusEnum('status').notNull(),
    deliveryDate: date('delivery_date', { mode: 'string' }).notNull(),
    address: jsonb('address').$type<Address>().notNull(),
    location: jsonb('location').$type<GeoLocation>(),
    /** Null for pickup orders (backlog #38). */
    pincode: char('pincode', { length: 6 }),
    /** Backlog #38: the pickup point as it was when ordered; null for deliveries. */
    pickup: jsonb('pickup').$type<PickupSnapshot>(),
    subtotalPaise: integer('subtotal_paise').notNull(),
    deliveryFeePaise: integer('delivery_fee_paise').notNull(),
    totalPaise: integer('total_paise').notNull(),
    assignedPartnerId: uuid('assigned_partner_id').references(() => deliveryPartners.id),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** When it went out for delivery: the anchor for the next subscription cycle (spec §11). */
    outForDeliveryAt: timestamp('out_for_delivery_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('orders_tenant_order_code_uq').on(t.tenantId, t.orderCode),
    index('orders_tenant_status_delivery_idx').on(t.tenantId, t.status, t.deliveryDate),
    index('orders_subscription_idx').on(t.subscriptionId),
    index('orders_customer_idx').on(t.customerId),
    index('orders_assigned_partner_idx').on(t.assignedPartnerId),
  ],
).enableRLS();

export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    name: text('name').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(),
    position: integer('position').notNull().default(0),
    quantity: integer('quantity').notNull(),
    lineTotalPaise: integer('line_total_paise').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    index('order_items_product_idx').on(t.productId),
  ],
).enableRLS();

export const payments = pgTable(
  'payments',
  {
    id: id(),
    tenantId: tenantId(),
    orderId: uuid('order_id').references(() => orders.id),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id),
    forDeliveryDate: date('for_delivery_date', { mode: 'string' }),
    chargeItems: jsonb('charge_items').$type<ChargeItem[]>(),
    provider: text('provider').notNull().default('cashfree'),
    kind: paymentKindEnum('kind').notNull(),
    providerRef: text('provider_ref').notNull().unique(),
    amountPaise: integer('amount_paise').notNull(),
    status: paymentStatusEnum('status').notNull(),
    linkUrl: text('link_url'),
    raw: jsonb('raw'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('payments_subscription_delivery_uq').on(t.subscriptionId, t.forDeliveryDate),
    // One payment per order (backlog #13); subscription mandate rows have no order.
    uniqueIndex('payments_order_uq').on(t.orderId).where(sql`${t.orderId} is not null`),
    index('payments_tenant_idx').on(t.tenantId),
  ],
).enableRLS();

export const messages = pgTable(
  'messages',
  {
    id: id(),
    tenantId: tenantId(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    direction: messageDirectionEnum('direction').notNull(),
    waMessageId: text('wa_message_id').unique(),
    type: text('type').notNull(),
    text: text('text'),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('messages_tenant_customer_created_idx').on(t.tenantId, t.customerId, t.createdAt),
    index('messages_created_idx').on(t.createdAt),
  ],
).enableRLS();

export type TenantRow = typeof tenants.$inferSelect;
export type CustomerRow = typeof customers.$inferSelect;
export type ProductRow = typeof products.$inferSelect;
export type PickupPointRow = typeof pickupPoints.$inferSelect;
export type PincodeRow = typeof pincodes.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type DeliveryPartnerRow = typeof deliveryPartners.$inferSelect;
export type VendorUserRow = typeof vendorUsers.$inferSelect;
export type VendorSessionRow = typeof vendorSessions.$inferSelect;
