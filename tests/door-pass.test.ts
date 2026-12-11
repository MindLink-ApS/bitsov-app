import { describe, expect, it } from 'vitest';
import { passFits, passFor, refusalBlocks, type DoorRefusal } from '../src/control/doorPass';

const ROBIN = 'C'.repeat(64);
const SAM = 'e'.repeat(64);
const first: DoorRefusal = { msat: 5000, seq: 1 };

describe('a Try-again pass is bound to the refusal it lifts', () => {
  it('lifts exactly that refusal, for that contact and total', () => {
    const pass = passFor(ROBIN, 5000, first)!;
    expect(passFits(pass, ROBIN.toLowerCase(), 5000, first)).toBe(true);
    expect(refusalBlocks(first, 5000, pass.seq)).toBe(false);
  });

  it('a new refusal stored while the press waits is not lifted, even at the same total', () => {
    const pass = passFor(ROBIN, 5000, first)!;
    const again: DoorRefusal = { msat: 5000, seq: 2 };
    expect(passFits(pass, ROBIN, 5000, again)).toBe(false);
    expect(refusalBlocks(again, 5000, pass.seq)).toBe(true);
  });

  it('never carries to another contact or another total', () => {
    const pass = passFor(ROBIN, 5000, first)!;
    expect(passFits(pass, SAM, 5000, first)).toBe(false);
    expect(passFits(pass, ROBIN, 4000, first)).toBe(false);
  });

  it('no refusal, no pass; no pass, the refusal blocks at or under its total', () => {
    expect(passFor(ROBIN, 5000, null)).toBeNull();
    expect(refusalBlocks(first, 5000, null)).toBe(true);
    expect(refusalBlocks(first, 4000, null)).toBe(true);
    expect(refusalBlocks(first, 6000, null)).toBe(false);
    expect(refusalBlocks(null, 5000, null)).toBe(false);
  });
});
