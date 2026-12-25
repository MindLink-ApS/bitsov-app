import { createEffect, createSignal, For, Show, type JSX } from 'solid-js';
import { language, languagePref, setLanguagePref, t, type CopyKey, type LanguagePref } from '../i18n';
import { PhoneAdvanced } from './PhoneChats';
import { isIpad } from '../platform';
import { createDeviceRows } from './DeviceList';
import { avatarHue, Choices, Fact, Group, PhoneTitle, Row, RowGlyph } from './phoneParts';
import { denom, setDenom, setThemePref, themePref, type Denom, type ThemePref } from './prefs';
import { initials } from './trackPreview';
import { BoxSilent, type PhoneLink } from './phoneLink';
import { Sheet } from './sheet';
import { SoftError } from './SoftError';
import { usePairingActivity } from '../pairingActivity';
import type { TrackRef } from './types';

/** The pages behind You on a phone, each opened from a row and closed by its own way back. */
export type YouPage = 'frontdoor' | 'node' | 'budget' | 'sound' | 'privacy' | 'language' | 'look' | 'help' | 'devices' | 'change' | 'technical' | 'body' | 'wallet' | 'general';
const TITLES: Record<YouPage, CopyKey> = {
  frontdoor: 'youCode', node: 'youBox', budget: 'youLimits', sound: 'youSound', privacy: 'youPrivacy', language: 'language', look: 'youLook', help: 'helpTitle',
  devices: 'youAddDevice', change: 'youChangeBox', technical: 'phoneTechnical', body: 'uiBody', wallet: 'uiWallet', general: 'uiGeneral',
};
export const youTitle = (page: YouPage): string => t(TITLES[page]);
/** The page a page was opened from; null for one opened from You itself. */
export const youParent = (page: YouPage): YouPage | null =>
  page === 'devices' || page === 'change' || page === 'technical' ? 'node' : page === 'body' || page === 'wallet' ? 'technical' : null;

const THEMES: { id: ThemePref; key: CopyKey }[] = [{ id: 'system', key: 'uiSystem' }, { id: 'light', key: 'uiLight' }, { id: 'dark', key: 'uiDark' }];

/** You: one list. A row says what it opens and, where it is known, what it is now. */
export function PhoneYou(props: {
  link: JSX.Element;
  state: PhoneLink;
  id: string;
  /** The owner's own public name, once read. */
  name: string | null;
  approvals: number;
  /** Message notifications: on, off, or not known. */
  sound: boolean | null;
  open: (page: YouPage) => void;
  onOpen: (track: TrackRef) => void;
}) {
  return <>
    <PhoneTitle title={t('uiYou')} link={props.link} />
    <Group>
      <button type="button" class="phone-row you-me" data-you-row="code" onClick={() => props.open('frontdoor')}>
        <span class="chat-avatar" style={{ '--hue': avatarHue(props.id) }} aria-hidden="true">{initials(props.name ?? t('uiYou'))}</span>
        <span class="phone-row-label"><b>{props.name ?? t('youCode')}</b><small>{t('youCodeHint')}</small></span>
        <RowGlyph icon="code" />
        <i class="phone-chevron" aria-hidden="true" />
      </button>
    </Group>
    <Show when={props.approvals > 0}>
      <Group><Row name="approvals" label={t('uiApprovalsWaiting')} value={String(props.approvals)} onOpen={() => props.open('node')} /></Group>
    </Show>
    <Group icons>
      {/* The state is said once: beside the title while the box is away, here while it answers. */}
      <Row name="box" icon="box" label={t('youBox')} value={props.state === null ? t('youBoxAnswers') : null} onOpen={() => props.open('node')} />
      <Row name="limits" icon="limits" label={t('youLimits')} onOpen={() => props.open('budget')} />
    </Group>
    <Group icons>
      <Row name="sound" icon="bell" label={t('youSound')} value={props.sound === null ? null : t(props.sound ? 'youOn' : 'youOff')} onOpen={() => props.open('sound')} />
      <Row name="privacy" icon="lock" label={t('youPrivacy')} onOpen={() => props.open('privacy')} />
      <Row name="language" icon="globe" label={t('language')} value={language() === 'da' ? 'Dansk' : 'English'} onOpen={() => props.open('language')} />
      <Row name="look" icon="look" label={t('youLook')} value={t(THEMES.find((x) => x.id === themePref())!.key)} onOpen={() => props.open('look')} />
    </Group>
    <Group icons><Row name="help" icon="help" label={t('helpTitle')} onOpen={() => props.open('help')} /></Group>
    <PhoneAdvanced onOpen={props.onOpen} />
  </>;
}

export function LanguagePage() {
  return <Choices<LanguagePref> data="language" label={t('language')} value={languagePref()} onPick={setLanguagePref}
    options={[{ id: 'system', label: t('uiSystem') }, { id: 'da', label: 'Dansk' }, { id: 'en', label: 'English' }]} />;
}

