/**
 * A short code of one person's id, to read aloud and compare on two screens.
 *
 * One code per person, not one shared code made from both ids. A shared short code
 * can be matched from both sides at once: someone in the middle makes many ids for
 * each side and looks for any pair that gives both screens the same code, which takes
 * only about 2^30 tries for 60 bits. A code of one id has to be hit exactly, about
 * 2^60 tries, and each person's code is checked on its own.
 *
 * It is the first 60 bits of the id in an alphabet without 0, 1, I and O. Equal codes
 * show that both screens hold the same id. They say nothing about who reads it aloud.
 */

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** "26KN CTWB PH8Y", or null for something that is no 64-character id. */
export function personCode(id: string): string | null {
  const hex = id.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const groups = [0, 1, 2].map((g) => {
    // Five hex digits are four letters: 20 bits.
    const bits = parseInt(hex.slice(g * 5, g * 5 + 5), 16);
    return [15, 10, 5, 0].map((shift) => ALPHABET[(bits >> shift) & 31]).join('');
  });
  return groups.join(' ');
}
