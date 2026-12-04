import { parseArgs } from 'node:util';
import { allTemplates, ensureTemplate } from '../src/channels/whatsapp/templates.js';
import { loadEnv } from '../src/config/env.js';
import { registerTenants, tenantById } from '../src/tenants/registry.js';
import { nutrifarm } from '../src/tenants/nutrifarm/config.js';
import { viaTestNumber } from './lib/meta-test-number.js';
import { printEnvBanner } from './lib/env-banner.js';

printEnvBanner();

// Usage: pnpm templates:create <tenantId> [--test-number] [--update]
// Creates the message templates if absent and prints each one's status. With --update, edits existing ones whose
// wording differs from the code (Meta re-reviews them). Safe to re-run.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'test-number': { type: 'boolean', default: false }, update: { type: 'boolean', default: false } },
});
const tenantId = positionals[0];
if (!tenantId) {
  console.error('Usage: pnpm templates:create <tenantId> [--test-number] [--update]');
  process.exit(1);
}
registerTenants([nutrifarm]);
const found = tenantById(tenantId);
if (!found) {
  console.error(`Unknown tenant: ${tenantId}`);
  process.exit(1);
}
const tenant = values['test-number'] ? viaTestNumber(found) : found;
console.log(`Target WABA: ${tenant.wabaId}${values['test-number'] ? ' (Meta test number account)' : ''}`);
const env = loadEnv(process.env);
for (const def of allTemplates()) {
  const r = await ensureTemplate(env, tenant, def, fetch, { update: values.update });
  console.log(`${def.name} (${def.language}): ${r.created ? 'created, ' : r.updated ? 'edited, ' : 'exists, '}${r.status}`);
}
