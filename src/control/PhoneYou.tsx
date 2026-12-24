import { Show, type JSX } from 'solid-js';
import { language, languagePref, setLanguagePref, t, type CopyKey, type LanguagePref } from '../i18n';
import { PhoneAdvanced } from './PhoneChats';
import { avatarHue, Choices, Group, PhoneTitle, Row, RowGlyph } from './phoneParts';
import { denom, setDenom, setThemePref, themePref, type Denom, type ThemePref } from './prefs';
import { initials } from './trackPreview';
import type { PhoneLink } from './phoneLink';
import type { TrackRef } from './types';

/** The pages behind You on a phone, each opened from a row and closed by its own way back. */
export type YouPage = 'frontdoor' | 'node' | 'budget' | 'sound' | 'privacy' | 'language' | 'look' | 'help' | 'devices' | 'body' | 'wallet' | 'general';
const TITLES: Record<YouPage, CopyKey> = {
  frontdoor: 'youCode', node: 'youBox', budget: 'youLimits', sound: 'youSound', privacy: 'youPrivacy', language: 'language', look: 'youLook', help: 'helpTitle',
  devices: 'uiDevices', body: 'uiBody', wallet: 'uiWallet', general: 'uiGeneral',
};
export const youTitle = (page: YouPage): string => t(TITLES[page]);
/** Pages opened from the box's page lead back to it; every other page leads back to You. */
export const underBox = (page: YouPage): boolean => page === 'devices' || page === 'body' || page === 'wallet';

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

/** What else belongs to the box, on its page. */
export function BoxRows(props: { open: (page: YouPage) => void }) {
  return <Group>
    <Row name="devices" label={t('uiDevices')} onOpen={() => props.open('devices')} />
    <Row name="body" label={t('uiBody')} onOpen={() => props.open('body')} />
    <Row name="wallet" label={t('uiWallet')} onOpen={() => props.open('wallet')} />
  </Group>;
}
