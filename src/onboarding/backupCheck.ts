/**
 * Why a confirm of the three typed words was refused with nothing set up, read from the
 * host's fixed error (src-tauri/src/local_owner.rs). Null for everything else: that attempt
 * may have gone through and is checked, never typed again.
 */
export type BackupRefusal =
  /** Places (0-based, among the three) of words no recovery phrase can contain. */
  | { kind: 'misspelt'; at: number[] }
  /** Real words, but not all from this phrase. The box says no more than that. */
  | { kind: 'mismatch' }
  /** The box no longer holds the phrase, and never set it up: too many tries, or it restarted. */
  | { kind: 'gone' };

export function backupRefusal(error: string): BackupRefusal | null {
  const misspelt = /^backup_word_misspelt:([0-2](?:,[0-2])*)$/.exec(error)?.[1];
  if (misspelt) return { kind: 'misspelt', at: misspelt.split(',').map(Number) };
  if (error.startsWith('Local owner setup refused (HTTP 400, backup_check_failed)')) return { kind: 'mismatch' };
  if (error.startsWith('Local owner setup refused (HTTP 410, ceremony_lost)')) return { kind: 'gone' };
  return null;
}
