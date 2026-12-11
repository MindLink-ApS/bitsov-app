/**
 * Owner option (off by default): when `VITE_TRUST_IN_SETUP=1`, the local Gate G6
 * trust disclosure is shown inside the Mac owner setup so confirming the backup
 * with Touch ID also acknowledges it.
 */
export const trustInSetup = () => import.meta.env.VITE_TRUST_IN_SETUP === '1';
