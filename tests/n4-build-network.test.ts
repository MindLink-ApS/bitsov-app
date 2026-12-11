import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isTestNetworkNode } from '../src/control/testNetwork';
import config, { N4_FLAGS, n4Flag, testNetworkBuild } from '../vite.config';

// The six onboarding flags (N4) are on only in a build for a test network.
// A mainnet build, or one that names no network, has all six off.
describe('onboarding flags follow the build network', () => {
  it('names exactly the six flags of the five-decision path', () => {
    expect([...N4_FLAGS].sort()).toEqual([
      'VITE_KNOCK_IN_SEND',
      'VITE_PASTE_ON_WELCOME',
      'VITE_STARTER_AUTO',
      'VITE_STARTER_BALANCE',
      'VITE_TOUCH_SEND_FIRST',
      'VITE_TRUST_IN_SETUP',
    ]);
  });

  it.each([undefined, '', 'mainnet', 'bitcoin', 'testnet', 'Signet', 'signet '])('a %s build has all six off', network => {
    expect(testNetworkBuild({ BITSOV_BUILD_NETWORK: network })).toBe(false);
    for (const name of N4_FLAGS) {
      for (const value of [undefined, '', '0', 'true']) {
        expect(n4Flag({ BITSOV_BUILD_NETWORK: network, [name]: value }, name)).toBe('0');
      }
    }
  });

  it.each([undefined, 'mainnet', 'testnet'])('asking for a flag in a %s build stops the build', network => {
    for (const name of N4_FLAGS) {
      expect(() => n4Flag({ BITSOV_BUILD_NETWORK: network, [name]: '1' }, name)).toThrow(
        `${name}=1 needs BITSOV_BUILD_NETWORK=signet or regtest`,
      );
    }
  });

  it.each(['signet', 'regtest'])('a %s build has all six on, each can be turned off with "0"', network => {
    expect(testNetworkBuild({ BITSOV_BUILD_NETWORK: network })).toBe(true);
    for (const name of N4_FLAGS) {
      expect(n4Flag({ BITSOV_BUILD_NETWORK: network }, name)).toBe('1');
      expect(n4Flag({ BITSOV_BUILD_NETWORK: network, [name]: '1' }, name)).toBe('1');
      expect(n4Flag({ BITSOV_BUILD_NETWORK: network, [name]: '0' }, name)).toBe('0');
    }
  });

  it('the build defines every flag from the same rule', () => {
    for (const name of N4_FLAGS) {
      expect(config.define?.[`import.meta.env.${name}`]).toBe(JSON.stringify(n4Flag(process.env, name)));
    }
  });
});

// BITSOV_BUILD_NETWORK only labels the build. At run time each flag also needs
// the node to report a test network.
describe('onboarding flags also follow the network the node reports', () => {
  it('only signet and regtest count as a test network', () => {
    for (const network of ['signet', 'regtest']) expect(isTestNetworkNode(network)).toBe(true);
    for (const network of [undefined, null, '', 'bitcoin', 'mainnet', 'testnet', 'Signet', 'signet ', 'sample']) {
      expect(isTestNetworkNode(network)).toBe(false);
    }
  });

  // VITE_TRUST_IN_SETUP shows only while this Mac creates its local box, before
  // that node can report anything. The host always creates that box on signet,
  // so the flag can only run for a signet node. Pin that here.
  it('the local box this app creates is always a signet node', () => {
    const app = readFileSync('src-tauri/src/app.rs', 'utf8');
    const calls = [...app.matchAll(/prepare_launch_for_network\(\s*config,\s*"([a-z]+)"/g)].map((m) => m[1]);
    expect(calls).toEqual(['signet']);
  });
});
