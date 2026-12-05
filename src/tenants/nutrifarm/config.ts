import type { TenantConfig } from '../types.js';
import { nutrifarmCopy } from './copy.js';

export const nutrifarm: TenantConfig = {
  id: 'nutrifarm',
  name: 'NutriFarm Eggs',
  // Defaults: +91 90350 18438 "Organic Nutri Farm" (WABA "Organic Nutri Farm MA", app Operon), live since 2026-12-03.
  // .env may override them, e.g. to point dev at Meta's test number.
  waPhoneNumberId: process.env.NUTRIFARM_WA_PHONE_NUMBER_ID || '1492613787265742',
  wabaId: process.env.NUTRIFARM_WABA_ID || '2269623510570627',
  waTokenEnv: 'NUTRIFARM_WA_TOKEN',
  cashfree: { appIdEnv: 'NUTRIFARM_CF_APP_ID', secretEnv: 'NUTRIFARM_CF_SECRET' },
  // Flows belong to a WABA; defaults are the published order_v5 / subscribe_v5 (pickup #38; flat no. + apartment/area #40; struck-through subscription prices #41) on the WABA above.
  // *_DRAFT=1 sends a Flow in draft mode (only for testing an unpublished Flow).
  flows: {
    orderFlowId: process.env.NUTRIFARM_ORDER_FLOW_ID || '1688471846200906',
    orderFlowDraft: process.env.NUTRIFARM_ORDER_FLOW_DRAFT === '1',
    subscribeFlowId: process.env.NUTRIFARM_SUBSCRIBE_FLOW_ID || '1472728531713251',
    subscribeFlowDraft: process.env.NUTRIFARM_SUBSCRIBE_FLOW_DRAFT === '1',
  },
  orderCodePrefix: 'NF',
  paymentLinkExpiryMinutes: 30,
  messageRetentionDays: 3,
  copy: nutrifarmCopy,
};
