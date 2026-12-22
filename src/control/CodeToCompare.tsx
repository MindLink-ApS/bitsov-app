import { For, Show } from 'solid-js';
import { t as tr } from '../i18n';
import { personCode } from './personCode';

/**
 * A person's code, for two people to read aloud and compare. Three equal boxes: the
 * last group must be as hard to miss as the first, since checking only one of them
 * checks a third of the code.
 */
export function PersonCode(props: { id: string; own?: boolean }) {
  return (
    <Show when={personCode(props.id)}>
      {(code) => (
        <strong class="person-code" data-person-code={props.own ? 'own' : 'theirs'} role="img"
          aria-label={`${tr(props.own ? 'meetOwnCode' : 'meetTheirCode')}: ${code().split(' ').map((g) => [...g].join(' ')).join(', ')}`}>
          <For each={code().split(' ')}>{(group, i) => <>{i() > 0 ? ' ' : ''}<span>{group}</span></>}</For>
        </strong>
      )}
    </Show>
  );
}
