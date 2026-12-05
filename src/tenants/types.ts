export interface CopyLine {
  name: string;
  qty: number;
  /** Already formatted, e.g. '₹180'. */
  lineTotal: string;
}

export interface MessageFrame {
  header?: string;
  footer?: string;
}

/** All customer-facing text for a tenant. Money and dates are passed in already formatted. */
/** The four main-menu actions. */
export type MenuAction = 'order' | 'subscribe' | 'my_orders' | 'help';

export interface TenantCopy {
  welcome(name: string | null): string;
  /** `canCall`: a support phone is set, so the message has a call button. */
  help(o: { canCall: boolean }): string;
  menuPrompt(): string;
  /** `subscribeDiscount` (percent, backlog #41) goes into the Subscribe description when above 0. */
  menuRows(subscribeDiscount?: number): { order: string; subscribe: string; myOrders: string; help: string };
  /** Header/footer for messages that have buttons (WhatsApp allows them only there); plain text, max 60 chars each. */
  frames(): Record<'menu' | 'help' | 'orderFlow' | 'subscribeFlow' | 'orderSummary' | 'subscriptionSummary', MessageFrame>;
  /** Text of the call button under the late-skip replies (max 20 chars). */
  callButton(): string;
  /**
   * WhatsApp slash commands and icebreakers (set on the number with `pnpm conversational:set`). Tapping one sends its
   * text, which the router maps to the same action as the menu option.
   */
  conversational(subscribeDiscount?: number): {
    commands: { command: string; description: string; action: MenuAction }[];
    iceBreakers: { text: string; action: MenuAction }[];
  };
  /** `areas`: names of the active delivery pincodes (backlog #24); empty → no "We deliver to" line. */
  /** Backlog #41: subscribeDiscount > 0 adds a line advertising the subscription discount. */
  orderFlowIntro(areas: string[], subscribeDiscount?: number): string;
  /** Backlog #41: subscribeDiscount > 0 puts the discount at the top. */
  subscribeFlowIntro(subscribeDiscount?: number): string;
  /** Reply to the Subscribe menu item while subscriptions are not available. */
  subscribeComingSoon(): string;
  noItems(): string;
  invalidPincode(raw: string): string;
  notServiceable(pincode: string, areas: string[]): string;
  invalidAddress(): string;
  invalidPhone(): string;
  /** `min` already formatted, e.g. '₹90'. */
  belowMinimum(min: string): string;
  /** `window` from `windowText`, e.g. '3–4 days' (backlog #26). */
  /** `pickup`: the pickup point's name for a pickup order (backlog #38). */
  orderSummary(o: { orderCode: string; lines: CopyLine[]; total: string; window: string; pickup?: string }): string;
  orderConfirmed(o: { orderCode: string; window: string; pickup?: string }): string;
  /** Backlog #38: the chosen pickup point was removed (or isn't valid). */
  pickupUnavailable(): string;
  linkExpired(o: { orderCode: string }): string;
  /** `frequency` from `frequencyLabel`, e.g. 'every 2 weeks'; `window` e.g. '3–4 days'. */
  subscriptionSummary(o: {
    lines: CopyLine[];
    perDelivery: string;
    frequency: string;
    window: string;
  }): string;
  /** `firstPayment`: 'tomorrow' or a date like 'Wed, 25 Nov'. */
  subscriptionActive(o: { frequency: string; firstPayment: string; window: string }): string;
  /** The customer did not approve the AutoPay mandate (failed or link expired). */
  subscriptionAuthFailed(): string;
  /** Subscription cancelled (by the vendor or from the customer's UPI app). */
  subscriptionCancelled(): string;
  /** `next`: when the next delivery should arrive, e.g. 'Sat, 5 Dec' (shown as "around"). */
  skipDone(o: { next: string }): string;
  /** Skip tapped after the charge was collected. `canCall` false (no support phone) → point to Help. */
  skipAlreadyPaid(o: { orderCode: string; canCall: boolean }): string;
  /** Skip tapped while the bank is processing the charge. */
  skipProcessing(o: { canCall: boolean }): string;
  myOrders(
    /** `expectedBy`: the order's deliver-by date, formatted. */
    rows: { orderCode: string; status: string; expectedBy: string; total: string }[],
    /** `nextDelivery`: 'Sat, 5 Dec' (shown as "around"), or null while the current delivery is in progress. */
    subs: { perDelivery: string; frequency: string; nextDelivery: string | null }[],
  ): string;
  invalidEmail(): string;
  genericError(): string;
  askLocation(): string;
  locationSaved(): string;
  /** Appended to My Orders when an order is still awaiting payment. */
  pendingPaymentNote(): string;
  /** Reply to Order / Subscribe (and to a submitted Flow) while the vendor has closed the farm (backlog #28). */
  /** `reopensOn` (e.g. "Mon, 4 Jan") when the vendor set a "closed until" date (backlog #37). */
  farmClosed(reopensOn?: string | null): string;
}

export interface TenantConfig {
  id: string;
  name: string;
  waPhoneNumberId: string;
  wabaId: string;
  /** Name of the env var holding this tenant's WhatsApp access token. */
  waTokenEnv: string;
  cashfree: { appIdEnv: string; secretEnv: string };
  /** `*FlowDraft` sends that Flow in draft mode (testing before it is published). */
  flows: { orderFlowId: string; orderFlowDraft?: boolean; subscribeFlowId: string; subscribeFlowDraft?: boolean };
  orderCodePrefix: string;
  paymentLinkExpiryMinutes: number;
  messageRetentionDays: number;
  copy: TenantCopy;
}
