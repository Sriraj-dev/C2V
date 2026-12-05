import { parseArgs } from 'node:util';
import { and, asc, desc, eq } from 'drizzle-orm';
import { pino } from 'pino';
import { startPayment } from '../src/orders/checkout.js';
import { listActiveProducts } from '../src/catalog/catalog-repo.js';
import { loadEnv } from '../src/config/env.js';
import { upsertCustomer, type Customer } from '../src/customers/customer-repo.js';
import { createDb, type Db } from '../src/db/client.js';
import { customers, pincodes } from '../src/db/schema.js';
import type { AppDeps } from '../src/deps.js';
import { istToday } from '../src/domain/delivery-date.js';
import { deliverBy } from '../src/domain/delivery-window.js';
import { GraphWhatsAppSender } from '../src/channels/whatsapp/sender.js';
import { createOrder } from '../src/orders/order-service.js';
import { CashfreeProvider } from '../src/payments/cashfree/client.js';
import { nutrifarm } from '../src/tenants/nutrifarm/config.js';
import type { TenantConfig } from '../src/tenants/types.js';
import { viaTestNumber } from './lib/meta-test-number.js';
import { printEnvBanner } from './lib/env-banner.js';

printEnvBanner();

/**
 * Dev/demo tool: creates a payment_pending order for one phone and sends the real Pay button (real Cashfree link,
 * real WhatsApp send). Pay the link, and the running server's webhook confirms the order.
 *
 *   pnpm checkout:test --to 91XXXXXXXXXX [--via bot|test] [--expiry-minutes N]
 *
 * The order uses the customer's saved name and address (a test address if none) and is delivered on that
 * pincode's next delivery day. With duplicate customer rows for one phone, the newest (the one the bot uses) wins.
 * --via bot (default) sends from the bot's number (.env); the phone must have messaged it in the last 24h.
 * --via test sends from Meta's test number; the server must then run with that number too so the confirmation matches.
 * --expiry-minutes overrides the tenant's link expiry (e.g. 3 to watch the EXPIRED webhook arrive).
 */
const { values } = parseArgs({
  options: {
    to: { type: 'string' },
    via: { type: 'string', default: 'bot' },
    'expiry-minutes': { type: 'string' },
  },
});
const to = values.to?.replace(/\D/g, '');
const expiryMinutes = values['expiry-minutes'] === undefined ? undefined : Number(values['expiry-minutes']);
if (
  !to ||
  to.length < 10 ||
  !['test', 'bot'].includes(values.via!) ||
  (expiryMinutes !== undefined && (!Number.isInteger(expiryMinutes) || expiryMinutes < 1 || expiryMinutes > 1440))
) {
  console.error('Usage: pnpm checkout:test --to 91XXXXXXXXXX [--via bot|test] [--expiry-minutes 1-1440]');
  process.exit(1);
}

const env = loadEnv(process.env);
const base: TenantConfig = values.via === 'test' ? viaTestNumber(nutrifarm, '') : nutrifarm;
const tenant: TenantConfig = expiryMinutes ? { ...base, paymentLinkExpiryMinutes: expiryMinutes } : base;

async function customerFor(db: Db, phone: string): Promise<Customer> {
  const [existing] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.tenantId, nutrifarm.id), eq(customers.waId, phone)))
    .orderBy(desc(customers.createdAt))
    .limit(1);
  return existing ?? upsertCustomer(db, nutrifarm.id, { waId: phone, bsuid: null, profileName: null });
}

const deps: AppDeps = {
  env,
  now: () => new Date(),
  log: pino({ level: 'warn' }),
  db: createDb(env.DATABASE_URL),
  whatsapp: new GraphWhatsAppSender(env),
  payments: new CashfreeProvider(env),
  fetch,
};

const products = await listActiveProducts(deps.db, tenant.id);
if (products.length === 0) throw new Error('no active products; run db:seed first');
const customer = await customerFor(deps.db, to);
const saved = customer.defaultAddress;
const activePins = await deps.db
  .select()
  .from(pincodes)
  .where(and(eq(pincodes.tenantId, tenant.id), eq(pincodes.active, true)))
  .orderBy(asc(pincodes.pincode));
const pin = activePins.find((p) => p.pincode === saved?.pincode) ?? activePins[0];
if (!pin) throw new Error('no active pincode; run db:seed first');
const address =
  saved && saved.pincode === pin.pincode
    ? { ...saved }
    : { name: saved?.name ?? 'Test Customer', line1: 'Test address', pincode: pin.pincode };

const first = products[0]!;
const last = products[products.length - 1]!;
const lines = [{ product: first, quantity: 2 }, ...(last.id !== first.id ? [{ product: last, quantity: 1 }] : [])];

const order = await createOrder(deps, tenant, customer, {
  lines,
  address,
  location: customer.defaultLocation ?? null,
  status: 'payment_pending',
  source: 'one_time',
  deliveryDate: deliverBy(istToday(deps.now()), 4),
});
await startPayment(deps, tenant, customer, order, products);

console.log(`Order ${order.orderCode} created; Pay button sent to ${to} via ${values.via} number (${tenant.waPhoneNumberId}).`);
console.log(`Link id: ${order.id}`);
console.log(`Notify URL: ${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/webhooks/cashfree`);
console.log(`Deliver to: ${address.name}, ${address.line1}, ${address.pincode} on ${order.deliveryDate}`);
process.exit(0);
