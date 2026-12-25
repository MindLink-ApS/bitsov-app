import { createMemo, createSignal, For, type Component, type JSX, Show } from 'solid-js';
import { t } from '../i18n';
import { ASSISTANTS, type AssistantId } from './assistants';
import { DelayedSkeletonRows } from './DelayedSpinner';
import { clock, dayWord } from './format';
import { isPersonMuted } from './mutedPeople';
import { petnameOf, petnameTakenByOther, savedPeople, setPetname } from './petnames';
import { BoxSilent, createPhoneLink, PhoneLinkLine } from './phoneLink';
import { PhoneTabs } from './PhoneShell';
import { BrokenRow, StoredBroken, StoredWallet } from './PhoneWallet';
import { lastSeen as keptFigure, lastSeenBox, lastSeenHere } from './walletSeen';
import { Sheet } from './sheet';
import { avatarHue, PhoneTitle } from './phoneParts';
import { shownSelfName, selfNameClash } from './selfName';
import { SoftError } from './SoftError';
import { isStarterHub } from './starterHub';
import { claimedName, peerAvatarName, peerName, strangerName, trackKey, type Pill, type Unread } from './state';
import { initials } from './trackPreview';
import type { LocalRoom } from './room';
import type { Peer, TrackRef } from './types';

/** Today: the time; earlier: the day. */
export function chatTime(at: number, now = Date.now()): string {
  if (new Date(at).toDateString() === new Date(now).toDateString()) return clock(at);
  const day = dayWord(at, now);
  return day.charAt(0).toLocaleUpperCase() + day.slice(1);
}

type Line = { text: string; at: number };
type Row = {
  track: TrackRef;
  name: string;
  /** The person chose the name; the owner has not saved one. Written "~name", spoken in full. */
  self?: boolean;
  avatar: string;
  /** Said instead of the newest line: a hidden name that looks like one the owner uses. */
  warn?: string;
  muted?: boolean;
  /** Undefined while the newest line has not been read yet. */
  last: Line | null | undefined;
  unread: number;
};

function ChatRow(props: { row: Row; open?: boolean; onOpen: (t: TrackRef) => void }) {
  const r = () => props.row;
  return <button type="button" class="chat-row" data-track={trackKey(r().track)} aria-current={props.open ? 'true' : undefined} onClick={() => props.onOpen(r().track)}>
    <span class="chat-avatar" style={{ '--hue': avatarHue('id' in r().track ? (r().track as { id: string }).id : '') }} aria-hidden="true" data-track-avatar>{initials(r().avatar)}</span>
    <span class="chat-text">
      <span class="chat-line">
        <Show when={r().self} fallback={<span class="name">{r().name}</span>}>
          <span class="name" aria-hidden="true" data-track-self-name>~{r().name}</span>
          <span class="sr-only">{t('phoneSelfNamedSpoken', r().name)}</span>
        </Show>
        <Show when={r().muted}><svg class="chat-muted" viewBox="0 0 24 24" width="16" height="16" role="img" aria-label={t('caMutedPerson')} data-track-muted fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9a6 6 0 0 1 9.5-4.9M18 9.5c0 5 2 6.5 2 6.5H9M4 16s2-1.5 2-7M10 20h4M4 4l16 16" /></svg></Show>
        <Show when={r().last}>{(l) => <time class="chat-time" classList={{ unread: r().unread > 0 }} dateTime={new Date(l().at).toISOString()} data-track-last-time>{chatTime(l().at)}</time>}</Show>
      </span>
      <Show when={r().warn || r().last || r().unread > 0}>
        <span class="chat-line">
          <Show when={r().warn} fallback={<span class="chat-last" data-track-last>{r().last?.text}</span>}>
            <span class="chat-warn" data-track-claimed>{r().warn}</span>
          </Show>
          <Show when={r().unread > 0}><span class="badge" aria-label={t('uiNew', r().unread)}>{r().unread}</span></Show>
        </span>
      </Show>
    </span>
  </button>;
}

