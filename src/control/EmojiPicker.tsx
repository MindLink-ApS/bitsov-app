/**
 * The composer's emoji picker: search (English and Danish), category tabs, recent
 * emoji first, an optional skin tone. Everything it shows ships with the app; it
 * never fetches, sends or pays anything. Picking only hands the emoji to onPick.
 */
import { composingKey } from '../composingKey';
import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import { t as tr, language, type CopyKey } from '../i18n';
import { EMOJI_CATEGORIES, emojiName, loadTone, saveTone, searchEmoji, TONE_COUNT, withTone, type EmojiCategoryId } from './emoji';

type TabId = 'recent' | EmojiCategoryId;

const TAB_LABEL: Record<TabId, CopyKey> = {
  recent: 'uiEmojiRecent',
  people: 'uiEmojiPeople',
  nature: 'uiEmojiNature',
  food: 'uiEmojiFood',
  activities: 'uiEmojiActivities',
  travel: 'uiEmojiTravel',
  objects: 'uiEmojiObjects',
  symbols: 'uiEmojiSymbols',
  flags: 'uiEmojiFlags',
};

/** Line icons drawn like the composer's own buttons. */
const TAB_ICON: Record<TabId, JSX.Element> = {
  recent: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  people: <><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" /><path d="M9 9.5v.01M15 9.5v.01" /></>,
  nature: <><path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z" /><path d="M5 19l7-7" /></>,
  food: <><path d="M6 3v5a2 2 0 0 0 4 0V3M8 10v11" /><path d="M18 21V3c-2.2 1-3.5 3.8-3.5 7.5H18" /></>,
  activities: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6c3.5 3.5 3.5 9.3 0 12.8M18.4 5.6c-3.5 3.5-3.5 9.3 0 12.8" /></>,
  travel: <><path d="M4 16v-3.5L6.2 7h11.6l2.2 5.5V16z" /><path d="M4 12.5h16M6 16v2.5M18 16v2.5" /></>,
  objects: <><path d="M9.5 17h5M10.5 20.5h3" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z" /></>,
  symbols: <><path d="M4.5 9h16M3.5 15h16M10.5 3.5 8.5 20.5M15.5 3.5l-2 17" /></>,
  flags: <><path d="M5.5 21V4" /><path d="M5.5 4.5h12l-2.5 4 2.5 4h-12" /></>,
};

/** The hand that shows the chosen skin tone on the tone button. */
const TONE_SAMPLE = '✋';

