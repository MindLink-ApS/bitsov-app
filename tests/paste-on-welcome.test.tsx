import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import viteConfig, { pasteOnWelcomeFlag } from '../vite.config';
import { pasteOnWelcomeEnabled } from '../src/control/pasteOnWelcome';
import { WelcomeHome } from '../src/control/WelcomeHome';
import { setLanguagePref } from '../src/i18n';

describe('VITE_PASTE_ON_WELCOME build flag', () => {
  it('defaults off unless set to the exact value "1"', () => {
    for (const v of [undefined, '', '0', 'true', 'yes']) {
      expect(pasteOnWelcomeFlag(v === undefined ? {} : { VITE_PASTE_ON_WELCOME: v })).toBe('0');
      expect(pasteOnWelcomeEnabled(v === undefined ? {} : { VITE_PASTE_ON_WELCOME: v })).toBe(false);
    }
    expect(pasteOnWelcomeFlag({ BITSOV_BUILD_NETWORK: 'signet', VITE_PASTE_ON_WELCOME: '1' })).toBe('1');
    expect(() => pasteOnWelcomeFlag({ VITE_PASTE_ON_WELCOME: '1' })).toThrow(/BITSOV_BUILD_NETWORK=signet or regtest/);
    expect(pasteOnWelcomeEnabled({ VITE_PASTE_ON_WELCOME: '1' })).toBe(true);
    expect((viteConfig as { define?: Record<string, unknown> }).define?.['import.meta.env.VITE_PASTE_ON_WELCOME']).toBe(JSON.stringify(pasteOnWelcomeFlag(process.env)));
  });
});

describe('start screen "Add a contact" card', () => {
  let mount: HTMLDivElement;
  let dispose = () => {};
  afterEach(() => { dispose(); mount?.remove(); });
  const show = (onReadCard?: (link: string) => void) => {
    setLanguagePref('en');
    mount = document.createElement('div');
    document.body.appendChild(mount);
    const onAddContact = vi.fn();
    dispose = render(() => (
      <WelcomeHome overview={null} moneyBlocked={false} walletReady={false}
        onShare={() => {}} onMeet={() => {}} onAddContact={onAddContact} onAddSats={() => {}} onReadCard={onReadCard} />
    ), mount);
    return onAddContact;
  };
  const buttons = () => [...mount.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.textContent);

  it('flag off: the "Paste a contact\'s card" button, no box', () => {
    const onAddContact = show();
    expect(mount.querySelector('[data-welcome-paste]')).toBeNull();
    expect(buttons()).toContain('Paste a contact’s card');
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Paste a contact’s card')!.click();
    expect(onAddContact).toHaveBeenCalledTimes(1);
  });

  it('flag on: the box and "Read card" in its place; Read card hands over exactly what was pasted', () => {
    const read = vi.fn();
    const onAddContact = show(read);
    expect(buttons()).not.toContain('Paste a contact’s card');
    const box = mount.querySelector<HTMLTextAreaElement>('[data-welcome-paste]')!;
    const go = mount.querySelector<HTMLButtonElement>('[data-welcome-read]')!;
    expect(go.disabled).toBe(true);
    box.value = 'bitsov://front-door#abc';
    box.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(go.disabled).toBe(false);
    go.click();
    expect(read).toHaveBeenCalledWith('bitsov://front-door#abc');
    expect(onAddContact).not.toHaveBeenCalled();
  });
});
