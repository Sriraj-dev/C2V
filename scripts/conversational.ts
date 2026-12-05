import { parseArgs } from 'node:util';
import { getConversational, setConversational } from '../src/channels/whatsapp/conversational.js';
import { loadEnv } from '../src/config/env.js';
import { createDbHandle } from '../src/db/client.js';
import { getTenantSettings } from '../src/tenants/settings-repo.js';
import { registerTenants, tenantById } from '../src/tenants/registry.js';
import { nutrifarm } from '../src/tenants/nutrifarm/config.js';
import { printEnvBanner } from './lib/env-banner.js';

printEnvBanner();

// Usage: pnpm conversational:set <tenantId> [--show]
// Sets the number's slash commands ("/order"…) and icebreakers from the tenant copy; --show only prints what the number
// has now. Only the phone number's settings change, never the app webhook. Safe to re-run.
const { values, positionals } = parseArgs({ allowPositionals: true, options: { show: { type: 'boolean', default: false } } });
registerTenants([nutrifarm]);
const tenant = positionals[0] ? tenantById(positionals[0]) : undefined;
if (!tenant) {
  console.error('Usage: pnpm conversational:set <tenantId> [--show]');
  process.exit(1);
}
const env = loadEnv(process.env);
console.log(`Phone number: ${tenant.waPhoneNumberId}`);
if (!values.show) {
  // Backlog #41: /Subscribe mentions the vendor's current subscription discount.
  const { db, close } = createDbHandle(env.DATABASE_URL);
  const { subscriptionDiscountPercent } = await getTenantSettings(db, tenant.id);
  await close();
  await setConversational(env, tenant, fetch, subscriptionDiscountPercent);
  console.log(`Commands and icebreakers set (subscription discount ${subscriptionDiscountPercent}%).`);
}
console.log(JSON.stringify(await getConversational(env, tenant), null, 2));
