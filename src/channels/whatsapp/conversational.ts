import type { Env } from '../../config/env.js';
import type { TenantConfig } from '../../tenants/types.js';
import { FlowPublishError, graph, tokenFor } from './flows.js';

function fail(what: string, res: { status: number; json: Record<string, unknown> }): never {
  const err = res.json.error as { message?: string; error_user_msg?: string } | undefined;
  throw new FlowPublishError(`${what}: HTTP ${res.status}: ${err?.error_user_msg ?? err?.message ?? 'unknown error'}`);
}

/**
 * Sets the number's slash commands and icebreakers from the tenant copy (`POST /{phone-number-id}/conversational_automation`).
 * Touches only this phone number's settings, never the app webhook. Tapping one sends its text; the router maps it.
 */
export async function setConversational(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  fetchImpl: typeof fetch = fetch,
  subscribeDiscount = 0,
): Promise<void> {
  const { commands, iceBreakers } = tenant.copy.conversational(subscribeDiscount);
  const body = {
    enable_welcome_message: false,
    commands: commands.map((c) => ({ command_name: c.command, command_description: c.description })),
    prompts: iceBreakers.map((i) => i.text),
  };
  const res = await graph(
    `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${tenant.waPhoneNumberId}/conversational_automation`,
    { method: 'POST', headers: { Authorization: `Bearer ${tokenFor(tenant)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    fetchImpl,
  );
  if (!res.ok) fail('Setting commands and icebreakers failed', res);
}

/** What the number currently has, as Meta reports it. */
export async function getConversational(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const res = await graph(
    `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${tenant.waPhoneNumberId}?fields=conversational_automation`,
    { headers: { Authorization: `Bearer ${tokenFor(tenant)}` } },
    fetchImpl,
  );
  if (!res.ok) fail('Reading commands and icebreakers failed', res);
  return res.json.conversational_automation ?? null;
}
