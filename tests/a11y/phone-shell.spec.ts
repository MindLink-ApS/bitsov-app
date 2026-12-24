import { test, expect } from '@playwright/test';
import { checkContactPanelModal } from './contact-panel-check';
import { PHONE_SHELL_PREVIEW } from './phoneShellPreview';

const preview = PHONE_SHELL_PREVIEW;
for (const lang of ['en', 'da']) {
  test(`${lang}: phone navigation, reachable entries and safe-area geometry`, async ({ page }) => {
    await page.goto(`${preview}?scene=list&lang=${lang}`);
    const tabs = page.locator('[data-phone-tabs]');
    await expect(tabs).toBeVisible();
    await expect(page.locator('.rail')).toHaveCount(0);
    await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
    await expect(page.locator('[data-composer]')).toBeVisible();
    await page.locator('[data-ios-back="thread"]').click();
    await expect(page.locator('[data-phone-list]')).toBeVisible();
    await page.locator('[data-phone-tab="wallet"]').click();
    await expect(page.locator('[data-wallet-page]')).toBeVisible();
    await expect(page.locator('[data-wallet-page] .phone-title h1')).toBeVisible();
    await page.locator('[data-phone-add-sats]').click();
    await expect(page.locator('[data-wallet-receive]')).toBeVisible();
    await page.locator('[data-phone-tab="you"]').click();
    await page.locator('[data-you-row="code"]').click();
    await expect(page.locator('.phone-bar h1')).toHaveText(lang === 'da' ? 'Din kode' : 'Your code');
    await page.locator('[data-settings-close]').click();
    await page.locator('[data-you-row="box"]').click();
    await page.locator('[data-you-row="devices"]').click();
    await expect(page.locator('.phone-bar h1')).toHaveText(lang === 'da' ? 'Enheder' : 'Devices');
    await page.locator('[data-ios-back="settings-page"]').click();
    await page.locator('[data-settings-close]').click();
    const bounds = await tabs.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(852);
  });
  test(`${lang}: a long reason on an unsent message stays on screen`, async ({ page }) => {
    await page.goto(`${preview}?scene=list&lang=${lang}`);
    await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
    await page.waitForSelector('[data-stream]');
    const box = await page.evaluate(() => {
      const card = document.createElement('article');
      card.className = 'msg out unsent';
      card.innerHTML = '<div class="bubble">hi</div><div class="stamp"><span class="sats" data-unsent-reason>Ikke sendt · intet betalt · Beløbet ændrede sig under ventetiden på godkendelse, og endnu mere tekst.</span></div>';
      document.querySelector('[data-stream]')!.append(card);
      const r = card.querySelector('[data-unsent-reason]')!.getBoundingClientRect();
      return { left: r.left, right: r.right, width: window.innerWidth };
    });
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(box.width);
  });
  test(`${lang}: a tall composer stays inside the screen and its end can be reached`, async ({ page }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    await page.goto(`${preview}?scene=list&lang=${lang}`);
    await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
    await page.waitForSelector('[data-composer-bar]');
    // As tall as the first-contact limits get, without needing a real first contact.
    await page.evaluate(() => { const tall = document.createElement('div'); tall.style.cssText = 'height:900px;flex:none'; document.querySelector('.composer')!.prepend(tall); });
    const end = await page.locator('.composer').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return { bottom: el.getBoundingClientRect().bottom, bar: el.querySelector('[data-composer-bar]')!.getBoundingClientRect().bottom };
    });
    expect(end.bottom).toBeLessThanOrEqual(874);
    expect(end.bar).toBeLessThanOrEqual(874);
  });
  for (const platform of ['ios', 'android']) {
    test(`${lang}: the + menu is not clipped by the composer on ${platform}`, async ({ page }) => {
      await page.goto(`${preview}?scene=list&lang=${lang}`);
      await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
      await page.waitForSelector('[data-composer-bar]');
      await page.evaluate((p) => { document.documentElement.dataset.platform = p; }, platform);
      await page.locator('[data-composer-plus]').click();
      const onTop = await page.locator('[data-composer-mode="pay"]').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
      });
      expect(onTop).toBe(true);
    });
  }
  // F08/F09. A long chat, a composer taller than the screen and the largest text, with the
  // + menu or the emoji picker open. The composer must stay a real scroll box while either is
  // open, and the bar, the menu and the last emoji must be reachable where a finger lands.
  // Nothing here uses a Playwright click (it scrolls on its own) or scrollIntoView: each tap
  // goes to a point that elementFromPoint has just confirmed. The emoji picker opens over the
  // chat outside the composer's scroll box, so it is its own picker box that is scrolled to
  // reach the last emoji (the composer is no longer the region that holds it).
  for (const platform of ['ios', 'android']) {
    test(`${lang}: a tall composer keeps scrolling with + or emoji open, and both stay reachable on ${platform}`, async ({ page }) => {
      await page.setViewportSize({ width: 402, height: 874 });
      await page.goto(`${preview}?scene=budget-open&lang=${lang}&platform=${platform}`);
      await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
      await page.waitForSelector('[data-composer-bar]');
      const sent = await page.evaluate(() => {
        document.documentElement.style.fontSize = '53px';
        const stream = document.querySelector('[data-stream]')!;
        for (let i = 0; i < 60; i++) {
          const m = document.createElement('article');
          m.className = `msg ${i % 2 ? 'out' : 'in'}`;
          m.dataset.f08Fill = '';
          m.innerHTML = `<div class="bubble">line ${i}</div>`;
          stream.append(m);
        }
        const tall = document.createElement('div');
        tall.dataset.f08Tall = '';
        tall.style.cssText = 'height:900px;flex:none;width:10px';
        document.querySelector('.composer')!.prepend(tall);
        return document.querySelectorAll('[data-stream] .msg').length;
      });
      await page.waitForTimeout(100);
      // Geometry of a control as a finger meets it: the part inside the visual viewport and
      // inside the composer's scroll box, and what elementFromPoint finds at its centre.
      const probe = (sel: string) => page.evaluate((s) => {
        const el = document.querySelector<HTMLElement>(s);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const vv = window.visualViewport!;
        let top = Math.max(r.top, vv.offsetTop, 0), bottom = Math.min(r.bottom, vv.offsetTop + vv.height, window.innerHeight);
        const left = Math.max(r.left, vv.offsetLeft, 0), right = Math.min(r.right, vv.offsetLeft + vv.width, window.innerWidth);
        const c = el.closest('.composer') as HTMLElement | null;
        // A control drawn inside the composer's scroll box is cut to that box, unless it is
        // a fixed overlay, which the box does not clip.
        if (c && getComputedStyle(c).overflowY !== 'visible' && !el.closest('.composer-menu, .emoji-picker')) {
          const b = c.getBoundingClientRect();
          top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom);
        }
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { h: r.height, w: r.width, seenH: Math.max(0, bottom - top), seenW: Math.max(0, right - left), x, y, hit: !!hit && (hit === el || el.contains(hit)) };
      }, sel);
      // Below the bar sit the price, the limits and the cost details, so at this text size the
      // composer's end is not where the bar is, and the wrapped bar can be taller than the box.
      // Scroll the composer by hand to centre one control of the bar at a time.
      const scrollTo = (sel: string) => page.locator('.composer').evaluate((c: HTMLElement, s) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        const box = c.getBoundingClientRect();
        c.scrollTop += r.top - (box.top + (c.clientHeight - r.height) / 2);
      }, sel);
      const composer = () => page.locator('.composer').evaluate((c: HTMLElement) => {
        const tall = c.querySelector<HTMLElement>('[data-f08-tall]')!;
        const before = tall.getBoundingClientRect().top;
        const from = c.scrollTop;
        // 200px by hand, up if there is room above, else down.
        c.scrollTop = from >= 200 ? from - 200 : from + 200;
        const moved = before - tall.getBoundingClientRect().top;
        const went = c.scrollTop - from;
        c.scrollTop = from;
        const bar = Math.max(...[...c.querySelectorAll('[data-composer-bar] > *')].map((e) => e.getBoundingClientRect().height));
        const stream = document.querySelector<HTMLElement>('[data-stream]')!;
        return {
          overflowY: getComputedStyle(c).overflowY,
          overflows: c.scrollHeight > c.clientHeight + 1,
          scrolled: Math.abs(went) >= 199 && Math.abs(moved - went) <= 1,
          // Room for the tallest control of the bar, so each can be shown whole.
          fitsControl: c.clientHeight >= bar,
          streamH: stream.clientHeight,
        };
      });
      // Every control is whole: the visible part is the control's own size, not a sliver.
      const whole = (g: { h: number; w: number; seenH: number; seenW: number; hit: boolean } | null) =>
        !!g && g.h > 0 && g.seenH >= g.h - 1 && g.seenW >= g.w - 1 && g.hit;
      const tap = async (sel: string) => {
        await scrollTo(sel);
        const g = await probe(sel);
        expect(whole(g), `${sel} is whole on screen and on top before it is tapped`).toBe(true);
        await page.mouse.click(g!.x, g!.y);
      };

      // R1 + R4 with nothing open: a real scroll box, and neither the chat nor the composer collapses.
      const closed = await composer();
      expect(closed).toMatchObject({ overflows: true, scrolled: true, fitsControl: true });
      expect(closed.streamH).toBeGreaterThan(0);
      // R2/R3: the bar's controls, at their real size, inside the visual viewport and on top.
      for (const sel of ['[data-composer-plus]', '[data-voice-record]', '[data-composer-bar] textarea']) {
        await scrollTo(sel);
        expect(whole(await probe(sel)), sel).toBe(true);
      }

      // + menu: open, scroll, close, open again.
      for (const round of [1, 2]) {
        await tap('[data-composer-plus]');
        await expect(page.locator('[data-composer-menu]')).toBeVisible();
        const open = await composer();
        expect({ round, overflowY: open.overflowY === 'visible' ? 'visible' : 'scrolls', overflows: open.overflows, scrolled: open.scrolled })
          .toEqual({ round, overflowY: 'scrolls', overflows: true, scrolled: true });
        expect(open.fitsControl).toBe(true);
        expect(open.streamH).toBeGreaterThan(0);
        await scrollTo('[data-composer-plus]');
        expect(whole(await probe('[data-composer-plus]')), 'the + is still reachable with the menu open').toBe(true);
        for (const m of ['pay', 'request', 'file']) expect(whole(await probe(`[data-composer-mode="${m}"]`)), `menu item ${m}`).toBe(true);
        if (round === 1) {
          await page.keyboard.press('Escape');
          await expect(page.locator('[data-composer-menu]')).toBeHidden();
          await expect(page.locator('[data-composer-plus]')).toBeFocused();
        } else {
          await tap('[data-composer-plus]');
          await expect(page.locator('[data-composer-menu]')).toBeHidden();
        }
      }

      // R5: emoji picker over the bar, the last emoji in reach, Escape returns to the draft.
      // On a phone it opens from the + menu, and stands over the bar.
      await tap('[data-composer-plus]');
      await page.locator('[data-composer-menu] [data-emoji]').evaluate((el: HTMLElement) => el.click());
      await expect(page.locator('[data-emoji-picker]')).toBeVisible();
      const withPicker = await composer();
      expect({ overflowY: withPicker.overflowY === 'visible' ? 'visible' : 'scrolls', overflows: withPicker.overflows, scrolled: withPicker.scrolled })
        .toEqual({ overflowY: 'scrolls', overflows: true, scrolled: true });
      const over = await page.evaluate(() => {
        const p = document.querySelector('[data-emoji-picker]')!.getBoundingClientRect();
        const b = document.querySelector('[data-composer-plus]')!.getBoundingClientRect();
        return p.bottom <= b.top + 1 && p.height > 0;
      });
      expect(over, 'the picker opens over the bar').toBe(true);
      // The picker's list scrolls inside it; its last emoji (the last flag) comes into reach at
      // the end of the list. The picker follows its button as anything scrolls, so the end is
      // set again once it has settled.
      for (let i = 0; i < 2; i++) {
        await page.locator('[data-emoji-picker] .emoji-scroll').evaluate((p: HTMLElement) => { p.scrollTop = p.scrollHeight; });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }
      expect(whole(await probe('[data-emoji-section]:last-child [data-emoji-pick]:last-child')), 'the last emoji is reachable').toBe(true);
      await scrollTo('[data-composer-plus]');
      expect(whole(await probe('[data-composer-plus]')), 'the + is still reachable').toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-emoji-picker]')).toHaveCount(0);
      await expect(page.locator('[data-composer] textarea')).toBeFocused();

      // R4: the iPhone keyboard takes the bottom of the visual viewport (the src/ios/keyboard.ts
      // contract); the bar and the menu stay inside what is left.
      if (platform === 'ios') {
        await page.evaluate(() => {
          Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 482 });
          window.visualViewport!.dispatchEvent(new Event('resize'));
        });
        await page.waitForTimeout(100);
        await scrollTo('[data-composer-plus]');
        expect(whole(await probe('[data-composer-plus]')), 'the + with the keyboard up').toBe(true);
        await tap('[data-composer-plus]');
        expect(whole(await probe('[data-composer-mode="pay"]')), 'the menu with the keyboard up').toBe(true);
        const kb = await composer();
        expect({ overflows: kb.overflows, scrolled: kb.scrolled }).toEqual({ overflows: true, scrolled: true });
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-composer-menu]')).toBeHidden();
      }

      // Nothing was sent, paid or put up for approval, and no overlay is left behind.
      expect(await page.locator('[data-stream] .msg').count()).toBe(sent);
      await expect(page.locator('[data-first-spend-scrim]')).toHaveCount(0);
      await expect(page.locator('[data-composer-menu]')).toBeHidden();
      await expect(page.locator('[data-emoji-picker]')).toHaveCount(0);
    });
  }
  test(`${lang}: first-spend is in the top layer above the tabs, with edge Back blocked`, async ({ page }) => {
    await page.goto(`${preview}?scene=first-spend&lang=${lang}`);
    await expect(page.locator('[data-first-spend-scrim]')).toBeVisible();
    expect(await page.locator('[data-first-spend-scrim]').evaluate(el => el.matches(':modal'))).toBe(true);
    const top = await page.locator('[data-phone-tabs]').evaluate(el => {
      const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-first-spend-scrim]') !== null;
    });
    expect(top).toBe(true);
  });
  test(`${lang}: AX5 Allow stays visible over the keyboard, in a chat with no tabs`, async ({ page }) => {
    await page.goto(`${preview}?scene=first-spend&lang=${lang}`);
    const tabs = page.locator('[data-phone-tabs]');
    await expect(tabs).toBeHidden();
    await expect(page.locator('[data-first-spend-sheet]')).toBeVisible();
    await page.addStyleTag({ content: 'html[data-platform="ios"] { font-size: 53px; }' });
    await page.locator('.first-spend-options summary').click();
    await page.locator('[data-first-spend-custom]').click();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 482 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await page.locator('[data-first-spend-amount]').fill('1250.5');
    await expect(tabs).toBeHidden();
    await expect(page.locator('[data-first-spend-allow]')).toBeEnabled();
    await expect.poll(async () => page.locator('[data-first-spend-allow]').evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= visualViewport!.height;
    })).toBe(true);
    await expect(page.locator('[data-first-spend-keyboard-daily]')).toContainText('1\u202f250\u202f500 msat');
    await page.evaluate(() => {
      delete (window.visualViewport as any).height;
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect(tabs).toBeHidden();
  });
}
for (const lang of ['en', 'da']) {
  for (const size of ['default', 'ax5']) {
    test(`${lang} ${size} 390: the Discover card sits inside the screen, its text inside the card, and its end can be reached`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${preview}?scene=list&lang=${lang}`);
      await page.locator('[data-phone-tabs]').waitFor();
      if (size === 'ax5') await page.evaluate(() => document.documentElement.style.fontSize = '53px');
      await page.locator('[data-track="new"]').first().evaluate((el: HTMLElement) => el.click());
      await page.locator('[data-open-cards]').evaluate((el: HTMLElement) => el.click());
      const panel = page.locator('[data-panel="discover"]');
      await panel.waitFor();
      await expect.poll(() => panel.evaluate((el) => getComputedStyle(el.parentElement!).transform)).toBe('none');
      const geometry = await panel.evaluate((el) => {
        const card = el.getBoundingClientRect();
        const paragraphs = [...el.querySelectorAll('p')].map((p) => {
          const r = p.getBoundingClientRect();
          return { fits: p.scrollWidth <= p.clientWidth, left: r.left, right: r.right };
        });
        el.scrollTop = el.scrollHeight;
        const end = el.querySelector('[data-discover-read]')!.getBoundingClientRect();
        const tabs = document.querySelector('[data-phone-tabs]')!.getBoundingClientRect();
        return { width: window.innerWidth, left: card.left, right: card.right, fits: el.scrollWidth <= el.clientWidth, paragraphs, endBottom: end.bottom, tabsTop: tabs.top };
      });
      expect(geometry.left).toBeGreaterThan(0);
      expect(geometry.right).toBeLessThan(geometry.width);
      expect(geometry.fits).toBe(true);
      expect(geometry.paragraphs.length).toBeGreaterThan(0);
      for (const p of geometry.paragraphs) {
        expect(p.fits).toBe(true);
        expect(p.left).toBeGreaterThanOrEqual(geometry.left);
        expect(p.right).toBeLessThanOrEqual(geometry.right);
      }
      expect(geometry.endBottom).toBeLessThanOrEqual(geometry.tabsTop);
    });
  }
}
test('AX5-equivalent text keeps phone labels inside the viewport', async ({ page }) => {
  for (const scene of ['list', 'chat', 'wallet', 'you', 'first-spend']) {
    await page.goto(`${preview}?scene=${scene}&lang=da`);
    await page.locator('[data-phone-tabs]').waitFor();
    await page.evaluate(() => document.documentElement.style.fontSize = '53px');
    await page.waitForTimeout(700);
    const result = await page.evaluate(() => (window as any).phoneGeometry());
    expect(result.failures).toEqual([]);
  }
});
test('keyboard state hides tabs and restores the same route after dismissal', async ({ page }) => {
  // A chat has no tabs of its own (Back leads to them), so this looks at the wallet.
  await page.goto(`${preview}?scene=wallet`);
  await expect(page.locator('[data-wallet-page]')).toBeVisible();
  await expect(page.locator('[data-phone-tabs]')).toBeVisible();
  await page.evaluate(() => document.documentElement.dataset.keyboardOpen = 'true');
  await expect(page.locator('[data-phone-tabs]')).toBeHidden();
  await page.evaluate(() => document.documentElement.dataset.keyboardOpen = 'false');
  await expect(page.locator('[data-phone-tabs]')).toBeVisible();
  await expect(page.locator('[data-wallet-page]')).toBeVisible();
});
test('starter remains reachable when flagged and blocks swipe Back', async ({ page }) => {
  await page.goto(`${preview}?scene=starter`);
  await expect(page.locator('[data-starter-balance]')).toBeVisible();
  await expect(page.locator('[data-wallet-close]')).toBeVisible();
  expect(await page.locator('[data-phone-tabs]').evaluate(el => {
    const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-wallet-page]') !== null;
  })).toBe(true);
  await page.locator('[data-wallet-close]').click();
  await expect(page.locator('[data-starter-entry]')).toBeVisible();
});

for (const scene of ['offline', 'repair', 'contacts-error']) {
  test(`${scene}: recovery remains reachable on the landing list`, async ({ page }) => {
    if (scene === 'offline') await page.clock.install();
    await page.goto(`${preview}?scene=${scene}`);
    await expect(page.locator('[data-phone-list]')).toBeVisible();
    // Half a minute without an answer, and the line by the title can be pressed: Retry is behind it.
    if (scene === 'offline') { await page.clock.runFor(31_000); await page.locator('[data-phone-list] [data-phone-link]').click(); }
    const selector = scene === 'offline' ? '[data-sheet] [data-offline-retry]' : scene === 'repair' ? '[data-call-repairs] button' : '[data-phone-list] [data-soft-reconnect]';
    const control = page.locator(selector).first();
    await expect(control).toBeVisible();
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport();
    if (scene === 'contacts-error') {
      await expect(page.locator('[data-phone-list]')).toContainText('We could not load your contacts.');
      await expect(page.locator('[data-phone-list]')).not.toContainText('No contacts yet');
    }
  });
}
test('landscape iPhone gives a chat the whole foot, and Back returns to the list with its tabs', async ({ page }) => {
  await page.setViewportSize({ width: 852, height: 393 });
  await page.goto(`${preview}?scene=chat`);
  await expect(page.locator('[data-composer]')).toBeVisible();
  await expect(page.locator('[data-phone-tabs]')).toBeHidden();
  await expect(page.locator('.rail')).toHaveCount(0);
  await page.locator('[data-ios-back="thread"]').click();
  await expect(page.locator('[data-phone-list]')).toBeVisible();
  await expect(page.locator('[data-phone-tabs]')).toBeVisible();
  await page.screenshot({ path: 'docs/ui/u5-phone-shell/webkit-landscape-list.png' });
});
test('pending node approval blocks both navigation paths, including attribute transitions', async ({ page }) => {
  await page.goto(`${preview}?scene=chat`);
  await expect(page.locator('[data-composer]')).toBeVisible();
  await page.evaluate(() => {
    const card = document.createElement('div'); card.dataset.approval = 'idle';
    card.textContent = 'Confirm at your node'; document.querySelector('.track')!.append(card);
  });
  await expect(page.locator('[data-phone-tabs]')).not.toHaveAttribute('inert');
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-approval]')!.dataset.approval = 'pending');
  await expect(page.locator('[data-phone-tabs]')).toHaveAttribute('inert');
  expect(await page.evaluate(async () => {
    // @ts-expect-error Vite serves the module at this browser URL.
    const { visibleBackDestination } = await import('/src/ios/edgeBack.ts');
    return visibleBackDestination();
  })).toBeNull();
  await page.locator('[data-phone-tab="you"]').evaluate((el: HTMLButtonElement) => el.click());
  await expect(page.locator('[data-composer]')).toBeVisible();
  await expect(page.locator('[data-phone-you]')).toHaveCount(0);
});

// The file button's longer label reflows inside the composer at phone widths,
// in both languages and denominations, instead of being clipped by its panel.
for (const [scene, lang, denom, width] of ['budget-open', 'spend-open'].flatMap((scene) => ['en', 'da'].flatMap((lang) => ['sats', 'btc'].flatMap((denom) =>
  [320, 360, 375, 390, 480].map((width) => [scene, lang, denom, width] as const))))) {
      test(`${scene} ${lang} ${denom} ${width}: the file button stays inside its row`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.addInitScript((value) => localStorage.setItem('bitsov.denom', value), denom);
        await page.goto(`${preview}?scene=${scene}&lang=${lang}`);
        await page.locator('[data-track^="peer:"]').first().click();
        await page.locator('[data-composer-mode="file"]').evaluate((el: HTMLElement) => el.click());
        await page.locator('[data-file-input]').setInputFiles({ name: 'hi.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
        const send = page.locator('[data-composer] [data-send]');
        await expect(send).toBeVisible();
        const row = page.locator('[data-composer] .composer-main.file-row');
        const panel = page.locator('[data-composer]');
        await expect(send).toContainText(lang === 'da' ? 'højst' : 'up to');
        await page.waitForTimeout(400); // The phone shell's slide has settled.
        const [button, box, outer] = [(await send.boundingBox())!, (await row.boundingBox())!, (await panel.boundingBox())!];
        // Half a pixel for sub-pixel rounding between browsers.
        expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(button.x).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
        expect(outer.x + outer.width).toBeLessThanOrEqual(width + 0.5);
        expect(await send.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      });
}

for (const lang of ['en', 'da']) {
  test(`${lang}: the contact panel keeps focus and hides the chat and tabs behind it`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${preview}?scene=chat&lang=${lang}`);
    await expect(page.locator('[data-composer]')).toBeVisible();
    await checkContactPanelModal(page, ['[data-send]', '[data-composer-plus]', '[data-call="audio"]', '[data-phone-tab="chats"]', '[data-ios-back="thread"]']);
  });
  for (const width of [360, 393]) {
    test(`${lang} ${width}: the assistant's Forget button keeps its word on one line`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await page.goto(`${preview}?scene=list&lang=${lang}`);
      await page.locator('[data-phone-tab="you"]').click();
      await page.locator('[data-phone-you] [data-rail-advanced] > summary').click();
      await page.locator('[data-phone-you] [data-track="assistant:node"]').click();
      const forget = page.locator('[data-assistant-forget]');
      await expect(forget).toBeVisible();
      const lines = await forget.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      });
      expect(lines).toBe(1);
      expect(await forget.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    });
  }
}

