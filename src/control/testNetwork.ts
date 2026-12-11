/**
 * The six onboarding flags (vite.config.ts, `N4_FLAGS`) are build switches.
 * BITSOV_BUILD_NETWORK only labels the build, so a test-network build pointed
 * at a mainnet node must not run them. Each flag therefore also needs the
 * network the node itself reports to be a test network. An unknown network,
 * or a reading from another node, counts as no.
 */
export const TEST_NETWORKS: readonly string[] = ['signet', 'regtest'];

export function isTestNetworkNode(network: string | null | undefined): boolean {
  return typeof network === 'string' && TEST_NETWORKS.includes(network);
}
