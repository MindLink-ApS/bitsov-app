import { render } from 'solid-js/web';
import { ControlCenter } from '../../src/control/Shell';
import { sampleBolt11, sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import type { Message, PaymentRecord } from '../../src/control/types';
import { setLanguagePref } from '../../src/i18n';
import '../../src/styles.css';

// One 400-sat request between the owner and Kim. `who`: payer (Kim asks) or asker (the owner asked).
// `record`: what the box says of it; `age`: minutes since it was made. localStorage survives a reload, as a restart does.
const params = new URLSearchParams(location.search);
const phone = params.get('phone') === '1';
const lang = params.get('lang') === 'en' ? 'en' : 'da';
const asker = params.get('who') === 'asker';
setLanguagePref(lang);
document.documentElement.lang = lang;
document.documentElement.dataset.platform = phone ? 'ios' : 'desktop';
document.documentElement.dataset.theme = 'dark';
const KIM = 'b'.repeat(64);
const hash = '5c'.repeat(32);
const made = Date.now() - Number(params.get('age') ?? 1) * 60_000;
const bolt11 = sampleBolt11(400_000, lang === 'da' ? 'middag' : 'dinner', hash, made);
const say = (id: string, plaintext: string, out: boolean, at: number) =>
  ({ id, kind: 0, sender: out ? SAMPLE_OWN_ID : KIM, recipient: out ? KIM : SAMPLE_OWN_ID, timestamp: at, plaintext, payment_amount_msat: 1000 }) as Message;
const source = sampleSource({ firstLiveMs: 1e9 });
const messages = source.messages;
source.messages = async (...args) => (String(args[0]).toLowerCase() === KIM
  ? [say('hi', lang === 'da' ? 'Tak for i aftes!' : 'Thanks for last night!', false, made - 120_000), say('ask', bolt11, asker, made)]
  : messages(...args)) as never;
source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
const own = source.paymentRecords;
let state = params.get('record');
let paidAt = made + 45_000;
/** The box learns of the payment while the chat is open. */
(window as unknown as { settle: () => void }).settle = () => { state = 'settled'; };
source.pay = async (_bolt11, amount) => {
  state = 'settled';
  paidAt = Date.now();
  return { method: 'invoice', amount_msat: amount, max_routing_fee_msat: 5000, status: 'settled', paid_at_ms: Date.now() };
};
source.paymentRecords = async (list) => {
  document.documentElement.dataset.reads = String(Number(document.documentElement.dataset.reads ?? 0) + 1);
  if (state === null) return own(list);
  if (state === 'down') throw new Error('box down');
  return list.map((): PaymentRecord => ({ payment_hash: hash, direction: state === 'none' ? null : asker ? 'received' : 'sent',
    state: state as PaymentRecord['state'], amount_msat: 400_000, at_ms: state === 'settled' ? paidAt : null }));
};
render(() => <ControlCenter source={source} phone={phone} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, document.getElementById('root')!);