// UX-10. A room nobody in it can receive yet: the reason under the cost wraps and stays
// readable, and the composer stays on screen.
const noRecipients = { en: 'No members can receive this message right now', da: 'Ingen medlemmer kan modtage denne besked lige nu' };
for (const lang of ['en', 'da'] as const) {
  for (const [width, height] of [[360, 740], [393, 852]] as const) {
    test(`${lang} ${width}: a room's can't-send reason wraps and the composer stays on screen`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(`${preview}?scene=list&lang=${lang}`);
      await page.waitForSelector('[data-phone-list]');
      // A local room with two sample contacts, as + New room would leave it.
      const id = await page.evaluate(async () => {
        const room = await import('/src/control/room.ts');
        const own = '3f9a' + '1'.repeat(56) + 'c0de';
        const made = await room.newRoom(own, ['a'.repeat(64), 'b'.repeat(64)]);
        return room.rememberRoom(made)!.id;
      });
      await page.locator(`[data-phone-list] [data-track="bound:${id}"]`).click();
      const basis = page.locator('[data-room-composer] [data-cost] .basis');
      await expect(basis).toHaveText(noRecipients[lang]);
      await page.waitForTimeout(400); // The phone shell's slide has settled.
      const m = await basis.evaluate((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const form = el.closest('[data-room-composer]')!.getBoundingClientRect();
        const send = el.closest('[data-room-composer]')!.querySelector('[data-send]')!.getBoundingClientRect();
        return { sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, overflow: s.overflowX, ellipsis: s.textOverflow, left: r.left, right: r.right,
          top: form.top, bottom: form.bottom, sendRight: send.right, sendBottom: send.bottom, vw: window.innerWidth, vh: window.innerHeight };
      });
      expect(m.sw).toBeLessThanOrEqual(m.cw);
      expect(m.sh).toBeLessThanOrEqual(m.ch);
      expect(m.overflow).not.toBe('hidden');
      expect(m.ellipsis).not.toBe('ellipsis');
      expect(m.left).toBeGreaterThanOrEqual(0);
      expect(m.right).toBeLessThanOrEqual(m.vw + 0.5);
      expect(m.top).toBeGreaterThanOrEqual(0);
      expect(m.bottom).toBeLessThanOrEqual(m.vh + 0.5);
      expect(m.sendRight).toBeLessThanOrEqual(m.vw + 0.5);
      expect(m.sendBottom).toBeLessThanOrEqual(m.vh + 0.5);
    });
  }
}

