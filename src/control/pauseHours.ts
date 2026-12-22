import { t } from '../i18n';

/**
 * What is left of a key-change pause, in whole hours (at least 1). The box counts the pause
 * in its own running time, never the wall clock, so no date is said: a box that is stopped
 * (a Mac asleep, BitSov closed) does not count down. `until` is the box's own report.
 */
export const pausedHoursLeft = (until: number, now = Date.now()) => {
  const n = Math.max(1, Math.ceil((until - now) / 3_600_000));
  return t(n === 1 ? 'pauseOneHour' : 'pauseHours', String(n));
};
