import type { InviteOwnAsk, InviteOwnAsked, InviteOwnDone, OpenInvite } from '../../src/control/types';
import type { Source } from '../../src/control/source';

/**
 * Invites as a box of node #821 keeps them, seen through the app's host (own_invite.rs, whose own tests run
 * against the box's JSON): three open statements of five minutes, one open invite for each person, and a list
 * that outlives the app. Statements the host already has are handed out again, as the host does.
 */
export function rc28Invites(now: () => number = Date.now) {
  const FIVE_MINUTES = 300_000;
  type Op = { ask: InviteOwnAsk; key: string; until: number; used: boolean };
  const ops: Op[] = [];
  const invites: (OpenInvite & { state: 'pending' | 'revoked' })[] = [];
  const signed: InviteOwnAsk[] = [];
  let made = 0;
  const open = () => invites.filter((i) => i.state === 'pending' && i.expires_at_ms > now());
  const state = (key: string, asked: InviteOwnAsked, peer: string, address: string, expiry: number): InviteOwnAsk => {
    const kept = ops.find((o) => o.key === key && !o.used && o.until - now() >= 60_000);
    if (kept) return kept.ask;
    if (asked.kind === 'invite_create' && open().some((i) => i.invitee === peer)) {
      throw { code: 'invite_pending', message: 'This person already has an open invite from you. Send them that link, or cancel it first. Nothing was asked.' };
    }
    if (ops.filter((o) => !o.used && o.until > now()).length >= 3) {
      throw { code: 'invite_wait', message: 'Your box has too many open questions. Wait up to five minutes, then try again. Nothing was changed.' };
    }
    const op_id = `op-${ops.length + 1}`;
    const ask: InviteOwnAsk = { op_id, approval_message: `${key}\n${op_id}`, asked, kind: asked.kind, peer, address, expiry_unix: expiry };
    ops.push({ ask, key, until: now() + FIVE_MINUTES, used: false });
    return ask;
  };
  const host: Pick<Source, 'inviteOwnAsk' | 'inviteOwnApprove' | 'invitesOpen'> = {
    invitesOpen: async () => open().map(({ state: _s, ...i }) => i).reverse(),
    inviteOwnAsk: async (r) => {
      if (r.kind === 'create') {
        const expiry = Math.floor(now() / 1000) + r.hours * 3600;
        return state(`create ${r.invitee} ${r.addr} ${r.hours}`, { kind: 'invite_create', terms: { invitee_pubkey: r.invitee, addr: r.addr, expiry_unix: expiry } }, r.invitee, r.addr, expiry);
      }
      if (r.kind === 'accept') throw new Error('not in this fake');
      const i = open().find((x) => x.invite_id === r.invite_id);
      if (!i) throw { code: 'invalid', message: 'That invite is no longer listed. Nothing was changed.' };
      return state(`cancel ${r.invite_id}`, { kind: 'invite_cancel', terms: { invite_id: r.invite_id } }, i.invitee, i.addr, Math.floor(i.expires_at_ms / 1000));
    },
    inviteOwnApprove: async (opId, _message, asked): Promise<InviteOwnDone> => {
      let op = ops.find((o) => o.ask.op_id === opId)!;
      // The host asks the box again when the statement is old, before Touch ID.
      if (op.until - now() < 60_000) { state(op.key, asked, op.ask.peer, op.ask.address, op.ask.expiry_unix); op = ops[ops.length - 1]; }
      op.used = true; signed.push(op.ask);
      if (asked.kind === 'invite_create') {
        const id = `inv-${++made}`;
        const view = { invite_id: id, invite_link: `bitsov://invite/tok${id}`, invitee: op.ask.peer, expires_at_ms: asked.terms.expiry_unix * 1000 };
        invites.push({ ...view, addr: op.ask.address, state: 'pending' });
        return { kind: 'invite_create', ...view };
      }
      if (asked.kind !== 'invite_cancel') throw new Error('not in this fake');
      invites.find((i) => i.invite_id === asked.terms.invite_id)!.state = 'revoked';
      return { kind: 'invite_cancel', invite_id: asked.terms.invite_id };
    },
  };
  return { host, ops, signed };
}