/** The phone's first page: the chats, newest first, then the people without one. One scroll for all of it. */
export function PhoneChats(props: {
  hidden?: boolean;
  behind: boolean;
  listRef?: (el: HTMLElement) => void;
  link: JSX.Element;
  /** Something that must be settled first (a call that was not closed): the first thing on the page. */
  first?: JSX.Element;
  peers: Peer[];
  peersPending?: boolean;
  peersError?: string;
  onReconnect?: () => Promise<void>;
  boundRooms: LocalRoom[];
  boundName: (id: string) => string;
  /** The box can hold rooms. */
  nodeRooms: boolean;
  onNewRoom: () => void;
  /** First contacts admitted by payment this session: not contacts, and not added. */
  knocks: string[];
  DoorAdd: Component<{ id: string }>;
  unread: Unread;
  /** The newest text line: null when there is none, undefined while it has not been read. */
  lastOf: (key: string) => Line | null | undefined;
  /** The chat that is open, if any. */
  openKey: string | null;
  onOpen: (t: TrackRef) => void;
  sample: boolean;
  /** A new chat can be begun here. */
  begins?: boolean;
}) {
  const row = (track: TrackRef, rest: Omit<Row, 'track' | 'last' | 'unread'>): Row =>
    ({ track, ...rest, last: props.lastOf(trackKey(track)), unread: props.unread[trackKey(track)] ?? 0 });
  const person = (p: Peer): Row => {
    const track: TrackRef = { kind: 'peer', id: p.node_id.toLowerCase() };
    const muted = isPersonMuted(track.id);
    // The starter hub is known by its configured id, never by its label.
    if (isStarterHub(p) && !petnameOf(p.node_id)) return row(track, { name: t('contactStarterHub'), avatar: t('contactStarterHub'), muted });
    const self = shownSelfName(p.node_id, p.label);
    return row(track, {
      name: self ?? peerName(p, p.node_id), self: self !== null, avatar: peerAvatarName(p, p.node_id), muted,
      warn: !petnameOf(p.node_id) && selfNameClash(p.node_id, p.label) ? t('contactSelfNameHidden') : undefined,
    });
  };
  const rows = () => [
    ...props.peers.map(person),
    ...props.boundRooms.map((r) => { const name = props.boundName(r.id); return row({ kind: 'bound', id: r.id }, { name, avatar: name }); }),
  ];
  // A chat whose newest line is still being read keeps its place here: it must not jump up when the line comes.
  const isChat = (r: Row) => r.last !== null || r.unread > 0 || r.track.kind === 'bound';
  const chats = () => rows().filter(isChat).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  const others = () => rows().filter((r) => !isChat(r));
  const start = () => props.onOpen({ kind: 'new' });
  // Rows are made anew when anything changes: keyed by chat, so a row (and the finger on it) stays.
  const list = (of: () => Row[]) => {
    const byKey = createMemo(() => new Map(of().map((r) => [trackKey(r.track), r])));
    return <For each={[...byKey().keys()]}>{(key) => <Show when={byKey().get(key)}>{(r) => <ChatRow row={r()} open={props.openKey === key} onOpen={props.onOpen} />}</Show>}</For>;
  };
  return <nav class="phone-chat-list" hidden={props.hidden} ref={props.listRef} tabindex={-1} data-phone-list aria-label={t('phoneChats')} inert={props.behind}>
    <PhoneTitle title={t('phoneChats')} link={props.link}>
      <Show when={props.begins !== false}><button type="button" class="phone-new" data-track="new" aria-label={t('phoneNewChat')} onClick={start}>
        <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </button></Show>
    </PhoneTitle>
    {props.first}
    <Show when={props.peersError}>
      <SoftError message={props.peersError!} summary={t('caCouldNotLoadContacts')} onReconnect={props.onReconnect} />
    </Show>
    <Show when={props.peers.length === 0 && !props.peersError}>
      <Show when={!props.peersPending} fallback={<DelayedSkeletonRows />}>
        <div class="phone-empty" data-phone-empty>
          <p>{t('uiNoContactsYet')}</p>
          <button type="button" class="primary" data-track="add" onClick={start}>{t('railAddFromCard')}</button>
        </div>
      </Show>
    </Show>
    <div class="chat-group" data-phone-chats>{list(chats)}</div>
    <Show when={props.knocks.length > 0}>
      <div class="chat-group" data-door-group>
        <h2>{t('uiAtYourDoor')}</h2>
        <For each={props.knocks}>{(id) => <div class="door-row" data-door-row={id}>
          <ChatRow row={row({ kind: 'peer', id }, { name: strangerName(id), avatar: strangerName(id) })} onOpen={props.onOpen} />
          <props.DoorAdd id={id} />
        </div>}</For>
      </div>
    </Show>
    <Show when={others().length > 0}>
      <div class="chat-group" data-phone-people><h2>{t('uiContacts')}</h2>{list(others)}</div>
    </Show>
    <Show when={props.nodeRooms}><button type="button" class="phone-more-row" data-room-new onClick={() => props.onNewRoom()}>{t('uiNewRoom')}</button></Show>
    <Show when={props.sample}><span class="mode-tag" data-sample>{t('uiSampleDataNoNode')}</span></Show>
  </nav>;
}

/**
 * Chats when the app starts and the box is away: the people this phone has names for, and the one line by the
 * title. The shell itself stays closed until the box has answered and been recognised, so nothing is read, sent
 * or claimed here; a press says where the messages are.
 */
