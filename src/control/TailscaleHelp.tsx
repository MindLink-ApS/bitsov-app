import { createEffect, createSignal, Match, on, onCleanup, Show, Switch } from 'solid-js';
import { t as tr } from '../i18n';
import type { Source, TailscaleState } from './source';

/** How often this Mac is looked at while the meeting waits for Tailscale. */
export const TAILSCALE_LOOK_MS = 3_000;

/**
 * Looks at this Mac again and again while something waits for it, and at once when the person comes back
 * to the window from the other app. Looking opens nothing and asks nobody. A look that fails says nothing.
 */
export function createTailscaleWatch(source: Pick<Source, 'tailscaleState'>, waiting: () => boolean, onLook?: (state: TailscaleState | null) => void) {
  const [state, setState] = createSignal<TailscaleState | null>(null);
  /** This Mac was looked at once; until then nothing is said about it. */
  const [looked, setLooked] = createSignal(false);
  let looks = 0;
  const look = async (): Promise<TailscaleState | null> => {
    const mine = ++looks;
    const seen = await source.tailscaleState().catch(() => null);
    // Only the newest look counts: an older one may answer late.
    if (mine === looks) { setState(seen); setLooked(true); onLook?.(seen); }
    return seen;
  };
  createEffect(on(waiting, (yes) => {
    if (!yes) return;
    const again = () => { void look(); };
    again();
    const timer = setInterval(again, TAILSCALE_LOOK_MS);
    window.addEventListener('focus', again);
    onCleanup(() => { looks++; clearInterval(timer); window.removeEventListener('focus', again); });
  }));
  return { state, look, looked };
}

/** What stands between two Macs and Tailscale, with the one thing to press. Says nothing when it is on or not known. */
export function TailscaleHelp(props: { source: Source; state: TailscaleState | null; look: () => Promise<TailscaleState | null>; /** Not the first thing to press: the same wifi needs none of this. */ beside?: boolean }) {
  const [said, setSaid] = createSignal<'unseen' | 'app' | 'page' | null>(null);
  createEffect(on(() => props.state, () => setSaid(null), { defer: true }));
  const open = (which: 'app' | 'page') => {
    setSaid(null);
    void (which === 'app' ? props.source.tailscaleOpenApp() : props.source.tailscaleOpenDownload()).catch(() => setSaid(which));
  };
  return (
    <Show when={props.state === 'missing' || props.state === 'off'}>
      <div class="ts-help" data-tailscale={props.state!}>
        <Switch>
          <Match when={props.state === 'missing'}>
            <p>{tr('tsMissing')}</p>
            <div class="row">
              <button type="button" class={props.beside ? 'soft' : 'primary'} data-ts-get onClick={() => open('page')}>{tr('tsGet')}</button>
              <button type="button" class="soft" data-ts-installed onClick={() => { setSaid(null); void props.look().then((s) => { if (s === 'missing') setSaid('unseen'); }); }}>{tr('tsHaveIt')}</button>
            </div>
          </Match>
          <Match when={props.state === 'off'}>
            <p>{tr('tsOff')}</p>
            <button type="button" class={props.beside ? 'soft' : 'primary'} data-ts-open onClick={() => open('app')}>{tr('tsOpen')}</button>
            <p class="hint">{tr('tsThen')}</p>
          </Match>
        </Switch>
        <Show when={said()}>{(s) => <p class="err-note" role="alert" data-ts-said={s()}>{tr(s() === 'unseen' ? 'tsNotSeen' : s() === 'app' ? 'tsOpenFailed' : 'tsGetFailed')}</p>}</Show>
      </div>
    </Show>
  );
}
