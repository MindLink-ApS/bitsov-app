import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { PhoneOnboarding, type PhoneOnboardingProps } from '../src/onboarding/PhoneOnboarding';
import { phoneCopy } from '../src/onboarding/phoneCopy';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';

// A freshly paired phone can read, but cannot send at all, not even a free
// message: the box takes spending authority on both message routes before it
// looks at any price (node test `fresh_paired_phone_cannot_send_even_a_free_message`).
// So pairing ends by saying so, once, on the done screen.

const EN = 'This phone is paired. It can read your messages now. To send or pay from it, approve spending on the computer next to your box first. Until then, nothing can be paid from this phone.';
const DA = 'Denne telefon er parret. Den kan læse dine beskeder nu. For at sende eller betale fra den skal du først godkende forbrug på computeren ved siden af din boks. Indtil da kan der ikke betales noget fra denne telefon.';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); });
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name);
const truth = () => [...document.querySelectorAll('[data-phone-paired-truth]')];

function mount(extra: Partial<PhoneOnboardingProps> = {}) {
  const join = vi.fn().mockResolvedValueOnce({ state: 'idle', second_device: true }).mockResolvedValue({ state: 'done' });
  const props: PhoneOnboardingProps = {
    status: () => ({ ready: true, node_id: 'box', error: null }), pairing: () => ({ ...INITIAL_PAIRING, remote: true, state: 'paired' }),
    device: () => ({ available: true, delegation_supported: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }),
    locale: 'en', scan: vi.fn().mockResolvedValue('bitsov://pair/synthetic'),
    preview: vi.fn().mockResolvedValue({ second_device: true, endpoint: 'box:443', node_id_fingerprint: 'ABCD' }),
    connect: vi.fn().mockResolvedValue({ endpoint: 'box:443', node_id_fingerprint: 'ABCD', restart_required: false }),
    retry: vi.fn().mockResolvedValue(undefined), forget: vi.fn().mockResolvedValue(undefined),
    beginJoin: vi.fn().mockResolvedValue({ state: 'waiting', words: ['alpha', 'beta', 'gamma', 'delta'], expires_at: Date.now() / 1000 + 300 }),
    join, openSettings: vi.fn().mockResolvedValue(undefined), openTailscale: vi.fn().mockResolvedValue(undefined), onDone: vi.fn(), ...extra,
  };
  dispose = render(() => <PhoneOnboarding {...props} />, document.body);
  return props;
}
const toDone = async () => {
  await tick();
  expect(document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding')).toBe('words');
  expect(truth()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1500);
  expect(document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding')).toBe('done');
};

it('the words, EN and DA, are the ones for a phone that cannot send yet', () => {
  expect(phoneCopy.en.pairedTruth).toBe(EN);
  expect(phoneCopy.da.pairedTruth).toBe(DA);
  // Not the "send free ones" variant: the box refuses even a free send until spending is approved.
  expect(phoneCopy.en.pairedTruth).not.toMatch(/free/i);
  expect(phoneCopy.da.pairedTruth).not.toMatch(/gratis/i);
});

it('shows once, on the done screen only, before Open BitSov, and is read with the heading', async () => {
  vi.useFakeTimers();
  const props = mount();
  await toDone();
  expect(truth().map(p => p.textContent)).toEqual([EN]);
  const line = truth()[0];
  const open = button('Open BitSov')!;
  expect(line.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const described = document.querySelector('h1')!.getAttribute('aria-describedby')!.split(' ');
  expect(described).toContain(line.id);
  expect(document.getElementById(described[0])?.textContent).toBe(phoneCopy.en.doneLine);
  open.click();
  expect(props.onDone).toHaveBeenCalledOnce();
});

it('in Danish', async () => {
  vi.useFakeTimers();
  mount({ locale: 'da-DK' });
  await toDone();
  expect(truth().map(p => p.textContent)).toEqual([DA]);
});

it('is not on the start screen or any error', async () => {
  mount({ status: () => ({ ready: false, node_id: null, error: null }), pairing: () => INITIAL_PAIRING });
  await tick();
  expect(truth()).toHaveLength(0);
  dispose?.(); document.body.innerHTML = '';
  mount({ status: () => ({ ready: false, node_id: null, error: null, connection_error: { kind: 'unreachable', detail: '' } }), pairing: () => INITIAL_PAIRING });
  await tick();
  expect(truth()).toHaveLength(0);
});
