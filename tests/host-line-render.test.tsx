import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref, t } from '../src/i18n';
import { hostPart } from '../src/textMark';
import { asActionError } from '../src/control/state';
import { softenError } from '../src/control/userFacing';
import { CallRepairs } from '../src/control/CallRepairs';

const RAW = 'Your box has a mood today and will think about it.';
const GENERAL_DA = 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.';
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); });

describe('a line with the host\'s words in a hole is only shown softened', () => {
  it('it cannot be rendered as it is (a type error), only through softenError', () => {
    setLanguagePref('da');
    const line = t('caCouldnTRepairTheCall', hostPart(RAW));
    // @ts-expect-error A HostLine is no JSX child: it is shown through SoftLine / softenError.
    const bare = <p>{line}</p>;
    expect(bare).toBeTruthy();
    // @ts-expect-error Nor is it a string.
    const asString: string = line;
    expect(asString).toBeTruthy();
    expect(softenError(line)).toEqual({ summary: GENERAL_DA, detail: line.text });
  });
  it('a call repair that failed with the box\'s English, in Danish: the general line, the words under Details', async () => {
    setLanguagePref('da');
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const source = {
      opList: async () => ({ unresolved_calls: [{ index_id: 'idx-0123456789ab', acknowledged: false, hangup_cap_msat: null }] }),
      opRepairCallIndex: async () => { throw asActionError({ code: 'node', message: RAW }); },
      opEndCall: async () => { throw new Error('not reached'); },
    };
    dispose = render(() => <CallRepairs source={source as never} refreshKey={null} blocked={false} onEnded={() => {}} />, mount);
    await vi.waitFor(() => expect(mount.querySelector('[data-call-repair]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-call-repair]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-call-repair-result]')).not.toBeNull());
    expect(mount.querySelector('[data-call-repair-result]')!.textContent).toBe(GENERAL_DA);
    expect(mount.querySelector('[data-soft-detail="call-repair"]')?.textContent).toContain(RAW);
  });
});

describe('softenError: money, then untranslated on a Danish screen, then the split', () => {
  it('an English host line that ends in the node\'s text, in Danish: the general line, not the English lead', () => {
    setLanguagePref('da');
    const m = 'Quote unavailable: connection refused';
    expect(softenError(m)).toEqual({ summary: GENERAL_DA, detail: m });
  });
  it('an English money line that ends in the node\'s text, in Danish: the general money line', () => {
    setLanguagePref('da');
    const m = 'Not sent - nothing was paid. their node is offline';
    expect(softenError(m)).toEqual({ summary: 'Boksen svarede noget, appen ikke kan oversætte. Tjek beskeden, før du prøver igen.', detail: m, money: true });
  });
  it('the same lines through the host entry: the Danish line, the node\'s text under Details', () => {
    setLanguagePref('da');
    expect(softenError(asActionError({ code: 'node', message: 'Quote unavailable: connection refused' }).message))
      .toEqual({ summary: 'Prisen er ikke tilgængelig.', detail: 'connection refused' });
    expect(softenError(asActionError({ code: 'node', message: 'Not sent - nothing was paid. their node is offline' }).message))
      .toEqual({ summary: 'Ikke sendt – intet blev betalt.', detail: 'their node is offline', money: true });
  });
  it('in English the split is unchanged', () => {
    expect(softenError('Quote unavailable: connection refused')).toEqual({ summary: 'Quote unavailable.', detail: 'connection refused' });
  });
});
