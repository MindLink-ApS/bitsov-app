import { createContext, For, type JSX, Show } from 'solid-js';
import { t } from '../i18n';
import { Sheet } from './sheet';

/** Set around the phone's pages: a part shared with the computer draws itself the phone's way. */
export const InPhone = createContext<() => boolean>(() => false);

/** One calm colour per person, from their key: the eye finds them again, and a borrowed name does not bring the colour with it. */
const HUES = [212, 158, 28, 276, 338, 188, 48, 110];
export function avatarHue(id: string): string {
  let h = 0x811c9dc5;
  for (const c of id.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return String(HUES[((h ^ (h >>> 15)) >>> 0) % HUES.length]);
}

/** A phone page's title, with the one line about the box beside it and the page's action at the far end. */
export function PhoneTitle(props: { title: string; link: JSX.Element; children?: JSX.Element }) {
  return <header class="phone-title"><h1>{props.title}</h1>{props.link}{props.children}</header>;
}

/** The bar of a page opened from another: a way back at the left, the page's name in the middle. */
export function PhoneBar(props: { title: string; route: 'settings' | 'settings-page' | 'wallet'; onBack: () => void }) {
  return <header class="phone-bar">
    <button type="button" class="phone-bar-back" data-ios-back={props.route} data-settings-close={props.route === 'settings' ? '' : undefined} aria-label={t('uiBack')} onClick={() => props.onBack()}>
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4.5 7.5 12l7.5 7.5" /></svg>
    </button>
    <h1>{props.title}</h1>
  </header>;
}

/** Rows that belong together, on one card. */
export function Group(props: { icons?: boolean; children: JSX.Element }) {
  return <div class="phone-group" classList={{ icons: props.icons }}>{props.children}</div>;
}

/** The line icons of the rows, in the tab bar's stroke. */
const ICONS = {
  code: 'M4 5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM14 5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1zM4 15a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM14 14h2.500v2.500M20 14v.1M20 17.500V20h-3M14 20v.1',
  box: 'M12 3.500l8 4v9l-8 4-8-4v-9zM4 7.500l8 4 8-4M12 11.500v9',
  limits: 'M4.5 17a8.5 8.5 0 1 1 15 0M12 13.500l3.5-4',
  bell: 'M6.5 16.500V11a5.5 5.5 0 0 1 11 0v5.500l1.5 1.500H5zM10.3 20.500h3.4',
  lock: 'M7.7 10.500h8.600a2.2 2.2 0 0 1 2.2 2.200v5.100a2.2 2.2 0 0 1-2.2 2.200H7.700a2.2 2.2 0 0 1-2.2-2.200v-5.100a2.2 2.2 0 0 1 2.2-2.200zM8.5 10.500V8a3.5 3.5 0 0 1 7 0v2.5',
  globe: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0zM3.5 12h17M12 3.500c5 5 5 12 0 17M12 3.500c-5 5-5 12 0 17',
  look: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0z',
  phone: 'M9.5 3h5a2.5 2.5 0 0 1 2.5 2.5v13a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 18.5v-13A2.5 2.5 0 0 1 9.5 3zM11 18h2',
  device: 'M5.3 5h13.4a1.8 1.8 0 0 1 1.8 1.8v7.9a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8V6.8A1.8 1.8 0 0 1 5.3 5zM9 20h6',
  add: 'M12 5v14M5 12h14',
  help: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0zM9.7 9.500a2.4 2.4 0 1 1 3.4 2.200c-.8.4-1.1.9-1.1 1.700M12 16.400v.1',
} as const;
export type RowIcon = keyof typeof ICONS;

export function RowGlyph(props: { icon: RowIcon }) {
  return <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d={ICONS[props.icon]} /><Show when={props.icon === 'look'}><path d="M12 3.500v17a8.5 8.5 0 0 0 0-17z" fill="currentColor" /></Show></svg>;
}

/** One row that opens a page: what it is, what it is now, and a chevron. */
export function Row(props: { name: string; icon?: RowIcon; label: string; small?: string | null; value?: string | null; onOpen: () => void }) {
  return <button type="button" class="phone-row" data-you-row={props.name} onClick={() => props.onOpen()}>
    <Show when={props.icon}>{(i) => <RowGlyph icon={i()} />}</Show>
    <span class="phone-row-words">
      <span class="phone-row-label">{props.label}<Show when={props.small}><small>{props.small}</small></Show></span>
      <Show when={props.value}><span class="phone-row-value">{props.value}</span></Show>
    </span>
    <i class="phone-chevron" aria-hidden="true" />
  </button>;
}

/** A row that only says something: nothing opens, so no chevron and nothing to press. */
export function Fact(props: { name: string; icon?: RowIcon; label: string; value?: string | null }) {
  return <div class="phone-row says" data-box-row={props.name}>
    <Show when={props.icon}>{(i) => <RowGlyph icon={i()} />}</Show>
    <span class="phone-row-words">
      <span class="phone-row-label">{props.label}</span>
      <Show when={props.value}><span class="phone-row-value">{props.value}</span></Show>
    </span>
  </div>;
}

/** One choice out of a few, as rows with a tick. */
export function Choices<T extends string>(props: { label: string; options: { id: T; label: string }[]; value: T; onPick: (id: T) => void; data: string }) {
  return <div class="phone-group" role="radiogroup" aria-label={props.label}>
    {props.options.map((o) => <button type="button" class="phone-row" role="radio" aria-checked={props.value === o.id} {...{ [`data-${props.data}`]: o.id }} onClick={() => props.onPick(o.id)}>
      <span class="phone-row-label">{o.label}</span>
      <Show when={props.value === o.id}><svg class="phone-tick" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 12.500l4.5 4.500L19 7.5" /></svg></Show>
    </button>)}
  </div>;
}

/** What there is to know of one thing, in a sheet: its words, then a line for each fact the app holds. */
export function FactsSheet(props: { title: string; text?: string | null; facts: { name: string; value: string; exact?: string | null; data?: string }[]; note?: string | null; onClose: () => void }) {
  return <Sheet title={props.title} onClose={props.onClose}>
    <Show when={props.text}><p class="facts-text">{props.text}</p></Show>
    <dl class="fact-list" data-facts>
      <For each={props.facts}>{(f) => <div data-fact={f.data}><dt>{f.name}</dt><dd>{f.value}<Show when={f.exact}><small>{f.exact}</small></Show></dd></div>}</For>
    </dl>
    <Show when={props.note}><p class="hint" data-facts-note>{props.note}</p></Show>
  </Sheet>;
}
