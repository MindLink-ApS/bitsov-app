// Phone custody badge in the wallet hero and the node facts row. No host calls.
import { render } from 'solid-js/web';
import { CustodyBadgeView } from '../../src/control/custody';
import { setLanguagePref } from '../../src/i18n';
import '../../src/styles.css';

const lang = new URLSearchParams(location.search).get('lang') === 'da' ? 'da' : 'en';
setLanguagePref(lang);
document.documentElement.lang = lang;
document.documentElement.dataset.platform = 'ios';

render(() => (
  <main>
    <div class="wallet-body" data-custody-fixture="wallet">
      <section class="wallet-hero" data-wallet-balance>
        <CustodyBadgeView mode="hosted_custody" platform="ios" />
      </section>
    </div>
    <div class="panel" data-panel="node" data-custody-fixture="node">
      <dl class="facts">
        <dt>Keys</dt>
        <dd><CustodyBadgeView mode="hosted_custody" platform="ios" /></dd>
      </dl>
    </div>
  </main>
), document.getElementById('root')!);