// The chat's nav bar on a phone: a title with no contact button (a room, a card read before its
// contact row) stays on the first line above the price, and a banner above the chat never sits
// under the back chevron: the bar comes first, the banner after it.
test('a bare thread title sits above the price line, not across it', async ({ page }) => {
  await page.goto(`${preview}?scene=list&lang=en`);
  await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
  await expect(page.locator('section.track > .track-head > .thread-meta')).toBeVisible();
  // As a room or an unloaded contact renders it: the h1 straight in the header.
  await page.evaluate(() => {
    const btn = document.querySelector('section.track > .track-head > .track-title-btn')!;
    btn.replaceWith(btn.querySelector('h1')!);
  });
  const r = await page.evaluate(() => {
    const h = document.querySelector('section.track > .track-head > h1')!.getBoundingClientRect();
    const m = document.querySelector('section.track > .track-head > .thread-meta')!.getBoundingClientRect();
    return { titleBottom: h.bottom, metaTop: m.top, titleH: h.height };
  });
  expect(r.titleH).toBeGreaterThan(0);
  expect(r.titleBottom).toBeLessThanOrEqual(r.metaTop + 0.5);
});

test('a banner above the chat never sits under the back chevron', async ({ page }) => {
  await page.goto(`${preview}?scene=list&lang=en`);
  await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
  await expect(page.locator('section.track > .track-head')).toBeVisible();
  // An in-flow banner (an intro notice, the notification offer) before the header in the DOM.
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.className = 'ok-note intro-notice';
    p.setAttribute('data-test-banner', '');
    p.textContent = 'Connected to Robin from their introduction. Nothing was paid. Open conversation';
    const head = document.querySelector('section.track > .track-head')!;
    head.parentElement!.insertBefore(p, head);
  });
  const r = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const back = box('section.track > .phone-back');
    const head = box('section.track > .track-head');
    const banner = box('[data-test-banner]');
    return { backTop: back.top, backBottom: back.bottom, headTop: head.top, headBottom: head.bottom, bannerTop: banner.top, bannerBottom: banner.bottom };
  });
  // The chevron lines up with the bar, and the banner is drawn below both.
  expect(r.backTop).toBeGreaterThanOrEqual(r.headTop - 0.5);
  expect(r.backBottom).toBeLessThanOrEqual(r.headBottom + 0.5);
  expect(r.bannerTop).toBeGreaterThanOrEqual(r.headBottom - 0.5);
});