export function StoredChats(props: { box?: string | null; lastSeen?: number | null; retryAfterSecs?: number | null; onRetry: () => void | Promise<void>; onChangeBox: () => void }) {
  const [asked, setAsked] = createSignal(false);
  const pill: Pill = { tone: 'warn', text: '', live: false, stuck: true };
  const state = createPhoneLink({ shown: () => true, pill: () => pill, answering: () => false, paused: () => false, paired: () => true });
  const people = (): Peer[] => savedPeople().map((p) => ({ node_id: p.id, addr: '', label: null, connected: false, fingerprint: p.id.slice(0, 8) }));
  const ask = () => setAsked(true);
  // The host names the box only once it has answered. Until then: the figure of the box this phone last read one from.
  const seen = () => (props.box ? keptFigure(props.box) : lastSeenHere());
  /** The page about a box that has stopped: this is the day it is for. */
  const [broken, setBroken] = createSignal(false);
  const [picked, setTab] = createSignal<'chats' | 'wallet'>('chats');
  const tab = () => (seen() ? picked() : 'chats');
  const line = () => <PhoneLinkLine state={state()} pill={pill} cause="" lastSeen={props.lastSeen} retryAfterSecs={props.retryAfterSecs} onRetry={props.onRetry} onChangeBox={props.onChangeBox} />;
  return <div class="cc" data-phone-shell="true" data-phone-stored>
    <Show when={broken()}><StoredBroken onBack={() => setBroken(false)} /></Show>
    <Show when={!broken() && tab() === 'wallet' ? seen() : null}>{(s) => <StoredWallet seen={s()} box={props.box ?? lastSeenBox()} link={line()} onBroken={() => setBroken(true)} />}</Show>
    <Show when={!broken() && tab() === 'chats'}>
    <PhoneChats behind={false} link={line()}
      peers={people()} boundRooms={[]} boundName={() => ''} nodeRooms={false} onNewRoom={ask} knocks={[]} DoorAdd={() => null} unread={{}} lastOf={() => null}
      openKey={null} onOpen={ask} sample={false} begins={false} />
    </Show>
    <PhoneTabs selected={tab()} calls={false} behind={broken()} onSelect={(to) => { if (to === 'chats' || (to === 'wallet' && seen())) setTab(to); else ask(); }} />
    <Show when={asked()}>
      <Sheet title={t(state() === 'silent' ? 'uiNodeNotAnswering' : 'phoneLinkConnecting')} onClose={() => setAsked(false)}>
        <p>{t('storedChatsWait')}</p>
        <BoxSilent lastSeen={props.lastSeen} retryAfterSecs={props.retryAfterSecs} onRetry={props.onRetry} onChangeBox={props.onChangeBox} />
        <BrokenRow onOpen={() => { setAsked(false); setBroken(true); }} />
      </Sheet>
    </Show>
  </div>;
}

/** Helpers and public pages, folded under the owner's own page: later things, never between the chats. */
export function PhoneAdvanced(props: { onOpen: (t: TrackRef) => void }) {
  const row = (track: TrackRef, name: string, note: string) =>
    <button type="button" class="phone-more-row" data-track={trackKey(track)} onClick={() => props.onOpen(track)}><span class="name">{name}</span><span class="meta">{note}</span></button>;
  return <Show when={import.meta.env.VITE_RAIL_ADVANCED !== 'off' && import.meta.env.VITE_RAIL_ADVANCED !== '0'}>
    <details class="rail-advanced" data-rail-advanced>
      <summary>{t('railAdvanced')}</summary>
      <div data-assistants>
        <For each={Object.entries(ASSISTANTS) as [AssistantId, { name: string }][]}>{([id, a]) => row({ kind: 'assistant', id }, a.name, t('railViewOnly'))}</For>
        {row({ kind: 'ai' }, t('railAskYourBox'), t('railOnYourBox'))}
      </div>
      {row({ kind: 'porch' }, t('railPublicPages'), t('railMayCost'))}
    </details>
  </Show>;
}

/** At the top of a chat with someone without a name of yours: who they say they are, and one press to keep that name. */
export function PhoneIntro(props: { peer: Peer; onName: () => void }) {
  const claimed = () => claimedName(props.peer);
  const taken = () => { const c = claimed(); return c !== null && (petnameTakenByOther(props.peer.node_id, c) || !!selfNameClash(props.peer.node_id, props.peer.label)); };
  return <div class="phone-intro" data-add-name>
    <span class="chat-avatar" style={{ '--hue': avatarHue(props.peer.node_id) }} aria-hidden="true">{initials(claimed() ?? peerName(props.peer, props.peer.node_id))}</span>
    <Show when={claimed()} fallback={<p>{t('contactNoName')}</p>}>{(c) => <p data-claimed-name>{t('personNamedThemselves', c())}</p>}</Show>
    <Show when={taken()}><p class="phone-intro-clash" role="note" data-claimed-clash>{t('contactNameClash')}</p></Show>
    {/* A name someone else already has is never taken over by a press: it opens the place to write one. */}
    <Show when={claimed() !== null && !taken()} fallback={<button type="button" class="phone-pill" data-add-name-open onClick={() => props.onName()}>{t('contactAddName')}</button>}>
      <button type="button" class="phone-pill" data-use-claimed onClick={() => setPetname(props.peer.node_id, claimed()!)}>{t('personSaveName')}</button>
    </Show>
  </div>;
}
