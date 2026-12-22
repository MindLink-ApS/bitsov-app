import type { CallView } from './call';

/** Whose call a close asks about where the window hides: the call on the card, else one still ringing beside it. */
export function callToEndOnHide(view: CallView, waiting: CallView[]): string | null {
  return onCard(view) ? view.peer : stillRinging(waiting)[0]?.peer ?? null;
}
const onCard = (view: CallView) => !!view.peer && (view.state === 'ringing' || view.state === 'connecting' || view.state === 'live' || view.state === 'reconnecting');
const stillRinging = (waiting: CallView[]) => waiting.filter((v) => v.phase === 'incoming' && !v.silenced && !!v.peer);

/** The calls still ringing beside the one the question names: nobody turned them down, so hiding the window makes them missed calls. `meeting`: the question names a meeting. */
export function missedOnHide(view: CallView, waiting: CallView[], meeting = false): CallView[] {
  return meeting || onCard(view) ? stillRinging(waiting) : stillRinging(waiting).slice(1);
}
