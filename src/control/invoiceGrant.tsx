import { t } from '../i18n';
import { groupDigits } from './format';
import { approveWhere, DEFAULT_SPEND_BOUNDS, OWNER_DEVICE_APPROVAL, type ApprovalView, type DeviceKeysView } from './ownerApproval';
import type { SendPrecheckCode } from './sendPrecheck';
import type { ActionError, SpendView } from './types';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };

/**
 * One invoice payment the open window cannot pay (the weekly budget's windows
 * pay messages and calls only, never an invoice): a device spend grant of
 * exactly its all-in amount, approved on another owner device, never on this
 * one. Each such payment adds this many approvals: one on the other device.
 * The press here that asks is its own press; Review and Confirm follow as
 * for any payment.
 */
export const INVOICE_GRANT_APPROVALS_ADDED = 1;
/** As long as the app's own spend window (host `INVOICE_GRANT_SECS`). */
export const INVOICE_GRANT_WINDOW_SECS = 600;
/** How often the request is read again while the other device decides. */
export const INVOICE_GRANT_POLL_MS = 3_000;

export type InvoiceGrantOffer = {
  /** The other owner devices by name; empty: "your other device". */
  names: string[];
  /** The most the box lets a device approve for one payment. */
  perPaymentMaxMsat: number;
};

/** Where this pairing could ask another owner device for an invoice grant; null where none can approve it. */
export function invoiceGrantOffer(
  caps: readonly string[] | undefined, keys: DeviceKeysView | null, ownFingerprint: string | null,
  bounds: { per_payment_max_msat: number } | null | undefined, nowMs: number,
): InvoiceGrantOffer | null {
  if (!caps?.includes(OWNER_DEVICE_APPROVAL)) return null;
  const where = approveWhere(keys, ownFingerprint, nowMs);
  // Never self-approved: another device must exist, and no key-change pause.
  if (where?.kind !== 'devices' || !keys || keys.owner_device_count < 2) return null;
  return { names: where.names, perPaymentMaxMsat: (bounds ?? DEFAULT_SPEND_BOUNDS).per_payment_max_msat };
}

/** The open window cannot pay this invoice, and a grant of its size is within the box. */
export function invoiceGrantFits(
  offer: InvoiceGrantOffer | null, kind: 'invoice' | 'keysend', allInMsat: number, precheck: SendPrecheckCode | null, windowOpen: boolean,
): boolean {
  if (!offer || kind !== 'invoice' || allInMsat > offer.perPaymentMaxMsat) return false;
  if (!windowOpen) return precheck === null;
  // What the approval allows (one payment, or what is left of it); never the app's own week or day.
  return precheck === 'per_payment' || precheck === 'grant_left';
}

export type InvoiceGrantActions = {
  request: (allInMsat: number) => Promise<Outcome<ApprovalView>>;
  status: (opId: string) => Promise<Outcome<ApprovalView>>;
  open: (opId: string) => Promise<Outcome<SpendView>>;
};

const expired = (): Outcome<never> => ({ ok: false, error: { code: 'approval_expired', message: t('invoiceGrantExpired') } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ask, wait for the other device, then open the window over exactly that
 * grant. Stops quietly when `alive` turns false; nothing is paid here.
 */
export async function askOtherDevice(actions: InvoiceGrantActions, allInMsat: number, alive: () => boolean): Promise<Outcome<SpendView>> {
  const asked = await actions.request(allInMsat);
  if (!asked.ok) return asked;
  const op = asked.value;
  for (;;) {
    await sleep(INVOICE_GRANT_POLL_MS);
    if (!alive()) return expired();
    const r = await actions.status(op.op_id);
    if (!alive()) return expired();
    if (r.ok && r.value.status === 'consumed') return actions.open(op.op_id);
    if (r.ok && r.value.status === 'pending' && r.value.expires_at * 1000 > Date.now()) continue;
    if (!r.ok && r.error.code === 'node' && op.expires_at * 1000 > Date.now()) continue;
    return r.ok ? expired() : r;
  }
}

const satsUp = (msat: number) => groupDigits(String(Math.ceil(Math.max(0, msat) / 1000)));

/** The press that asks the other device: who approves, and how much. */
export function InvoiceGrantButton(props: { offer: InvoiceGrantOffer; allInMsat: number; busy: boolean; onAsk: () => void }) {
  const label = () => (props.offer.names.length === 1
    ? t('invoiceGrantAskNamed', props.offer.names[0], satsUp(props.allInMsat))
    : t('invoiceGrantAskOther', satsUp(props.allInMsat)));
  return (
    <button type="button" class="soft money" data-send-other-device disabled={props.busy} onClick={() => props.onAsk()}>{label()}</button>
  );
}
