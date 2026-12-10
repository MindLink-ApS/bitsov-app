/**
 * "Try again at this total" after a contact's node refused a door total: a
 * one-shot pass bound to that very refusal. Each stored refusal has its own
 * sequence number, so a new refusal (even at the same total) is a different
 * one, and a pass taken for the old one never lifts it.
 */
export type DoorRefusal = { msat: number; seq: number };
export type DoorPass = { peer: string; total: number; seq: number };

/** The pass the button gives for this contact's current refusal at this total. */
export function passFor(peer: string, total: number, refusal: DoorRefusal | null): DoorPass | null {
  return refusal ? { peer: peer.toLowerCase(), total, seq: refusal.seq } : null;
}

/** The pass is for this contact, this exact total, and the refusal stored now. */
export function passFits(pass: DoorPass | null, peer: string, total: number, refusal: DoorRefusal | null): boolean {
  return !!pass && !!refusal && pass.peer === peer.toLowerCase() && pass.total === total && pass.seq === refusal.seq;
}

/**
 * Whether the stored refusal blocks a send at `cap`. `lifted` is the refusal a
 * press's pass was taken for; it lifts only that same refusal.
 */
export function refusalBlocks(refusal: DoorRefusal | null, cap: number, lifted: number | null): boolean {
  return refusal !== null && cap <= refusal.msat && lifted !== refusal.seq;
}
