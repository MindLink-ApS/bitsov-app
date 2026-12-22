import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { sendPromptReason } from '../src/control/sendPrompt';

afterEach(() => setLanguagePref('en'));

const device = readFileSync(join(__dirname, '../src-tauri/src/device.rs'), 'utf8');
/** As the Rust source writes a string literal: the narrow no-break space escaped. */
const asRust = (s: string) => s.replace(/ /g, '\\u{202f}');
const PEER = `ab12cd34${'0'.repeat(48)}ef56ab78`;

describe('the Touch ID dialog for a contact, shown on the screen before the press', () => {
  it("uses the host's own format string", () => {
    expect(device).toContain('"approve paying up to {} in total for up to 24 hours, at most {} per message, to {contact}"');
    expect(device).toContain('format!("node {}…{}", &peer[..8.min(peer.len())], &peer[peer.len().saturating_sub(8)..])');
    expect(device).toContain('"godkende at betale op til {} i alt i op til 24 timer, højst {} pr. besked, til kontakten {}…{}"');
  });

  it("matches the host's own test vectors word for word", () => {
    for (const [budget, perAct] of [[200_000, 2_000], [1_234_567_000, 1_000_001]] as const) {
      const ours = sendPromptReason(PEER.toUpperCase(), budget, perAct);
      expect(device).toContain(`"${asRust(ours)}"`);
    }
    expect(sendPromptReason(PEER, 200_000, 2_000)).toBe('approve paying up to 200 sats in total for up to 24 hours, at most 2 sats per message, to node ab12cd34…ef56ab78');
  });

  it("matches the host's Danish test vectors word for word", () => {
    for (const [budget, perAct] of [[200_000, 2_000], [1_234_567_000, 1_000_001]] as const) {
      const ours = sendPromptReason(PEER.toUpperCase(), budget, perAct, 'da');
      expect(device).toContain(`"${asRust(ours)}"`);
    }
    expect(sendPromptReason(PEER, 200_000, 2_000, 'da')).toBe('godkende at betale op til 200 sats i alt i op til 24 timer, højst 2 sats pr. besked, til kontakten ab12cd34…ef56ab78');
  });

  it("the app's envelope budget is the host's default, so the screen and the dialog name the same total", async () => {
    const { ENVELOPE_BUDGET_MSAT } = await import('../src/control/Shell');
    const host = Number(device.match(/pub const DEFAULT_BUDGET_MSAT: u64 = ([\d_]+);/)?.[1].replace(/_/g, ''));
    expect(host).toBe(ENVELOPE_BUDGET_MSAT);
  });

  it("is quoted word for word in the app's language, the one the host draws the sheet in", () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      const reason = sendPromptReason(PEER, 200_000, 5_000);
      expect(reason.startsWith(lang === 'da' ? 'godkende at betale op til 200 sats' : 'approve paying up to 200 sats')).toBe(true);
      expect(t('touchSheetAsks', reason)).toBe(lang === 'da' ? `Touch ID beder derefter om at ${reason}.` : `Touch ID will then ask to ${reason}.`);
    }
  });
});