// Tapping the subtitle opens the price panel: each of its lines is really on screen and on top
// (hit-tested, not only measured), with a touch and with a mouse; closed again, Call takes its own tap.
for (const touch of [true, false]) {
  test.describe(touch ? 'touch' : 'mouse', () => {
    test.use({ hasTouch: touch, isMobile: touch });
    test(`the price panel opened from the subtitle is visible and on top (${touch ? 'touch' : 'mouse'})`, async ({ page }) => {
      await page.goto(`${preview}?scene=list&lang=en`);
      await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
      const summary = page.locator('section.track > .track-head .head-info > summary');
      await expect(summary).toBeVisible();
      if (touch) await summary.tap(); else await summary.click();
      await expect(page.locator('section.track > .track-head .head-info')).toHaveAttribute('open', '');
      const lines = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>('section.track > .track-head .head-panel')!;
        return [...panel.querySelectorAll<HTMLElement>('p, dt, dd')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => {
          const r = e.getBoundingClientRect();
          const x = r.left + Math.min(r.width / 2, 20), y = r.top + r.height / 2;
          const top = document.elementFromPoint(x, y);
          return { text: e.textContent, inView: y > 0 && y < window.innerHeight && x > 0 && x < window.innerWidth, onTop: !!top && panel.contains(top) };
        });
      });
      expect(lines.length, 'the panel has lines').toBeGreaterThan(0);
      for (const l of lines) expect(l, String(l.text)).toMatchObject({ inView: true, onTop: true });
      await page.keyboard.press('Escape');
      await expect(page.locator('section.track > .track-head .head-info')).not.toHaveAttribute('open', '');
      const callHit = await page.evaluate(() => {
        const call = document.querySelector<HTMLElement>('section.track > .track-head .call-buttons button');
        if (!call) return null;
        const r = call.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!top && call.contains(top);
      });
      expect(callHit, 'Call takes its own tap').toBe(true);
    });
  });
}

