import { errInfo } from './log.js';
import { textMsg } from '../channels/whatsapp/builders.js';
import type { InboundMessage } from '../channels/whatsapp/parse.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import { upsertCustomer, type Customer } from '../customers/customer-repo.js';
import type { AppDeps } from '../deps.js';
import { recordInbound } from '../messages/message-store.js';
import { skipCharge } from '../subscriptions/charge-results.js';
import type { MenuAction, TenantConfig } from '../tenants/types.js';
import {
  onLocationShared,
  onOrderFlowSubmit,
  onSubscribeFlowSubmit,
  sendOrderFlow,
  sendSubscribeFlow,
} from './handlers.js';
import { getTenantSettings } from '../tenants/settings-repo.js';
import { addDays, formatDeliveryDate, istToday } from '../domain/delivery-date.js';
import { sendMyOrders } from './my-orders.js';
import { BTN_HELP, BTN_MY_ORDERS, BTN_ORDER, BTN_SUBSCRIBE, sendHelp, sendMenu } from './menu.js';

export { BTN_HELP, BTN_MY_ORDERS, BTN_ORDER, BTN_SUBSCRIBE };

const SKIP_PREFIX = 'skip:';

/**
 * Backlog #28: while the farm is closed, Order/Subscribe and submitted Flows get the closed message instead.
 * Backlog #37: with a "closed until" date it says when it reopens, and after that date the farm is open again.
 */
async function farmClosedReply(deps: AppDeps, tenant: TenantConfig, customer: Customer): Promise<boolean> {
  const s = await getTenantSettings(deps.db, tenant.id, istToday(deps.now()));
  if (!s.farmClosed) return false;
  const text = tenant.copy.farmClosed(s.farmClosedUntil ? formatDeliveryDate(addDays(s.farmClosedUntil, 1)) : null);
  await sendAndLog(deps, tenant, customer, textMsg(text), text);
  return true;
}

/** Letters, digits and spaces only, lower case: so emoji or spacing differences don't stop a match. */
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}/ ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** A slash command ("/order") or an icebreaker text, mapped to its menu action; null for any other text. */
export function textAction(tenant: TenantConfig, text: string): MenuAction | null {
  const t = plain(text);
  const { commands, iceBreakers } = tenant.copy.conversational();
  if (t.startsWith('/')) return commands.find((c) => `/${c.command.toLowerCase()}` === t.split(' ')[0])?.action ?? null;
  return iceBreakers.find((i) => plain(i.text) === t)?.action ?? null;
}

async function runAction(deps: AppDeps, tenant: TenantConfig, customer: Customer, action: MenuAction): Promise<void> {
  switch (action) {
    case 'order':
      if (await farmClosedReply(deps, tenant, customer)) return;
      return sendOrderFlow(deps, tenant, customer);
    case 'subscribe':
      if (await farmClosedReply(deps, tenant, customer)) return;
      return sendSubscribeFlow(deps, tenant, customer);
    case 'my_orders':
      return sendMyOrders(deps, tenant, customer);
    case 'help':
      return sendHelp(deps, tenant, customer);
  }
}

const BUTTON_ACTIONS: Record<string, MenuAction> = {
  [BTN_ORDER]: 'order',
  [BTN_SUBSCRIBE]: 'subscribe',
  [BTN_MY_ORDERS]: 'my_orders',
  [BTN_HELP]: 'help',
};

async function dispatch(
  deps: AppDeps,
  tenant: TenantConfig,
  customer: Customer,
  msg: InboundMessage,
): Promise<void> {
  if (msg.kind === 'button') {
    // Quick reply on the upcoming-charge template.
    if (msg.replyId.startsWith(SKIP_PREFIX)) return skipCharge(deps, tenant, customer, msg.replyId.slice(SKIP_PREFIX.length));
    const action = BUTTON_ACTIONS[msg.replyId];
    if (action) return runAction(deps, tenant, customer, action);
  } else if (msg.kind === 'text') {
    const action = textAction(tenant, msg.text);
    if (action) return runAction(deps, tenant, customer, action);
  } else if (msg.kind === 'flow_submit') {
    // A Flow opened before the farm closed and submitted after: refuse it too.
    if ((msg.flowToken.startsWith('order:') || msg.flowToken.startsWith('subscribe:')) && (await farmClosedReply(deps, tenant, customer))) return;
    if (msg.flowToken.startsWith('order:')) return onOrderFlowSubmit(deps, tenant, customer, msg);
    if (msg.flowToken.startsWith('subscribe:')) return onSubscribeFlowSubmit(deps, tenant, customer, msg);
  } else if (msg.kind === 'location') {
    return onLocationShared(deps, tenant, customer, msg);
  }
  return sendMenu(deps, tenant, customer);
}

/** Never throws: the webhook must always be acknowledged. */
export async function handleInbound(deps: AppDeps, tenant: TenantConfig, msg: InboundMessage): Promise<void> {
  const ids = { tenantId: tenant.id, waMessageId: msg.waMessageId, kind: msg.kind };
  let customer: Customer | undefined;
  try {
    customer = await upsertCustomer(deps.db, tenant.id, msg.from);
    if (!(await recordInbound(deps.db, tenant.id, customer.id, msg))) return;
    // Fire and forget: the typing indicator must not delay the reply.
    void Promise.resolve()
      .then(() => deps.whatsapp.markRead(tenant, msg.waMessageId, { typing: true }))
      .catch((err: unknown) => deps.log.warn({ ...ids, err: errInfo(err) }, 'markRead failed'));
    await dispatch(deps, tenant, customer, msg);
  } catch (err) {
    deps.log.error({ ...ids, err: errInfo(err) }, 'inbound dispatch failed');
    if (!customer) return;
    try {
      await sendAndLog(deps, tenant, customer, textMsg(tenant.copy.genericError()), tenant.copy.genericError());
    } catch (err2) {
      deps.log.error({ ...ids, err: errInfo(err2) }, 'generic error reply failed');
    }
  }
}
