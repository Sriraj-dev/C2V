import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConversational, setConversational } from '../../../src/channels/whatsapp/conversational.js';
import { nutrifarmCopy } from '../../../src/tenants/nutrifarm/copy.js';
import type { TenantConfig } from '../../../src/tenants/types.js';

const tenant = { id: 't', waPhoneNumberId: 'P1', waTokenEnv: 'CA_TEST_TOKEN', copy: nutrifarmCopy } as TenantConfig;
const env = { GRAPH_API_VERSION: 'v23.0' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => vi.stubEnv('CA_TEST_TOKEN', 'tok'));
afterEach(() => vi.unstubAllEnvs());

describe('conversational components', () => {
  it('posts the 4 commands and 4 icebreakers to the phone number', async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => json({ success: true }));
    await setConversational(env, tenant, f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://graph.facebook.com/v23.0/P1/conversational_automation');
    expect(init!.method).toBe('POST');
    const body = JSON.parse(init!.body as string);
    expect(body.enable_welcome_message).toBe(false);
    expect(body.commands).toEqual([
      { command_name: 'Order', command_description: 'Pick packs and get them delivered' },
      { command_name: 'Subscribe', command_description: 'Regular deliveries, never run out' },
      { command_name: 'MyOrders', command_description: 'Track your orders and subscriptions' },
      { command_name: 'Help', command_description: 'Talk to the farm' },
    ]);
    expect(body.prompts).toEqual(['Order fresh eggs', 'Start a subscription', 'Track my order', 'Talk to the farm']);
  });

  it('throws with Meta’s message on failure', async () => {
    const f = vi.fn(async () => json({ error: { message: 'bad' } }, 400));
    await expect(setConversational(env, tenant, f as unknown as typeof fetch)).rejects.toThrow('HTTP 400: bad');
  });

  it('reads the current settings', async () => {
    const f = vi.fn(async () => json({ conversational_automation: { prompts: ['x'] }, id: 'P1' }));
    expect(await getConversational(env, tenant, f as unknown as typeof fetch)).toEqual({ prompts: ['x'] });
  });
});
