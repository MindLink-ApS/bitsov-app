import { render } from 'solid-js/web';
import { ControlCenter } from '../../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { setLanguagePref } from '../../src/i18n';
import '../../src/styles.css';

const params = new URLSearchParams(location.search);
const free = params.get('scenario') === 'free';
const phone = params.get('phone') === '1';
const lang = params.get('lang') === 'da' ? 'da' : 'en';
setLanguagePref(lang);
document.documentElement.lang = lang;
document.documentElement.dataset.platform = phone ? 'ios' : 'desktop';
document.documentElement.dataset.theme = 'dark';
const source = sampleSource({ firstLiveMs: 1e9 });
const budgetRead = source.budgetStatus;
let stale = false;
source.budgetStatus = async () => {
  if (stale) throw { code: 'node', message: 'Budget read unavailable.' };
  const budget = await budgetRead();
  return { ...budget, autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, ceiling_msat: 500000 } };
};
source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: free ? 0 : 1000, peer_age_secs: 1, peer_stale: false, max_routing_fee_msat: free ? 0 : 5000 });
let sends = 0;
let checks = 0;
source.send = async () => {
  document.documentElement.dataset.sends = String(++sends);
  stale = !free;
  throw { code: 'payment_unknown', message: 'Payment result unknown.', operation_id: 'op-unknown' };
};
source.spendReconcile = () => {
  document.documentElement.dataset.checks = String(++checks);
  return new Promise<string>(() => {});
};
render(() => <ControlCenter source={source} phone={phone} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, document.getElementById('root')!);
