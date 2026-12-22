import { render } from 'solid-js/web';
import { ControlCenter } from '../../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { setLanguagePref } from '../../src/i18n';
import '../../src/styles.css';

// The real shell on the sample box, with the network the box reports set by the page address.
const params = new URLSearchParams(location.search);
const phone = params.get('phone') === '1';
const lang = params.get('lang') === 'da' ? 'da' : 'en';
const net = params.get('net');
setLanguagePref(lang);
document.documentElement.lang = lang;
document.documentElement.dataset.platform = phone ? 'ios' : 'desktop';
document.documentElement.dataset.theme = 'dark';
// The phone shell is the native phone app's layout: as on a device, the page runs inside the app.
if (phone) (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {};
const source = sampleSource({ firstLiveMs: 1e9 });
const overview = source.nodeOverview;
source.nodeOverview = async () => {
  const o = await overview();
  const { network: _drop, ...rest } = o;
  return net ? { ...rest, network: net } : rest;
};
source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
render(() => <ControlCenter source={source} phone={phone} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, document.getElementById('root')!);
