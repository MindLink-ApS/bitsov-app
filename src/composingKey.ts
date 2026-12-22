/**
 * The key belongs to a character still being composed (an input method, a dead key,
 * an emoji or accent being chosen): Enter then confirms that character and must never
 * send, pick or go on. WebKit can report the confirming Enter with `isComposing`
 * already false, but always with keyCode 229.
 */
export function composingKey(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}
