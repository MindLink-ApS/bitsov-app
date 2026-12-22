/**
 * Host text a person may meet that has no Danish yet, with why. A Danish reader sees the
 * app's general line instead, and this text under Details (`softenError`). The list may
 * only shrink: `tests/host-copy.test.ts` fails on a new entry missing here, and on an
 * entry that is gone from the host or has gained its Danish.
 */
const NOT_A_SENTENCE = "not a sentence: a joint, or a value's debug name";
const FROM_THE_PAGE = "the app's own page sends a checked value; a person cannot cause it";
const BOX_OFF_CONTRACT = "the box answered outside its contract; shown only with the request under Details";
const CALL_SIGNAL = "call signalling between the two apps; a person cannot cause it";
const FIELD_CHECKED_FIRST = "the page checks this field before it asks the host; follows with the next batch";
const PHONE_PAIRING = "pairing on the phone; follows with the pairing words (the expired link and the unset box first)";

export const UNTRANSLATED: Readonly<Record<string, string>> = {
  "{}: {}": NOT_A_SENTENCE,
  "SealWords { .. }": NOT_A_SENTENCE,
  "ChannelPeer(..)": NOT_A_SENTENCE,
  "HandleKey(..)": NOT_A_SENTENCE,
  "LocalFallback { .. }": NOT_A_SENTENCE,
  "the node returned an unexpected operation id": BOX_OFF_CONTRACT,
  "the node returned an unexpected file id": BOX_OFF_CONTRACT,
  "/sponsor/offer: no link": BOX_OFF_CONTRACT,
  "/sponsor/offer: the card is not this node's own offer": BOX_OFF_CONTRACT,
  "/sponsor/request: the answer does not match this offer": BOX_OFF_CONTRACT,
  "{} decode failed: {}": BOX_OFF_CONTRACT,
  "/calls: another node is active": BOX_OFF_CONTRACT,
  "the node refused {} ({}): {}": BOX_OFF_CONTRACT,
  "{} could not reach the node: {}": BOX_OFF_CONTRACT,
  "{} returned an unexpected response: {}": BOX_OFF_CONTRACT,
  "Your node returned an unreadable device list.": BOX_OFF_CONTRACT,
  "unexpected operation id": FROM_THE_PAGE,
  "invalid call id": FROM_THE_PAGE,
  "the requested budget must be positive and within the app total limit": FROM_THE_PAGE,
  "the call block amount is out of range": FROM_THE_PAGE,
  "expected a 64-character hex node id": FROM_THE_PAGE,
  "invalid call index id": FROM_THE_PAGE,
  "the message is empty": FIELD_CHECKED_FIRST,
  "the message is larger than 1 MiB": FIELD_CHECKED_FIRST,
  "that invoice is too long": FIELD_CHECKED_FIRST,
  "expected a 66-character Lightning node pubkey": FIELD_CHECKED_FIRST,
  "the amount must be between 1 sat and 1 BTC": FIELD_CHECKED_FIRST,
  "the note is too long or has control characters": FIELD_CHECKED_FIRST,
  "your address must be host:port, as the invitee will dial it": FIELD_CHECKED_FIRST,
  "an invite can last from 1 hour to 30 days": FIELD_CHECKED_FIRST,
  "that file name cannot be sent": FIELD_CHECKED_FIRST,
  "that file type cannot be sent": FIELD_CHECKED_FIRST,
  "the file could not be read": FIELD_CHECKED_FIRST,
  "the file is empty": FIELD_CHECKED_FIRST,
  "not a call signal": CALL_SIGNAL,
  "the call signal is not JSON": CALL_SIGNAL,
  "the call signal is too large": CALL_SIGNAL,
  "agreed minutes and a shown hangup ceiling go with an offer only": CALL_SIGNAL,
  "invalid call signal": CALL_SIGNAL,
  "only an answer or a declined hangup to a ringing call is a free reply": CALL_SIGNAL,
  "an offer names the hangup ceiling shown": CALL_SIGNAL,
  "only an offer carries agreed minutes": CALL_SIGNAL,
  "Unknown kit.": "a gift kit from another app version; follows with the gift words",
  "invalid remote pairing link: {}": PHONE_PAIRING,
  "This pairing link expired {} ago. Make a new code on your computer (for support: konsensus pair-ticket on your box), and check this device's clock.": PHONE_PAIRING,
  "remote transport failed: {}": PHONE_PAIRING,
  "remote node refused pairing: {}": PHONE_PAIRING,
  "This box isn't set up yet. Finish setup on a Mac, then add this phone.": PHONE_PAIRING,
  "Local network access is unavailable. Allow Nearby devices for BitSov in Android Settings, then return to BitSov or tap Reconnect.": "Android only; no Danish Android build yet",
  "Remote connection limited; waiting {} s": "worded by the page itself: the countdown line (`caRemoteConnectionUnavailableWaitingS`)",
  "Remote connection unavailable; waiting {} s": "worded by the page itself: the countdown line (`caRemoteConnectionUnavailableWaitingS`)",
};
