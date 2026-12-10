/**
 * What the macOS Touch ID sheet says when the backup is confirmed: the reason
 * the host passes for the owner device key (src-tauri/src/local_owner.rs).
 * The backup screen shows it word for word, so the sheet shows nothing new.
 * A test pins this to the host's literal; change both together.
 */
export const BACKUP_TOUCH_ID_REASON = 'set up this Mac as the owner device for your new BitSov identity';