export function EmojiPicker(props: {
  ref: (el: HTMLDivElement) => void;
  recent: readonly string[];
  onPick: (emoji: string, from: 'recent' | 'grid') => void;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const [query, setQuery] = createSignal('');
  const [tone, setTone] = createSignal(loadTone());
  const [toneOpen, setToneOpen] = createSignal(false);
  const [active, setActive] = createSignal<TabId>(props.recent.length > 0 ? 'recent' : 'people');
  let scroller: HTMLDivElement | undefined;

  const results = createMemo(() => searchEmoji(query()));
  const searching = () => query().trim().length > 0;
  const tabs = (): TabId[] => [...(props.recent.length > 0 ? ['recent' as const] : []), ...EMOJI_CATEGORIES.map((c) => c.id)];
  const label = (e: string) => emojiName(e, language());

  const jump = (id: TabId) => {
    const section = scroller?.querySelector<HTMLElement>(`[data-emoji-section="${id}"]`);
    if (!scroller || !section) return;
    scroller.scrollTop = id === 'recent' ? 0 : section.offsetTop - scroller.offsetTop;
    setActive(id);
  };
  // The tab of the category at the top of the list follows scrolling.
  const spy = () => {
    if (!scroller || searching()) return;
    const top = scroller.scrollTop + scroller.offsetTop + 8;
    let at: TabId = tabs()[0];
    for (const s of scroller.querySelectorAll<HTMLElement>('[data-emoji-section]')) {
      if (s.offsetTop <= top) at = s.getAttribute('data-emoji-section') as TabId;
    }
    setActive(at);
  };
  let toneToggle: HTMLButtonElement | undefined;
  // The tone row closes as a tone is chosen; focus goes back to the toggle, which now shows
  // that tone, instead of falling out of the picker with the row.
  const chooseTone = (n: number) => {
    setTone(n);
    saveTone(n);
    setToneOpen(false);
    toneToggle?.focus({ preventScroll: true });
  };

  // The emoji are one tab stop (a roving tabindex): Tab reaches the emoji last focused, or the
  // first one shown, and the arrow keys move inside. Every emoji button starts at -1.
  let stop: HTMLButtonElement | undefined;
  const EMOJI_BUTTON = '[data-emoji-recent], [data-emoji-pick]';
  const setStop = (b: HTMLButtonElement | null | undefined) => {
    if (!b || b === stop) return;
    if (stop) stop.tabIndex = -1;
    stop = b;
    b.tabIndex = 0;
  };
  const firstShown = () => scroller?.querySelector<HTMLButtonElement>(EMOJI_BUTTON);
  // A new search starts at its first result; otherwise the stop stays where it was, unless
  // the list it was in is gone.
  createEffect(on([results, () => props.recent.length], (_now, before) => {
    const inGrid = !!scroller?.contains(document.activeElement);
    if (!stop || !stop.isConnected || (before !== undefined && !inGrid)) setStop(firstShown());
  }));
  const onFocusIn = (e: FocusEvent) => {
    const b = (e.target as Element | null)?.closest?.<HTMLButtonElement>(EMOJI_BUTTON);
    if (b) setStop(b);
  };
  // From the search field, Down goes to the first emoji shown (a recent one when the search
  // is empty) and Enter picks the first result.
  // The field sits inside the composer form: Enter there never reaches the form, whatever
  // the search holds (a browser would submit it, and send the draft). It only picks.
  const searchKeys = (e: KeyboardEvent) => {
    const first = scroller?.querySelector<HTMLButtonElement>('[data-emoji-pick]');
    if (e.key === 'Enter') {
      e.stopPropagation();
      // Enter that confirms a character being composed is the input method's own: left to it, nothing picked.
      if (composingKey(e)) return;
      e.preventDefault();
      if (searching() && first) first.click();
      return;
    }
    // Handled here: the picker's own grid keys must not move it a second time.
    const shown = firstShown();
    if (e.key === 'ArrowDown' && shown) { e.preventDefault(); e.stopPropagation(); shown.focus(); }
  };

  const Pick = (p: { emoji: string }) => {
    const shown = () => withTone(p.emoji, tone());
    return (
      <button type="button" class="emoji-pick" data-emoji-pick={shown()} tabIndex={-1} aria-label={label(p.emoji)} title={label(p.emoji)} onClick={() => props.onPick(shown(), 'grid')}>
        {shown()}
      </button>
    );
  };

  return (
    <div ref={props.ref} class="emoji-picker" data-emoji-picker role="group" aria-label={tr('uiEmoji')} onKeyDown={props.onKeyDown}>
      <div class="emoji-head">
        <input
          type="search"
          class="emoji-search"
          data-emoji-search
          aria-label={tr('uiEmojiSearch')}
          placeholder={tr('uiEmojiSearch')}
          autocomplete="off"
          spellcheck={false}
          enterkeyhint="search"
          value={query()}
          // A search is not a draft edit: it must not reach the composer form's input handler.
          // The list starts again at its top, so the first tab is the current one (no scroll event may follow).
          onInput={(e) => { e.stopPropagation(); setQuery(e.currentTarget.value); if (scroller) scroller.scrollTop = 0; setActive(tabs()[0]); }}
          onKeyDown={searchKeys}
        />
        <button
          type="button"
          ref={toneToggle}
          class="emoji-tone-toggle"
          data-emoji-tone-toggle
          aria-label={`${tr('uiEmojiTone')}: ${tr(`uiEmojiTone${tone()}` as CopyKey)}`}
          title={tr('uiEmojiTone')}
          aria-expanded={toneOpen()}
          onClick={() => setToneOpen((v) => !v)}
        >
          {withTone(TONE_SAMPLE, tone())}
        </button>
      </div>
      <Show when={toneOpen()}>
        <div class="emoji-tones" role="group" aria-label={tr('uiEmojiTone')}>
          <For each={Array.from({ length: TONE_COUNT + 1 }, (_, i) => i)}>
            {(n) => (
              <button type="button" class="emoji-tone" data-emoji-tone={n} aria-pressed={tone() === n} aria-label={tr(`uiEmojiTone${n}` as CopyKey)} title={tr(`uiEmojiTone${n}` as CopyKey)} onClick={() => chooseTone(n)}>
                {withTone(TONE_SAMPLE, n)}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={!searching()}>
        <div class="emoji-tabs" role="group" aria-label={tr('uiEmojiCategories')} style={{ '--tabs': tabs().length }}>
          <For each={tabs()}>
            {(id) => (
              <button type="button" class="emoji-tab" data-emoji-tab={id} aria-label={tr(TAB_LABEL[id])} title={tr(TAB_LABEL[id])} aria-current={active() === id ? 'true' : undefined} onClick={() => jump(id)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">{TAB_ICON[id]}</svg>
              </button>
            )}
          </For>
        </div>
      </Show>
      <div ref={scroller} class="emoji-scroll" onScroll={spy} onFocusIn={onFocusIn}>
        <Show
          when={!searching()}
          fallback={
            <section class="emoji-section" data-emoji-section="search" aria-label={tr('uiEmojiResults')}>
              <Show when={results().length > 0} fallback={<p class="emoji-empty" role="status">{tr('uiEmojiNoMatch', query().trim())}</p>}>
                <div class="emoji-grid"><For each={results()}>{(e) => <Pick emoji={e} />}</For></div>
              </Show>
            </section>
          }
        >
          <Show when={props.recent.length > 0}>
            <section class="emoji-section" data-emoji-section="recent" aria-label={tr('uiEmojiRecent')}>
              <div class="emoji-grid emoji-recent" data-emoji-recent-row role="group" aria-label={tr('uiEmojiRecent')}>
                <For each={props.recent}>
                  {(e) => <button type="button" class="emoji-pick" data-emoji-recent={e} tabIndex={-1} aria-label={label(e)} title={label(e)} onClick={() => props.onPick(e, 'recent')}>{e}</button>}
                </For>
              </div>
            </section>
          </Show>
          <For each={EMOJI_CATEGORIES}>
            {(c) => (
              <section class="emoji-section" data-emoji-section={c.id} aria-label={tr(TAB_LABEL[c.id])}>
                <h3 class="emoji-section-title">{tr(TAB_LABEL[c.id])}</h3>
                <div class="emoji-grid"><For each={c.emoji}>{(e) => <Pick emoji={e} />}</For></div>
              </section>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