// With the new header in a chat, the emoji picker, the message field and Send are all on screen
// and each takes its own tap (hit-tested, not only measured); a pick lands in the draft.
test('emoji picker in a chat: picker, message field and Send are all visible and tappable', async ({ page }) => {
  await page.goto(`${preview}?scene=budget-open&lang=en`);
  await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
  await expect(page.locator('section.track > .track-head > .thread-meta')).toBeVisible();
  const field = page.locator('[data-composer-bar] textarea');
  await field.tap();
  await field.fill('hi');
  await page.locator('[data-composer-plus]').tap();
  await page.locator('[data-composer-menu] [data-emoji]').tap();
  await expect(page.locator('[data-emoji-picker]')).toBeVisible();
  const hits = await page.evaluate(() => {
    const at = (sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return { sel, found: false };
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return { sel, found: true, inView: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth, onTop: !!top && el.contains(top) };
    };
    return [at('[data-emoji-picker] [data-emoji-search]'), at('[data-emoji-picker] [data-emoji-pick]'), at('[data-composer-bar] textarea'), at('[data-send]')];
  });
  for (const h of hits) expect(h, h.sel).toMatchObject({ found: true, inView: true, onTop: true });
  // The picker sits below the header, never under it.
  const clear = await page.evaluate(() => document.querySelector('section.track > .track-head')!.getBoundingClientRect().bottom <= document.querySelector('[data-emoji-picker]')!.getBoundingClientRect().top + 0.5);
  expect(clear, 'the picker is below the header').toBe(true);
  const first = await page.locator('[data-emoji-picker] [data-emoji-pick]').first().getAttribute('data-emoji-pick');
  await page.locator('[data-emoji-picker] [data-emoji-pick]').first().tap();
  await expect(field).toHaveValue(`hi${first}`);
});
