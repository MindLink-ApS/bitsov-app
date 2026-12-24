import { defineConfig } from '@playwright/test';
import { onlyN4Flag } from './playwright.n4-env';

// One server/browser install for every WebKit suite on main. Keyboard coverage
// (including legacy fallback) lives in dynamic-type.spec.ts. The phone-shell
// spec runs as its own project against its own server, exactly as in
// playwright.phone-shell.config.ts (handset identity, starter scene on, the
// default call profile), so the other specs keep their server unchanged.
// Specs that place a call load tests/fixtures/fake-media-init.js: Linux WebKit
// has no microphone, and a refused one ends the call before its card shows.
const port = 1423;
const phonePort = 1445;
const handset = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
export default defineConfig({
  testDir: 'tests/a11y',
  // One spec per line, sorted, so that two branches adding a spec do not collide.
  testMatch: [
    'call-confirm-sheet.spec.ts',
    'call-panel-composer.spec.ts',
    'call-self-tile.spec.ts',
    'call-sheet.spec.ts',
    'chain-warnings.spec.ts',
    'contact-panel-modal.spec.ts',
    'dynamic-type.spec.ts',
    'emoji-keyboard.spec.ts',
    'emoji-search-enter.spec.ts',
    'inputs.spec.ts',
    'meeting.spec.ts',
    'money-notice-desktop.spec.ts',
    'pay-confirm-visible.spec.ts',
    'payment-cards.spec.ts',
    'phone-chats.spec.ts',
    'phone-landscape.spec.ts',
    'phone-room.spec.ts',
    'phone-send-and-get.spec.ts',
    'phone-wallet-moves.spec.ts',
    'phone-wallet.spec.ts',
    'photo-fit.spec.ts',
    'rail-labels.spec.ts',
    'safe-areas*.spec.ts',
    'setup-words.spec.ts',
    'tablet-layout.spec.ts',
    'test-money.spec.ts',
    'thread-read.spec.ts',
    'unknown-payment-card.spec.ts',
  ],
  projects: [
    { name: 'webkit' },
    {
      name: 'phone-shell',
      testMatch: 'phone-shell.spec.ts',
      timeout: 30_000,
      use: { userAgent: handset, baseURL: `http://127.0.0.1:${phonePort}` },
    },
  ],
  forbidOnly: !!process.env.CI,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: 'line',
  outputDir: 'test-results/webkit',
  use: {
    browserName: 'webkit',
    headless: true,
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    contextOptions: { reducedMotion: 'reduce' },
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'npm run dev -- --host 127.0.0.1',
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: false,
      // These a11y specs exercise the pre-M6 app-to-app call UI (video, meetings),
      // which M6 builds hide; run the dev server in the kept lab profile.
      env: { BITSOV_VITE_PORT: String(port), VITE_CALL_MEDIA: 'webrtc' },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1',
      url: `http://127.0.0.1:${phonePort}`,
      reuseExistingServer: false,
      env: { BITSOV_VITE_PORT: String(phonePort), ...onlyN4Flag('VITE_STARTER_BALANCE') },
    },
  ],
});