export function LookPage() {
  return <>
    <Choices<ThemePref> data="theme-option" label={t('uiTheme')} value={themePref()} onPick={setThemePref} options={THEMES.map((x) => ({ id: x.id, label: t(x.key) }))} />
    <h2 class="phone-heading">{t('uiAmounts')}</h2>
    <Choices<Denom> data="denom-option" label={t('uiDenomination')} value={denom()} onPick={setDenom} options={[{ id: 'sats', label: t('uiSats') }, { id: 'btc', label: t('uiBTC') }]} />
    <p class="phone-note">{t('uiBalancesAndCostsUseThisUnitEverywhereYour')}</p>
  </>;
}

/** The box: its name and state, the devices that use it, and the two things to do about it. */
export function BoxPage(props: {
  /** The name on the box's own link, if it has one. */
  hostedBy: string | null;
  state: PhoneLink;
  /** The box's state in its own words, where it answers but holds something back. */
  stateText: string;
  devices: Parameters<typeof createDeviceRows>[0];
  silent: { lastSeen?: number | null; retryAfterSecs?: number | null; onRetry: () => void | Promise<void> };
  open: (page: YouPage) => void;
}) {
  const [why, setWhy] = createSignal(false);
  createEffect(() => { if (props.state !== 'silent') setWhy(false); });
  const list = createDeviceRows(props.devices);
  const name = () => props.hostedBy?.trim() || t('youBox');
  const state = () => props.state === null ? t('youBoxAnswers') : props.state === 'silent' ? t('youBoxAway') : props.state === 'connecting' ? t('phoneLinkConnecting') : props.stateText;
  const rows = () => (list.error ? [] : list.latest?.rows ?? []);
  return <>
    <Group icons>
      <Show when={props.state === 'silent'} fallback={<Fact name="box" icon="box" label={name()} value={state()} />}>
        <Row name="silent" icon="box" label={name()} value={state()} onOpen={() => setWhy(true)} />
      </Show>
    </Group>
    <Show when={why()}>
      <Sheet title={t('uiNodeNotAnswering')} onClose={() => setWhy(false)}><BoxSilent {...props.silent} /></Sheet>
    </Show>
    <h2 class="phone-heading">{t('uiDevices')}</h2>
    <Group icons>
      <For each={rows()}>{(d) => <Fact name={d.this_device ? 'this-device' : 'device'} icon={d.this_device ? 'phone' : 'device'}
        label={d.this_device ? t(isIpad() ? 'youThisIpad' : 'youThisPhone') : d.name.trim() || t('devNoName')} />}</For>
      <Row name="devices" icon="add" label={t('youAddDevice')} onOpen={() => props.open('devices')} />
    </Group>
    <Show when={list.error || list.latest?.all === false}><p class="phone-note" role="status" data-device-read-error>{t('devReadError')}</p></Show>
    <Group>
      <Row name="change" label={t('youChangeBox')} onOpen={() => props.open('change')} />
      <Row name="technical" label={t('phoneTechnical')} onOpen={() => props.open('technical')} />
    </Group>
  </>;
}

/** What else the box can tell, behind its technical page. */
export function TechnicalRows(props: { open: (page: YouPage) => void }) {
  return <Group>
    <Row name="body" label={t('uiBody')} onOpen={() => props.open('body')} />
    <Row name="wallet" label={t('uiWallet')} onOpen={() => props.open('wallet')} />
  </Group>;
}

/** The phone forgets the way to its box. It asks first, and says that the money stays on the box. */
export function RemoveBox(props: { onRemove: () => Promise<void>; openPayment?: boolean }) {
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  usePairingActivity(busy);
  const close = () => { if (!busy()) setAsking(false); };
  const remove = async () => {
    if (busy() || done()) return;
    setBusy(true); setError(null);
    try { await props.onRemove(); setDone(true); setAsking(false); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <>
    <Show when={!done()} fallback={<p class="phone-note" role="status" data-remove-box-done>{t('removeBoxDone')}</p>}>
      <Group><Row name="remove" label={t('removeBox')} onOpen={() => { setError(null); setAsking(true); }} /></Group>
    </Show>
    <Show when={asking()}>
      <Sheet title={t('removeBoxAsks')} onClose={close}>
        <p>{t('removeBoxMoneyStays')}</p>
        <Show when={props.openPayment}><p data-remove-box-open-payment>{t('obSwitchOpenPayment')}</p></Show>
        <Show when={error()}>{(e) => <SoftError message={e()} />}</Show>
        <button type="button" class="phone-wide" data-remove-box-keep disabled={busy()} onClick={close}>{t('removeBoxKeep')}</button>
        <button type="button" class="phone-wide quiet" data-remove-box-yes disabled={busy()} onClick={() => void remove()}>{t(busy() ? 'obForgettingLink' : 'removeBoxYes')}</button>
      </Sheet>
    </Show>
  </>;
}
