import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import * as bolt11Module from '../src/control/bolt11';
import { BECH32_CHARSET, bech32Checksum, cleanPurpose, payeeKnown, readChatInvoice } from '../src/control/bolt11';
import { compress, G, N, pointMul, sha256, toBig } from './secp';
import type { InvoiceAmount, PaymentRecord, SpendView } from '../src/control/types';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { assumeWordsSavedForTests, wordsRecorded } from '../src/control/fundingGate';
import { resetActivityLog } from '../src/control/wallet';
import { resetPaymentRecords } from '../src/control/paymentRecords';
import { setLanguagePref } from '../src/i18n';
import { provenUnpaid } from '../src/control/paymentOutcome';
import { unsignedOnOneApproval } from '../src/control/payOnce';
import { readFileSync } from 'node:fs';

// Demo gap 6: Request's invoice travels as an ordinary paid chat message, and
// a received one renders as a request card whose Pay only opens the review.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const WINDOW = 600_000;
const NOW_S = Math.floor(Date.now() / 1000);

// ---- a test-side BOLT11 writer, signed with a known key ----

const words = (n: number, len: number) => Array.from({ length: len }, (_, i) => Math.floor(n / 32 ** (len - 1 - i)) % 32);
const bytesToWords = (bytes: Uint8Array) => {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
};
const tag = (type: number, data: number[]) => [type, ...words(data.length, 2), ...data];

const wordsToBytes = (ws: number[]) => {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of ws) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (8 - bits)) & 0xff);
  return new Uint8Array(out);
};
const modPow = (b: bigint, e: bigint, m: bigint) => {
  let r = 1n;
  for (b %= m; e > 0n; e >>= 1n, b = (b * b) % m) if (e & 1n) r = (r * b) % m;
  return r;
};
const be32 = (n: bigint) => Uint8Array.from(n.toString(16).padStart(64, '0').match(/../g)!.map((h) => parseInt(h, 16)));

/** Robin's own Lightning key and a stranger's, as private scalars. */
const ROBIN_KEY = 0x526f62696en;
const STRANGER_KEY = 0x5374726e676572n;
const pubOf = (key: bigint) => compress(pointMul(G, key)!);

/** Recoverable ECDSA over the BOLT11 preimage, deterministic nonce (test only). */
function sign(hrp: string, data: number[], key: bigint): number[] {
  const digest = sha256(new Uint8Array([...new TextEncoder().encode(hrp), ...wordsToBytes(data)]));
  const e = toBig(digest) % N;
  const k = (toBig(sha256(new Uint8Array([...digest, ...be32(key)]))) % (N - 1n)) + 1n;
  const R = pointMul(G, k)!;
  const r = R.x % N;
  let s = (modPow(k, N - 2n, N) * (e + r * key)) % N;
  let recid = Number(R.y & 1n);
  if (s > N / 2n) {
    s = N - s;
    recid ^= 1;
  }
  return bytesToWords(new Uint8Array([...be32(r), ...be32(s), recid]));
}

function invoice(opts: { hrp?: string; purpose?: string | null; descBytes?: Uint8Array; at?: number; expiry?: number; hash?: boolean; hashByte?: number; key?: bigint; payeeTags?: string[] } = {}) {
  const hrp = opts.hrp ?? 'lnbcrt210n';
  const desc = opts.descBytes ?? (opts.purpose === null ? null : new TextEncoder().encode(opts.purpose ?? 'dinner'));
  const data = [
    ...words(opts.at ?? NOW_S, 7),
    ...(opts.hash === false ? [] : tag(1, bytesToWords(new Uint8Array(32).fill(opts.hashByte ?? 7)))),
    ...(desc === null ? [] : tag(13, bytesToWords(desc))),
    ...(opts.expiry === undefined ? [] : tag(6, words(opts.expiry, 3))),
    ...(opts.payeeTags ?? []).flatMap((n) => tag(19, bytesToWords(Uint8Array.from(n.match(/../g)!.map((h) => parseInt(h, 16)))))),
  ];
  const all = [...data, ...sign(hrp, data, opts.key ?? ROBIN_KEY)];
  const out = hrp + '1' + [...all, ...bech32Checksum(hrp, all)].map((w) => BECH32_CHARSET[w]).join('');
  HOST_READS.set(out, hostReadOf(hrp, opts, desc));
  return out;
}

// ---- a test stand-in for the host's `invoice_amount` ----
// The real host decodes with lightning-invoice (src-tauri act.rs tests); here
// each invoice this file signs is registered with what that decode returns.
// Anything else is refused, as the host refuses what it cannot parse.

const HOST_READS = new Map<string, Omit<InvoiceAmount, 'bolt11'> | null>();
const HRP = /^ln(bcrt|bc|tbs|tb)(?:(\d+)([munp]?))?$/;
const NET: Record<string, string> = { bc: 'mainnet', tb: 'testnet', tbs: 'signet', bcrt: 'regtest' };
const UNIT: Record<string, number> = { '': 100_000_000_000, m: 100_000_000, u: 100_000, n: 100, p: 0.1 };

function hostReadOf(hrp: string, opts: Parameters<typeof invoice>[0] & object, desc: Uint8Array | null): Omit<InvoiceAmount, 'bolt11'> | null {
  const h = HRP.exec(hrp);
  const signer = pubOf(opts.key ?? ROBIN_KEY);
  const tags = opts.payeeTags ?? [];
  // lightning-invoice checks the signature against the first n; this file never writes two.
  if (!h || !h[2] || opts.hash === false || tags.length > 1 || (tags.length === 1 && tags[0] !== signer)) return null;
  let description: string | null = null;
  try {
    description = desc === null ? null : new TextDecoder('utf-8', { fatal: true }).decode(desc);
  } catch {
    return null;
  }
  return {
    amount_msat: Math.round(Number(h[2]) * UNIT[h[3]]),
    network: NET[h[1]],
    payee: signer,
    expires_at_ms: ((opts.at ?? NOW_S) + (opts.expiry ?? 3600)) * 1000,
    payment_hash: (opts.hashByte ?? 7).toString(16).padStart(2, '0').repeat(32),
    description,
  };
}

const HOST_REFUSAL = { code: 'invalid', message: 'That is not a valid Lightning invoice.' };
function hostDecode(text: string): InvoiceAmount {
  const bolt11 = text.trim().toLowerCase().replace(/^lightning:/, '');
  const read = HOST_READS.get(bolt11);
  if (!read) throw HOST_REFUSAL;
  return { ...read, bolt11 };
}

/**
 * A regtest invoice signed by CANONICAL_PAYEE, and three
 * re-encodings (a set padding bit in p, a leading zero word in c and in the
 * features) that the node's parser reads as that same invoice while their raw
 * words recover other keys. The real host refuses all three (act.rs tests).
 */
const CANONICAL_PAYEE = '031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f';
const NONCANONICAL = [
  'lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py93sp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqpjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsq3ul59u',
  'lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqzqjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsq53y0av',
  'lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qyqsgqcqpjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsqfvef43',
];
/** When the fixtures (timestamp 1_800_000_000) are still unexpired. */
const FIXTURE_NOW = 1_800_000_000_000 + 1000;

const NOW = Date.now();

describe('reading a chat invoice', () => {
  it('reads the BOLT11 spec vectors: amount, purpose, expiry', () => {
    const coffee =
      'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';
    const r = readChatInvoice(coffee, 1496314658_000, 'mainnet');
    expect(r).toEqual({ ok: true, invoice: { bolt11: coffee, msat: 250_000_000, network: 'mainnet', purpose: '1 cup coffee', expiresAtMs: 1496314718_000, paymentHash: '0001020304050607080900010203040506070809000102030405060708090102' } });
    // The same invoice a minute later, and on a regtest node.
    expect(readChatInvoice(coffee, 1496314718_000, 'mainnet')).toEqual({ ok: false, reason: 'expired' });
    expect(readChatInvoice(coffee, 1496314658_000, 'regtest')).toEqual({ ok: false, reason: 'wrong_network' });
    // `lightning:` and upper case are the same invoice.
    expect(readChatInvoice(`  lightning:${coffee.toUpperCase()}\n`, 1496314658_000, 'mainnet')).toMatchObject({ ok: true });
    // The spec's donation vector names no amount.
    const donation =
      'lnbc1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq8rkx3yf5tcsyz3d73gafnh3cax9rn449d9p5uxz9ezhhypd0elx87sjle52x86fux2ypatgddc6k63n7erqz25le42c4u4ecky03ylcqca784w';
    expect(readChatInvoice(donation, 1496314658_000, 'mainnet')).toEqual({ ok: false, reason: 'no_amount' });
  });

  // The node hashes its canonical re-serialization, so a
  // payee recovered from raw words can differ from the one it pays. The shape
  // filter therefore names no payee at all; only the host's decode does.
  it('never names a payee: not for canonical, non-canonical or n-carrying invoices', () => {
    expect('invoicePayee' in bolt11Module).toBe(false);
    const robin = pubOf(ROBIN_KEY);
    for (const body of [invoice(), invoice({ key: STRANGER_KEY }), invoice({ payeeTags: [robin] }), invoice({ payeeTags: [pubOf(STRANGER_KEY)] }), ...NONCANONICAL]) {
      const r = readChatInvoice(body, 0, 'regtest'); // expiry aside
      const inv = r?.ok ? r.invoice : null;
      expect(inv).not.toBeNull();
      expect(inv).not.toHaveProperty('payee');
      expect(JSON.stringify(inv)).not.toContain(robin.slice(2, 20));
    }
    // The display contract: anything displayed for these is null or the node's payee.
    for (const body of NONCANONICAL) {
      const r = readChatInvoice(body, FIXTURE_NOW, 'regtest');
      expect(r).toMatchObject({ ok: true, invoice: { msat: 21_000 } });
      expect(JSON.stringify(r)).not.toMatch(/0[23][0-9a-f]{64}/);
      expect(() => hostDecode(body)).toThrow();
    }
    // More than one n is refused before the host is asked.
    expect(readChatInvoice(invoice({ payeeTags: [robin, pubOf(STRANGER_KEY)] }), NOW, 'regtest')).toEqual({ ok: false, reason: 'invalid' });
    expect(readChatInvoice(invoice({ payeeTags: [robin, robin] }), NOW, 'regtest')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('checks the host reading against network, bounds and expiry', () => {
    const read = { ...hostDecode(invoice()) };
    expect(bolt11Module.hostReadProblem(read, NOW, 'regtest')).toBeNull();
    expect(bolt11Module.hostReadProblem(read, NOW, null)).toBe('wrong_network');
    expect(bolt11Module.hostReadProblem(read, NOW, 'mainnet')).toBe('wrong_network');
    expect(bolt11Module.hostReadProblem({ ...read, amount_msat: 0 }, NOW, 'regtest')).toBe('no_amount');
    expect(bolt11Module.hostReadProblem({ ...read, amount_msat: 999 }, NOW, 'regtest')).toBe('out_of_bounds');
    expect(bolt11Module.hostReadProblem({ ...read, amount_msat: 100_000_000_001 }, NOW, 'regtest')).toBe('out_of_bounds');
    expect(bolt11Module.hostReadProblem(read, read.expires_at_ms, 'regtest')).toBe('expired');
  });

  // Made by the node's own parser, lightning-invoice 0.34.1 (build_raw, then
  // sign with key A = [1; 32]; n fields as named). The node pays the FIRST n
  // and checks the signature only against it; the host decode reports that.
  // The shape filter only drops the ambiguous two-n forms early.
  it('passes single-n invoices to the host and drops two-n ones', () => {
    const at = FIXTURE_NOW;
    const pre = 'lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqpj';
    const fixtures = {
      none: pre + 'gpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsqcufc8l',
      singleMatch: pre + 'np4qvdcf32k0vfxgsyet5ldt246q4jaw8scx3sysx0lnstlt6w4m5rc7utvphkf0r6r8hqss2xsg5pa3k5094vr0szxcaq96z28ytekr7at380elc26wu0j6u7fzhxwwux67vsqs7jpyfk0dqar3y86qj3urrvqpvaf6md',
      // host: refused, InvalidSignature (n = B)
      singleMismatch: pre + 'np4qfx5kmx3xcgr9j5m62htnkgq4fx5tk02mq9vjs3nwnz9rfe9f5rkv8wux8u2ga730fxufdqte2kkh7vk2yu57uemxxguwr26kpwhh528qq36j5yrvjd0mgtvazaghc2svyvauk5u4sacaarg20n4upjk3jjsqa2gc5d',
      firstASecondB: pre + 'np4qvdcf32k0vfxgsyet5ldt246q4jaw8scx3sysx0lnstlt6w4m5rc7np4qfx5kmx3xcgr9j5m62htnkgq4fx5tk02mq9vjs3nwnz9rfe9f5rkv3rm04y0hjt5slsn8hkpnr6dwmddgyeyvl0aemz5g5d2ctczrjj5pp4wncd5lyr20gflggpvvfx46k4a0xc846dz9ph0qvtdaq24fcscp7jk8gj',
      firstBSecondA: pre + 'np4qfx5kmx3xcgr9j5m62htnkgq4fx5tk02mq9vjs3nwnz9rfe9f5rkvnp4qvdcf32k0vfxgsyet5ldt246q4jaw8scx3sysx0lnstlt6w4m5rc7j44sjlpqhxkph2mgd8te06zgfs2rrd7fsaas4se6a8agvdeyu6nhxq0cpfqnd0fx8q00r5smg33r8wzz3vk75mfex5crwdrm3eqt37cpafxyt3',
    };
    expect(readChatInvoice(fixtures.none, at, 'regtest')).toMatchObject({ ok: true, invoice: { msat: 21_000, purpose: 'dinner' } });
    for (const bolt11 of [fixtures.singleMatch, fixtures.singleMismatch]) expect(readChatInvoice(bolt11, at, 'regtest')).toMatchObject({ ok: true });
    for (const bolt11 of [fixtures.firstASecondB, fixtures.firstBSecondA]) expect(readChatInvoice(bolt11, at, 'regtest')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('names the payee as the contact only when their Lightning node id is known and matches', () => {
    const robin = pubOf(ROBIN_KEY);
    expect(payeeKnown(robin, robin.toUpperCase(), 'Robin')).toEqual({ kind: 'theirs', name: 'Robin' });
    expect(payeeKnown(robin, null, 'Robin')).toEqual({ kind: 'unknown', name: 'Robin' });
    expect(payeeKnown(pubOf(STRANGER_KEY), robin, 'Robin').kind).toBe('not_theirs');
  });

  it.each([null, 'unknown', 'future-network'])('fails closed for unknown home network %s', home => {
    const bolt11 = invoice();
    expect(readChatInvoice(bolt11, NOW, home)).toEqual({ ok: false, reason: 'wrong_network' });
    expect(bolt11Module.hostReadProblem(hostDecode(bolt11), NOW, home)).toBe('wrong_network');
  });

  it('refuses a mainnet invoice on a remote signet node in both checks', () => {
    const bolt11 = invoice({ hrp: 'lnbc210n' });
    expect(readChatInvoice(bolt11, NOW, 'signet')).toEqual({ ok: false, reason: 'wrong_network' });
    expect(bolt11Module.hostReadProblem(hostDecode(bolt11), NOW, 'signet')).toBe('wrong_network');
  });

  it('reads each network and amount unit exactly', () => {
    const at = (hrp: string) => readChatInvoice(invoice({ hrp }), NOW, NET[HRP.exec(hrp)![1]]);
    expect(at('lnbcrt210n')).toMatchObject({ ok: true, invoice: { msat: 21_000, network: 'regtest', purpose: 'dinner' } });
    expect(at('lntb1m')).toMatchObject({ ok: true, invoice: { msat: 100_000_000, network: 'testnet' } });
    expect(at('lntbs20u')).toMatchObject({ ok: true, invoice: { msat: 2_000_000, network: 'signet' } });
    expect(at('lnbc10000p')).toMatchObject({ ok: true, invoice: { msat: 1000, network: 'mainnet' } });
  });

  it('refuses what the app cannot pay, with a reason', () => {
    const reason = (body: string, home: string | null = 'regtest') => {
      const r = readChatInvoice(body, NOW, home);
      return r === null ? null : r.ok ? 'ok' : r.reason;
    };
    expect(reason(invoice())).toBe('ok');
    expect(reason(invoice({ hrp: 'lnbcrt' }))).toBe('no_amount');
    expect(reason(invoice({ hrp: 'lnbcrt0n' }))).toBe('invalid'); // leading zero
    expect(reason(invoice({ hrp: 'lnbcrt15p' }))).toBe('invalid'); // not a whole msat
    expect(reason(invoice({ hrp: 'lnbcrt5n' }))).toBe('out_of_bounds'); // 0.5 sat
    expect(reason(invoice({ hrp: 'lnbcrt2' }))).toBe('out_of_bounds'); // 2 BTC
    expect(reason(invoice({ hrp: 'lnbcrt99999999999999999999' }))).toBe('out_of_bounds');
    expect(reason(invoice({ hrp: 'lnbc210n' }))).toBe('wrong_network');
    expect(reason(invoice({ hrp: 'lnxy210n' }))).toBe('invalid');
    expect(reason(invoice({ at: NOW_S - 3600 }))).toBe('expired'); // default one hour
    expect(reason(invoice({ at: NOW_S - 3600, expiry: 7200 }))).toBe('ok');
    expect(reason(invoice({ at: NOW_S - 61, expiry: 60 }))).toBe('expired');
    expect(reason(invoice({ hash: false }))).toBe('invalid');
    // A broken checksum and a mixed-case body.
    const good = invoice();
    const flipped = good.slice(0, -1) + (good.endsWith('q') ? 'p' : 'q');
    expect(reason(flipped)).toBe('invalid');
    expect(reason(good.slice(0, 20) + good.slice(20).toUpperCase())).toBe('invalid');
    expect(reason(good.slice(0, 40))).toBe('invalid');
  });

  it('ignores ordinary text and anything that is not only an invoice', () => {
    const good = invoice();
    for (const body of [null, '', 'gm Robin', 'lnbc is lightning', `pay this: ${good}`, `${good} thanks`, `${good}\n${good}`, `<b>${good}</b>`, 'x'.repeat(5000), `ln${'q'.repeat(3000)}1`]) {
      expect(readChatInvoice(body, NOW, 'regtest')).toBeNull();
    }
  });

  it('cleans a hostile purpose to plain, bounded text', () => {
    expect(cleanPurpose('pay\u202e evil \u2066now\u2069\u200b')).toBe('pay evil now');
    expect(cleanPurpose('a\n\n\tb\u0000c\u0085d')).toBe('a b c d');
    expect(cleanPurpose(' \u200b\u202e ')).toBeNull();
    const long = cleanPurpose('🍕'.repeat(500))!;
    expect(Array.from(long)).toHaveLength(140);
    expect(long.endsWith('…')).toBe(true);
    // Invalid UTF-8 in the description is an invalid invoice, not garbage on screen.
    expect(readChatInvoice(invoice({ descBytes: new Uint8Array([0xff, 0xfe]) }), NOW, 'regtest')).toEqual({ ok: false, reason: 'invalid' });
  });
});

// ---- in the app ----

const paired = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
type Call = { cmd: string; args: Record<string, unknown> | undefined };
type Reply = (args?: Record<string, unknown>) => unknown;
// A #227 host: an open window names its grant and the request that armed it.
const view = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state, basis: null, open_until_ms: null, pending: null, window_ms: WINDOW, granted_op: null, armed_by_request: null, ...extra,
});
const openView = () => view('open', { basis: 'node_grant', open_until_ms: Date.now() + WINDOW, granted_op: 'cd34', armed_by_request: 'ab12' });
const msg = (id: string, plaintext: string, sender = A, kind = 1) =>
  ({ id, kind, sender, recipient: sender === A ? OWN : A, timestamp: Date.now() - 1000, plaintext, payment_amount_msat: 2000 });

/** The box has no payment under this hash. */
const noRecord = (payment_hash: string): PaymentRecord => ({ payment_hash, direction: null, state: 'none', amount_msat: null, at_ms: null });

function stubHost(overrides: Record<string, Reply> = {}, network: string | null = 'regtest') {
  resetContactsForTests();
  resetPaymentRecords();
  setPetname(A, 'Robin');
  const calls: Call[] = [];
  const spend = { v: view('locked') };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
      ...(network ? { network } : {}),
    }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [{ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 1_000_000, local_balance_msat: 500_000, remote_balance_msat: 400_000, active: true }] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => spend.v,
    spend_request: () => {
      spend.v = view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
      return { ...spend.v, request_id: 'ab12' };
    },
    message_send: (args) => ({ message_id: 'sent-1', recipient: args!.recipient, is_room: args!.is_room, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }),
    invoice_amount: (args) => hostDecode(args!.bolt11 as string),
    payment_records: (args) => (args!.bolt11 as string[]).map((b) => noRecord(hostDecode(b).payment_hash)),
    payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'settled', paid_at_ms: Date.now() }),
    invoice_create: (args) => ({ bolt11: invoice(), amount_msat: args!.amount_msat, note: args!.note || null, expires_at_ms: Date.now() + 3_600_000 }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  const callbacks = new Map<number, (e: unknown) => void>();
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = callbacks.size + 1;
      callbacks.set(id, cb);
      return id;
    },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try {
        return Promise.resolve(reply(args));
      } catch (e) {
        return Promise.reject(e);
      }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  /** The host's own check told the page (pay_once_watch). */
  const emitSettled = (payload: unknown) => {
    // The shell on screen: an earlier one may have been mounted and gone.
    const listen = calls.filter((c) => c.cmd === 'plugin:event|listen' && c.args!.event === 'pay-once-settled').pop();
    callbacks.get(listen!.args!.handler as number)!({ event: 'pay-once-settled', id: 9, payload });
  };
  return { spend, emitSettled, used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

describe('a request in chat', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /** `cost`: wait for the message price too (a box read with a budget shows it its own way). */
  async function openShell(cost = true) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    if (cost) await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
  }

  it('Send in chat sends the invoice as an ordinary paid message at the message price', async () => {
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    expect(text('[data-request-hint]')).toContain('Send it in chat so Robin can pay it');
    expect($('[data-send-in-chat]')).toBeNull();
    type('[data-request-amount]', '21');
    type('[data-request-note]', 'dinner');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    expect(host.used('message_send')).toHaveLength(0);
    expect(text('[data-send-in-chat]')).toBe('Send in chat · 2 sats');
    $<HTMLButtonElement>('[data-send-in-chat]')!.click();
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    // Exactly the Send button's message: same command, price cap and no new kind.
    expect(host.used('message_send')[0].args).toEqual({ recipient: A, is_room: false, plaintext: invoice(), max_msat: 2000, max_recipient_msat: null, first_contact_msat: null });
    expect(host.used('payment_pay')).toHaveLength(0);
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe(''));
    expect($('[data-composer]')!.getAttribute('data-mode')).toBe('message');
  });

  it('Send in chat follows the same approval: locked spending asks first and sends nothing', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    type('[data-request-amount]', '21');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    $<HTMLButtonElement>('[data-send-in-chat]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('message_send')).toHaveLength(0);
    // Approve & send: the invoice waits in its bubble until the approval lands; nothing is sent before.
    expect(text('[data-sending="waiting"] .bubble')).toBe('Payment request · 21 sats · dinner');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');
    await vi.waitFor(() => expect($('[data-approval="pending"]')).not.toBeNull());
  });

  it('a request card never carries a name the sender chose for themselves', async () => {
    const host = stubHost({ messages_list: () => [msg('in-1', invoice({ purpose: 'tacos for the team' }))] });
    setPetname(A, null);
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')).not.toBeNull());
    const card = $('[data-message="in-1"] [data-request-card]')!;
    expect(card.textContent).toContain('Payment request from New contact');
    for (const word of ['Robin', 'named by themselves']) expect(card.textContent, word).not.toContain(word);
  });

  it('the composer\'s Request and Pay panels never carry a name the contact chose for themselves', async () => {
    const host = stubHost();
    setPetname(A, null);
    host.spend.v = openView();
    await openShell();
    const clean = (where: string) => { for (const word of ['Robin', 'named by themselves']) expect(text('[data-composer]'), `${where}: ${word}`).not.toContain(word); };
    clean('message');
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    expect(text('[data-composer]')).toContain('Request from New contact');
    expect(text('[data-request-hint]')).toContain('Send it in chat so New contact can pay it');
    clean('request');
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    expect(text('[data-composer]')).toContain('Pay New contact');
    expect($<HTMLTextAreaElement>('[data-pay-invoice]')!.placeholder).toBe('Paste an invoice from New contact');
    clean('pay');
  });

  it('renders a received invoice as a request card; Pay opens the review and only confirm pays', async () => {
    const bolt11 = invoice({ purpose: 'tacos for the team' });
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11)] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')).not.toBeNull());
    const card = $('[data-message="in-1"] [data-request-card]')!;
    expect(card.getAttribute('data-request-msat')).toBe('21000');
    expect(card.textContent).toContain('Payment request from Robin');
    expect(card.textContent).toContain('21');
    expect(text('[data-request-purpose]')).toBe('For: tacos for the team');
    expect($('[data-message="in-1"] .bubble')).toBeNull();

    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect($('[data-composer]')!.getAttribute('data-mode')).toBe('pay');
    expect($<HTMLTextAreaElement>('[data-pay-invoice]')!.value).toBe(bolt11);
    expect(host.used('invoice_amount')[0].args).toEqual({ bolt11 });
    expect(text('[data-review-amount]')).toBe('21 sats');
    expect(host.used('payment_pay')).toHaveLength(0);
    // Every part the review is described by is on the page: an invoice has no note.
    const described = $('.pay-review')!.getAttribute('aria-describedby')!.split(' ');
    expect(described.length).toBeGreaterThan(0);
    for (const id of described) expect(document.getElementById(id), id).not.toBeNull();

    // Back: nothing paid. Pay on the card again: the review again.
    $<HTMLButtonElement>('[data-pay-back]')!.click();
    expect(host.used('payment_pay')).toHaveLength(0);
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect(host.used('payment_pay')).toHaveLength(0);

    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    expect(host.used('payment_pay')[0].args).toEqual({ bolt11, amount_msat: 21_000, max_msat: 26_000 });
  });

  // A contact can forward someone else's invoice. Neither the
  // card nor the confirm may say it pays them.
  it('a forwarded third-party invoice shows its own payee, not verified as the contact, on card and confirm', async () => {
    const stranger = pubOf(STRANGER_KEY);
    const bolt11 = invoice({ key: STRANGER_KEY, purpose: 'dinner' });
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11)] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-request-card]')).not.toBeNull());
    const short = `${stranger.slice(0, 8)}…${stranger.slice(-4)}`;
    expect(text('[data-request-card] [data-payee]')).toBe(`The app can’t tell who this bill is from. It pays ${short}.`);
    expect($('[data-request-card] [data-payee]')!.getAttribute('data-payee')).toBe('unknown');
    expect($('[data-request-card] [data-payee]')!.getAttribute('title')).toBe(stranger);

    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    const review = text('[data-pay-review]');
    expect(text('[data-pay-review] .pay-review-title')).toBe('Pay this Lightning invoice');
    expect(text('[data-pay-review] [data-payee]')).toBe(`The app can’t tell who this bill is from. It pays ${short}.`);
    expect(review).not.toContain('Pay Robin');
    expect(review).not.toContain('their invoice');
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  it('even an invoice signed by the contact’s own node is not named as theirs: the app has no binding to check', async () => {
    const host = stubHost({ messages_list: () => [msg('in-1', invoice())] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-request-card] [data-payee]')).not.toBeNull());
    expect($('[data-request-card] [data-payee]')!.getAttribute('data-payee')).toBe('unknown');
  });

  // The #83 pasted-invoice review had the same "Pay Robin · their invoice" wording.
  it('a pasted invoice’s review names its payee, not verified as the contact', async () => {
    const stranger = pubOf(STRANGER_KEY);
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    type('[data-pay-invoice]', invoice({ key: STRANGER_KEY }));
    await vi.waitFor(() => expect(text('[data-send]')).toBe('Pay · 26 sats'));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review] [data-payee]')).not.toBeNull());
    expect(text('[data-pay-review] .pay-review-title')).toBe('Pay this Lightning invoice');
    expect(text('[data-pay-review] [data-payee]')).toBe(`The app can’t tell who this bill is from. It pays ${stranger.slice(0, 8)}…${stranger.slice(-4)}.`);
    expect(text('[data-pay-review]')).not.toContain('Pay Robin');
    expect(text('[data-pay-review]')).not.toContain('their invoice');
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  // The card must not name a second n while the node pays the first.
  it('an invoice with two n fields, or an n the host refuses, is plain text with a note: no card, no Pay, no payee', async () => {
    const bolt11 = invoice({ payeeTags: [pubOf(ROBIN_KEY), pubOf(STRANGER_KEY)] });
    const host = stubHost({ messages_list: () => [msg('two-n', bolt11), msg('bad-n', invoice({ payeeTags: [pubOf(STRANGER_KEY)] }))] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="bad-n"] [data-request-plain]')).not.toBeNull());
    for (const id of ['two-n', 'bad-n']) {
      expect($(`[data-message="${id}"] [data-request-card]`)).toBeNull();
      expect($(`[data-message="${id}"] [data-payee]`)).toBeNull();
      expect(text(`[data-message="${id}"] [data-request-plain]`)).toBe('Looks like an invoice, but it is not a valid one.');
    }
    // The two-n body never reached the host; the single bad n did and was refused.
    expect(host.used('invoice_amount').map((c) => c.args)).toEqual([{ bolt11: invoice({ payeeTags: [pubOf(STRANGER_KEY)] }) }]);
    // Pasted into Pay, the host refuses it: no amount, no review, no node named.
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    type('[data-pay-invoice]', bolt11);
    await vi.waitFor(() => expect(text('[data-composer]')).toContain('That is not a valid Lightning invoice.'));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-send]')!.click();
    expect($('[data-pay-review]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  // A typed pubkey in Robin's thread is not Robin's node either.
  it('the Direct review names the typed node, not verified as the contact, not "Pay Robin"', async () => {
    const stranger = pubOf(STRANGER_KEY);
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Direct')!.click();
    await vi.waitFor(() => expect($('[data-pay-pubkey]')).not.toBeNull());
    type('[data-pay-amount]', '21');
    type('[data-pay-pubkey]', stranger);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect(text('[data-pay-review] .pay-review-title')).toBe('Pay a Lightning node directly');
    expect(text('[data-pay-review] [data-payee]')).toBe(`Pays ${stranger.slice(0, 8)}…${stranger.slice(-4)}. The app can’t tell whose it is.`);
    expect($('[data-pay-review] [data-payee]')!.getAttribute('data-payee')).toBe('direct');
    expect(text('[data-pay-review]')).not.toContain('Pay Robin');
    expect(host.used('payment_keysend')).toHaveLength(0);
  });

  it('the pay card says a limit before its review, and no payment is tried', async () => {
    const grant = { expires_at_ms: Date.now() + 86_400_000, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000 };
    const budget = {
      paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }], rows: [],
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: WINDOW, node_grant: grant,
    };
    const host = stubHost({ budget_status: () => budget });
    host.spend.v = openView();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($('[data-composer-mode="pay"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Direct')!.click();
    await vi.waitFor(() => expect($('[data-pay-pubkey]')).not.toBeNull());
    type('[data-pay-amount]', '5000');
    type('[data-pay-pubkey]', pubOf(STRANGER_KEY));
    await vi.waitFor(() => expect(text('[data-pay-precheck]')).toBe('One payment can be at most 700 sats.'));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-send]')!.click();
    expect($('[data-pay-review]')).toBeNull();
    expect(host.used('payment_keysend')).toHaveLength(0);
  });

  // After paying, the card says so and offers no second Pay.
  it('marks a paid card by payment hash, including a re-cased copy, and keeps other cards payable', async () => {
    const bolt11 = invoice();
    const other = invoice({ purpose: 'second round', hashByte: 8 });
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11), msg('in-2', `lightning:${bolt11.toUpperCase()}`), msg('in-3', other)] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-3"] [data-request-card]')).not.toBeNull());
    for (const id of ['in-1', 'in-2', 'in-3']) expect($(`[data-message="${id}"] [data-request-card]`)!.getAttribute('data-request-status')).toBe('payable');
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-paid]')).not.toBeNull());
    expect(text('[data-message="in-1"] [data-request-paid]')).toMatch(/^Paid at \d\d:\d\d\.$/);
    for (const id of ['in-1', 'in-2']) {
      expect($(`[data-message="${id}"] [data-request-card]`)!.getAttribute('data-request-status')).toBe('settled');
      expect($(`[data-message="${id}"] [data-request-pay]`)).toBeNull();
    }
    expect($('[data-message="in-3"] [data-request-pay]')).not.toBeNull();
    expect(host.used('payment_pay')).toHaveLength(1);
  });

  it.each([
    ['pending', 'unresolved'],
    ['inflight', 'unresolved'],
    ['failed', 'payable'],
  ])('a %s payment leaves the card %s', async (status, shown) => {
    const host = stubHost({
      messages_list: () => [msg('in-1', invoice())],
      payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, status, paid_at_ms: Date.now() }),
    });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="payment"]')).not.toBeNull());
    expect($('[data-request-card]')!.getAttribute('data-request-status')).toBe(shown);
    expect($('[data-request-pay]') === null).toBe(shown !== 'payable');
    // Not settled: the card says so and offers the check, never a second Pay.
    expect($('[data-request-unresolved]')?.textContent ?? null).toBe(shown === 'payable' ? null : 'This payment is not settled yet. Do not pay again.');
  });

  // A retained readmission quote raises the message price.
  // Send in chat must show that price from Request mode, send at most it,
  // and a new quote must wait for another explicit Send.
  it('Send in chat shows the readmission total it sends, and a changed quote needs another Send', async () => {
    const first = { admission_msat: 1000, message_msat: 2000, max_routing_fee_msat: 10_000, total_msat: 13_000, quoted: true };
    const raised = { admission_msat: 11_000, message_msat: 2000, max_routing_fee_msat: 10_000, total_msat: 23_000, quoted: true };
    let n = 0;
    const host = stubHost({
      message_send: (args) => {
        n++;
        if (n === 1) throw { code: 'readmission_quoted', message: 'Not sent - nothing was paid. This contact asks for admission again.', admission: first };
        if (n === 2) throw { code: 'readmission_quoted', message: 'Not sent - nothing was paid. This contact asks for admission again.', admission: raised };
        return { message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, readmission_msat: 11_000,
          max_routing_fee_msat: 0, total_msat: 13_000, sent_at_ms: Date.now() };
      },
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi again');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-readmission-quote]')).not.toBeNull());

    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    type('[data-request-amount]', '21');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    // The button shows the price this press may pay: the readmission total.
    expect(text('[data-send-in-chat]')).toBe('Send in chat · 13 sats');
    $<HTMLButtonElement>('[data-send-in-chat]')!.click();
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    expect(host.used('message_send')[1].args).toMatchObject({ plaintext: invoice(), max_msat: 13_000 });

    // Their node now asks more: nothing more is sent until the owner presses Send at that price.
    await vi.waitFor(() => expect(text('[data-send-price]')).toBe('price went up to 23 sats, send?'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe(invoice());
    await new Promise((r) => setTimeout(r, 50));
    expect(host.used('message_send')).toHaveLength(2);
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(3));
    expect(host.used('message_send')[2].args).toMatchObject({ plaintext: invoice(), max_msat: 23_000 });
  });

  it('with spending locked, Pay prefills the invoice but shows no review and pays nothing', async () => {
    const host = stubHost({ messages_list: () => [msg('in-1', invoice())] });
    await openShell();
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-pay-invoice]')?.value).toBe(invoice()));
    await vi.waitFor(() => expect(text('[data-send]')).toBe('Send'));
    expect($('[data-pay-review]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  it('shows hostile, invalid, expired, wrong-network and zero-amount bodies without anything to pay', async () => {
    const hostile = invoice({ purpose: '<img src=x onerror="window.__pwned=1">\u202eyap ot\u202c' });
    const bodies: [string, string, string | null][] = [
      ['h', hostile, null],
      ['net', invoice({ hrp: 'lnbc210n' }), 'wrong_network'],
      ['zero', invoice({ hrp: 'lnbcrt' }), 'no_amount'],
      ['bad', invoice().slice(0, -3) + 'qqq', 'invalid'],
      ['mixed', `see ${invoice()}`, null],
    ];
    const expired = invoice({ at: NOW_S - 7200, hashByte: 9 });
    const host = stubHost({ messages_list: () => [...bodies.map(([id, body]) => msg(id, body)), msg('exp', expired), msg('out-1', invoice(), OWN)] });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="out-1"]')).not.toBeNull());

    // The hostile purpose is a card whose purpose is inert text.
    await vi.waitFor(() => expect($('[data-message="h"] [data-request-card]')).not.toBeNull());
    expect($('[data-message="h"] img')).toBeNull();
    expect(text('[data-message="h"] [data-request-purpose]')).toBe('For: <img src=x onerror="window.__pwned=1"> yap ot');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();

    for (const [id, body, reason] of bodies.slice(1)) {
      expect($(`[data-message="${id}"] [data-request-card]`)).toBeNull();
      expect(text(`[data-message="${id}"] .bubble`)).toBe(body);
      expect($(`[data-message="${id}"] [data-request-plain]`)?.getAttribute('data-request-plain') ?? null).toBe(reason);
    }
    // An expired request keeps its card: it says so, offers no Pay and never prints the invoice.
    await vi.waitFor(() => expect($('[data-message="exp"] [data-request-expired]')).not.toBeNull());
    expect(text('[data-message="exp"] [data-request-expired]')).toMatch(/^This request has expired\. Ask Robin for a new one\.$/);
    expect($('[data-message="exp"] [data-request-pay]')).toBeNull();
    expect(text('[data-message="exp"]')).not.toContain('lnbcrt');
    expect(text('[data-message="net"] [data-request-plain]')).toBe('This invoice is for another Bitcoin network.');
    // Our own sent request: what was asked, no Pay, never its text.
    expect($('[data-message="out-1"] [data-request-card]')).toBeNull();
    expect(text('[data-message="out-1"] [data-own-request]')).toMatch(/^Your payment request to Robin21 sats.*For: dinner/);
    expect(text('[data-message="out-1"]')).not.toContain('lnbcrt');
    expect($('[data-message="out-1"] [data-request-plain]')).toBeNull();
    // Only the bodies that passed the shape filter were read by the host: exactly these two, side by side, so in either order.
    expect(host.used('invoice_amount').map((c) => (c.args as { bolt11: string }).bolt11).sort()).toEqual([expired, hostile].sort());
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  it.each([null, 'future-network', 'signet'])('refuses a mainnet invoice for unknown or remote signet network %s', async network => {
    const host = stubHost({ messages_list: () => [msg('in-1', invoice({ hrp: 'lnbc210n' }))] }, network);
    await openShell();
    await vi.waitFor(() => expect(text('[data-message="in-1"] [data-request-plain]')).toBe('This invoice is for another Bitcoin network.'));
    expect($('[data-message="in-1"] [data-request-card]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(0);
  });
  // Card and confirm show only the host's decode.
  it('card and confirm show the host’s payee and amount, and pay its canonical invoice', async () => {
    const hostPayee = pubOf(STRANGER_KEY);
    const signedByRobin = invoice({ purpose: 'dinner' });
    const host = stubHost({
      messages_list: () => [msg('in-1', `lightning:${signedByRobin.toUpperCase()}`)],
      // Whatever a local decoder would recover, the host's answer is what is shown.
      invoice_amount: (args) => ({ ...hostDecode(args!.bolt11 as string), payee: hostPayee, amount_msat: 22_000, description: 'host says lunch' }),
    });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-request-card]')).not.toBeNull());
    const short = `${hostPayee.slice(0, 8)}…${hostPayee.slice(-4)}`;
    expect($('[data-request-card]')!.getAttribute('data-request-msat')).toBe('22000');
    expect(text('[data-request-purpose]')).toBe('For: host says lunch');
    expect(text('[data-request-card] [data-payee]')).toBe(`The app can’t tell who this bill is from. It pays ${short}.`);
    expect(text('[data-request-card]')).not.toContain(pubOf(ROBIN_KEY).slice(0, 8));

    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect(text('[data-pay-review] [data-payee]')).toBe(`The app can’t tell who this bill is from. It pays ${short}.`);
    expect(text('[data-review-amount]')).toBe('22 sats');
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    // The canonical string the host returned, not the prefixed upper-case body.
    expect(host.used('payment_pay')[0].args).toEqual({ bolt11: signedByRobin, amount_msat: 22_000, max_msat: 27_000 });
  });

  it('until the host answers, a received invoice has no card, amount or payee', async () => {
    let answer: (v: InvoiceAmount) => void = () => {};
    const bolt11 = invoice();
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11)], invoice_amount: () => new Promise<InvoiceAmount>((r) => { answer = r; }) });
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect(host.used('invoice_amount')).toHaveLength(1));
    expect($('[data-request-card]')).toBeNull();
    expect($('[data-payee]')).toBeNull();
    expect(text('[data-message="in-1"] .bubble')).toBe('Payment request');
    answer(hostDecode(bolt11));
    await vi.waitFor(() => expect($('[data-request-card] [data-payee]')).not.toBeNull());
  });

  it('non-canonical encodings: no card, no payee, no review, nothing paid', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIXTURE_NOW });
    try {
      const refusal = { code: 'invalid', message: 'This invoice is not in its standard encoding, so the app cannot be sure who it pays. Ask for a fresh invoice.' };
      const host = stubHost({
        messages_list: () => NONCANONICAL.map((b, i) => msg(`nc-${i}`, b)),
        // What the real host returns for each (act.rs: a_non_canonical_encoding_is_refused_whatever_its_signer).
        invoice_amount: () => { throw refusal; },
      });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-message="nc-2"] [data-request-plain]')).not.toBeNull());
      NONCANONICAL.forEach((b, i) => {
        expect($(`[data-message="nc-${i}"] [data-request-card]`)).toBeNull();
        expect(text(`[data-message="nc-${i}"] .bubble`)).toBe(b);
        expect(text(`[data-message="nc-${i}"] [data-request-plain]`)).toBe('Looks like an invoice, but it is not a valid one.');
      });
      expect($('[data-payee]')).toBeNull();
      expect(mount.textContent).not.toMatch(/Lightning node 0[23]/);

      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      type('[data-pay-invoice]', NONCANONICAL[0]);
      await vi.waitFor(() => expect(text('[data-composer]')).toContain('not in its standard encoding'));
      $<HTMLButtonElement>('[data-send]')!.click();
      expect($('[data-pay-review]')).toBeNull();
      expect(mount.textContent).not.toContain(CANONICAL_PAYEE.slice(0, 8));
      expect(host.used('payment_pay')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // ---- on the box's own Mac (one approval per payment, payOnce.ts) ----

  const PAY_CAP = 'owner_device_approval_pay_invoice_v1';
  /** A box started on this Mac: its capabilities as given. */
  const oneMac = (caps: string[], more: Record<string, Reply> = {}) => ({
    node_status: () => ({ ready: true, node_id: OWN, error: null, local_owner: true }),
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
      network: 'regtest', capabilities: caps,
    }),
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    ...more,
  });
  const closeShell = () => { dispose?.(); dispose = undefined; mount.remove(); vi.unstubAllGlobals(); };
  const tried = () => JSON.parse(localStorage.getItem('bitsov.payment-records.v1') ?? '{}')[OWN]?.tried ?? {};

  it.each([
    ['en', 'Your box can’t pay requests yet. Another wallet can pay it: scan the code or copy the request.'],
    ['da', 'Din boks kan ikke betale anmodninger endnu. En anden tegnebog kan betale den: scan koden eller kopier anmodningen.'],
  ] as const)('%s: a box that cannot pay a request: the card offers no Pay, one line, and the code and copy for another wallet', async (locale, line) => {
    try {
      const bolt11 = invoice({ purpose: 'tacos' });
      const host = stubHost(oneMac(['owner_device_approval_v1'], { messages_list: () => [msg('in-1', bolt11)] }));
      await openShell();
      setLanguagePref(locale);
      await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-cannot]')).not.toBeNull());
      const card = $('[data-message="in-1"] [data-request-card]')!;
      expect(text('[data-message="in-1"] [data-request-cannot]')).toBe(line);
      expect(card.querySelector('[data-request-pay]')).toBeNull();
      expect(card.querySelector('[data-request-qr]')).not.toBeNull();
      expect(card.querySelector('[data-copy-invoice]')).not.toBeNull();
      // The request's text is never printed on the card.
      expect(card.textContent).not.toContain(bolt11);
      for (const cmd of ['payment_pay', 'payment_pay_once', 'spend_request']) expect(host.used(cmd), cmd).toHaveLength(0);
    } finally {
      setLanguagePref('en');
    }
  });

  it('with the capability the card’s Pay is one approval for exactly it, marked before it leaves', async () => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    let seenBefore: unknown = null;
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: (args) => {
        // Saved before the payment leaves: a restart now never offers it as unpaid.
        seenBefore = tried()[hash];
        return { method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, fee_paid_msat: 3, status: 'settled', paid_at_ms: Date.now() };
      },
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    expect($('[data-message="in-1"] [data-request-cannot]')).toBeNull();
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    expect(host.used('payment_pay_once')[0].args).toEqual({ bolt11, amount_msat: 21_000, max_msat: 26_000, lang: 'en' });
    expect(host.used('payment_pay')).toHaveLength(0);
    expect(seenBefore).not.toBeNull();
    // Settled: the attempt stays until the box's record says "paid".
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(Object.keys(tried()[hash] ?? {})).toHaveLength(1);
  });

  it.each([
    ['inflight', 'unresolved', 'Betalingen er ikke afklaret. Betal ikke igen.'],
    ['settled', 'settled', null],
    ['failed', 'payable', null],
  ] as const)('its own payment under way is said calmly until the host has answered (%s), and Pay never comes back in between', async (status, end, line) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    let answer!: () => void;
    // The box already lists the payment as open: still this page's own, and not unclear.
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_records: () => [{ payment_hash: hash, direction: status === 'inflight' && host.used('payment_pay_once').length ? 'sent' : null, state: status === 'inflight' && host.used('payment_pay_once').length ? 'open' : 'none', amount_msat: 21_000, at_ms: null }],
      payment_pay_once: (args) => new Promise((r) => { answer = () => r({ method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, status, paid_at_ms: Date.now() }); }),
    }));
    await openShell();
    setLanguagePref('da');
    const card = () => $('[data-message="in-1"] [data-request-card]')!;
    const states: string[] = [];
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    const seen = new MutationObserver(() => states.push(card().getAttribute('data-request-status')!));
    seen.observe(card(), { attributes: true, childList: true, subtree: true });
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    await vi.waitFor(() => expect(card().getAttribute('data-request-status')).toBe('paying'));
    expect(card().querySelector('[data-request-paying]')!.textContent).toBe('Betalingen er i gang. Din boks svarer om lidt.');
    expect(card().querySelector('button')).toBeNull();
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
    expect(card().getAttribute('data-request-status')).toBe('paying');
    answer();
    await vi.waitFor(() => expect(card().getAttribute('data-request-status')).toBe(end));
    if (line) expect(card().querySelector('[data-request-unresolved]')!.textContent).toBe(line);
    seen.disconnect();
    // From the press on: paying, then the end. Never unclear, and never Pay, in between.
    expect([...new Set(states)].filter((s) => s !== 'payable' && s !== 'paying' && s !== end)).toEqual([]);
    if (end !== 'payable') expect(states.slice(states.indexOf('paying'))).not.toContain('payable');
    setLanguagePref('en');
  });

  it('a refusal proven unpaid takes this attempt away: the card offers Pay again', async () => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: () => { throw { code: 'pay_refused', message: 'This is more than may leave your box in the last 24 hours. Messages and payments count together. Nothing was paid.', reason: 'payment_limit_daily' }; },
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    await vi.waitFor(() => expect(tried()[hash]).toBeUndefined());
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('payable'));
  });

  // Touch ID never said yes, or this device could not sign: nothing was signed or
  // sent, so this attempt is proven unpaid and Pay comes back, also after a restart.
  it.each(['device_cancelled', 'device_unavailable', 'device_biometry', 'device_invalid', 'device_key', 'approval_forbidden'])(
    'one approval ended before signing (%s): the attempt is taken away and the card offers Pay again', async (code) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: () => { throw { code, message: 'Biometric approval was cancelled. Nothing was approved.' }; },
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    await vi.waitFor(() => expect(tried()[hash]).toBeUndefined());
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('payable'));
  });

  // The host's boundary (pay_once.rs, NotSent): every failure before the signed approval
  // is sent ends as one of these codes. Each must free this attempt on this route.
  const notSentCodes = (() => {
    const src = readFileSync('src-tauri/src/pay_once.rs', 'utf8');
    const list = /const NOT_SENT_KEPT: &\[&str\] = &\[([^\]]*)\]/.exec(src)![1];
    return ['not_dispatched', ...[...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])];
  })();

  it('every code the host gives before the approval is sent proves this attempt unpaid', () => {
    expect(notSentCodes.length).toBeGreaterThan(5);
    for (const code of notSentCodes) expect(provenUnpaid(code) || unsignedOnOneApproval(code), code).toBe(true);
  });

  // The host asks the box about its own open payment by itself (pay_once_watch) and tells
  // the page when that ends it: the card turns and messages go again, with no press on Check.
  it.each([
    ['settled', { ok: true, value: 'Paid: the box settled this payment.' }, 'settled'],
    ['failed', { ok: true, value: 'Not paid: the box says this payment failed.' }, 'used'],
    ['unknown', { ok: false, error: { code: 'payment_unknown_final', message: 'Your box can’t tell whether the payment went through. Ask the recipient before you pay again.' } }, 'unknown'],
  ] as const)('the host’s own check ends an open payment (%s): the card turns, and the next message goes without a press', async (_, said, shown) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    let box: PaymentRecord['state'] = 'none';
    let settledByHost = false;
    const HELD = { code: 'not_dispatched', message: 'An earlier payment from this Mac has no final result yet, so nothing new is sent or paid until your box knows how it ended. This was not sent. Nothing was paid.' };
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: (args) => {
        box = 'open';
        return { method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, fee_paid_msat: null, status: 'inflight', paid_at_ms: Date.now() };
      },
      payment_records: () => [{ payment_hash: hash, direction: box === 'none' ? null : 'sent', state: box, amount_msat: 21_000, at_ms: box === 'open' ? null : Date.now() }],
      message_send: (args) => {
        if (box === 'open' && !settledByHost) throw HELD;
        return { message_id: 'sent-2', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
    }));
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('unresolved'));
    // Held: it says the app asks by itself.
    await vi.waitFor(() => expect(text('[data-message="in-1"] [data-request-held]')).toContain('The app asks your box again by itself.'));
    // While open, a message waits: a press sends nothing.
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    await vi.waitFor(() => expect($('[data-send]')!.classList.contains('send-btn')).toBe(true));
    type('[data-composer] textarea', 'and one more');
    await new Promise((r) => setTimeout(r, 20));
    $<HTMLButtonElement>('[data-send]')!.click();
    await new Promise((r) => setTimeout(r, 50));
    expect(host.used('message_send')).toHaveLength(0);
    // The draft is kept for when the payment has ended.
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('and one more');
    // The host's own check: the box's record decides; the host let go of its record.
    box = shown === 'settled' ? 'settled' : shown === 'used' ? 'failed' : 'open';
    settledByHost = true;
    host.emitSettled(said);
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe(shown));
    expect($('[data-message="in-1"] [data-request-held]')).toBeNull();
    // No press: the page never asked, never paid again.
    expect(host.used('spend_reconcile')).toHaveLength(0);
    expect(host.used('payment_pay_once')).toHaveLength(1);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args!.plaintext).toBe('and one more');
    expect(host.used('message_send')[0].args!.recipient).toBe(A);
  });

  // The host asks at once when it starts and says what it found once. An answer that came
  // before the page listened is not lost: once it listens, the page reads the truth itself
  // (read only: the box's records and the host's own word on whether it holds a record).
  const budgetView = (open_record: string | null) => ({
    paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
    preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }], rows: [],
    autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: WINDOW, node_grant: null, open_record,
  });
  it.each([
    ['settled', 'settled' as const, null, 'settled'],
    ['failed', 'failed' as const, null, 'used'],
    ['unknown', 'none' as const, null, 'unresolved'],
    ['still open', 'open' as const, 'rec-1', 'unresolved'],
  ])('ended before the page listened (%s): after a restart the card follows the box and the host, with no press', async (_, after, held, shown) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    let box: PaymentRecord['state'] = 'none';
    let open: string | null = null;
    const listens = () => host.used('plugin:event|listen').filter((c) => c.args!.event === 'pay-once-settled').length;
    // The host's answer comes before the second shell listens: until then the box is read as it was.
    let restarted = false;
    const seen = (): PaymentRecord['state'] => (restarted && listens() < 2 ? 'open' : box);
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: (args) => {
        box = 'open';
        open = 'rec-1';
        return { method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, fee_paid_msat: null, status: 'inflight', paid_at_ms: Date.now() };
      },
      payment_records: () => { const st = seen(); return [{ payment_hash: hash, direction: st === 'none' ? null : 'sent', state: st, amount_msat: 21_000, at_ms: st === 'open' ? null : Date.now() }]; },
      budget_status: () => budgetView(open),
    }));
    host.spend.v = openView();
    await openShell(false);
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('unresolved'));
    // The host ended (or kept) its record while the app restarted.
    box = after;
    open = held;
    restarted = true;
    await restart(false);
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe(shown));
    await new Promise((r) => setTimeout(r, 30));
    expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe(shown);
    if (held) expect(text('[data-message="in-1"] [data-request-held]')).toContain('wait too');
    else expect($('[data-message="in-1"] [data-request-held]')).toBeNull();
    // Read only: nothing was checked, paid again or said.
    expect(host.used('spend_reconcile')).toHaveLength(0);
    expect(host.used('payment_pay_once')).toHaveLength(1);
  });

  it('nothing open: reading the truth after listening changes nothing and says nothing', async () => {
    const host = stubHost({ budget_status: () => budgetView(null) });
    host.spend.v = openView();
    await openShell(false);
    await vi.waitFor(() => expect(host.used('plugin:event|listen').some((c) => c.args!.event === 'pay-once-settled')).toBe(true));
    await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(host.used('spend_reconcile')).toHaveLength(0);
    expect($('[data-spend-reconcile]')).toBeNull();
    expect(mount.textContent).not.toMatch(/No payment waiting|No pending spend|accounted/i);
  });

  async function payCard(bolt11: string, fail: { code: string; message: string }) {
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: () => { throw fail; },
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
  }
  async function restart(cost = true) {
    dispose?.();
    mount.remove();
    await openShell(cost);
  }

  // The connection to the box dropped during the ask or the read after it: nothing was
  // signed or sent. Pay comes back, and stays back after a restart.
  it('lost before the approval was sent (not_dispatched): Pay again, also after a restart', async () => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    await payCard(bolt11, { code: 'not_dispatched', message: 'Could not reach your box. Nothing was paid.' });
    await vi.waitFor(() => expect(tried()[hash]).toBeUndefined());
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('payable'));
    await restart();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('payable'));
    expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull();
  });

  // From the send onwards a lost answer proves nothing: the card never offers Pay again
  // on its own, also after a restart.
  it.each(['spend_unknown', 'node'])('lost once the approval was sent (%s): no Pay, also after a restart', async (code) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    await payCard(bolt11, { code, message: 'The payment went to your box, but its result did not come back. Do not pay again: the app checks it with your box.' });
    await new Promise((r) => setTimeout(r, 20));
    expect(Object.keys(tried()[hash] ?? {})).toHaveLength(1);
    expect($('[data-message="in-1"] [data-request-pay]')).toBeNull();
    await restart();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')).not.toBeNull());
    expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).not.toBe('payable');
    expect($('[data-message="in-1"] [data-request-pay]')).toBeNull();
  });

  // The box takes this Mac's own approval of a payment only while it is the box's one
  // owner device. With another one enrolled, Pay is not offered and the reason is the true one.
  it.each([
    ['en', 'Another device of yours also approves for your box, so this Mac can’t pay a request on its own.'],
    ['da', 'En anden af dine enheder godkender også for din boks, så denne Mac kan ikke betale en anmodning alene.'],
  ] as const)('%s: another owner device enrolled: no Pay, its own reason, and the box is never asked', async (lang, line) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const host = stubHost(oneMac(['owner_device_approval_v1', 'owner_device_approval_local_self_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      owner_device_keys: () => ({ device_approvals: 'enabled', local_owner_device: true, owner_device_count: 2, device_keys: [], owner_key_cooldown_until: null, self_approval_cooldown_until: null }),
      payment_pay_once: () => { throw { code: 'node', message: 'never asked' }; },
    }));
    await openShell();
    setLanguagePref(lang);
    try {
      await vi.waitFor(() => expect(text('[data-message="in-1"] [data-request-cannot]')).toContain(line));
      expect($('[data-message="in-1"] [data-request-pay]')).toBeNull();
      expect(text('[data-message="in-1"]')).not.toMatch(/weekly budget|ugebudget/);
      expect(host.used('payment_pay_once')).toHaveLength(0);
    } finally {
      setLanguagePref('en');
    }
  });

  it('one owner device: Pay is offered as before', async () => {
    const bolt11 = invoice({ purpose: 'tacos' });
    stubHost(oneMac(['owner_device_approval_v1', 'owner_device_approval_local_self_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      owner_device_keys: () => ({ device_approvals: 'enabled', local_owner_device: true, owner_device_count: 1, device_keys: [], owner_key_cooldown_until: null, self_approval_cooldown_until: null }),
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    expect($('[data-message="in-1"] [data-request-cannot]')).toBeNull();
  });

  it('a device code on another route stays as it was: not proof by itself', () => {
    expect(provenUnpaid('device_cancelled')).toBe(false);
  });

  it.each([
    // The pause counts only while the box runs: hours, never a date. The box runs on this Mac here, so it must stay awake.
    ['en', true, 'Your box’s key was changed recently. For safety your box must run for about another 72 hours before you can pay requests again. Your Mac must be on and awake meanwhile. You can still write and call if your budget is open.'],
    ['da', true, 'Boksens nøgle er skiftet for nylig. Af sikkerhedsgrunde skal din boks køre i omkring 72 timer endnu, før du kan betale regninger igen. Mac’en skal være tændt og vågen imens. Du kan stadig skrive og ringe, hvis dit budget er åbent.'],
    ['en', false, 'Your box’s key was changed recently. For safety your box must first run for up to three days before you can pay requests again. Your Mac must be on and awake meanwhile. You can still write and call if your budget is open.'],
    ['da', false, 'Boksens nøgle er skiftet for nylig. Af sikkerhedsgrunde skal din boks først køre i op til tre døgn, før du kan betale regninger igen. Mac’en skal være tændt og vågen imens. Du kan stadig skrive og ringe, hvis dit budget er åbent.'],
  ] as const)('a recent key change (%s, end time read: %s): the app’s own words, in hours the box must still run, and no attempt left', async (lang, readable, words) => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    const until = Math.floor(Date.now() / 1000) + 3 * 86_400;
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: () => { throw { code: 'approval_key_cooldown', message: 'raw box words', reason: 'approval_key_cooldown' }; },
      owner_device_keys: () => {
        if (!readable) throw { code: 'node', message: 'connection lost' };
        return { device_approvals: 'enabled', owner_device_count: 1, device_keys: [], owner_key_cooldown_until: null, self_approval_cooldown_until: until };
      },
    }));
    await openShell();
    setLanguagePref(lang);
    try {
      await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
      $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
      await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
      $<HTMLButtonElement>('[data-pay-confirm]')!.click();
      await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
      const expected = words;
      await vi.waitFor(() => expect(mount.textContent!.replace(/\u202f|\u00a0/g, ' ')).toContain(expected.replace(/\u202f|\u00a0/g, ' ')));
      expect(mount.textContent).not.toContain('raw box words');
      // Proven unpaid: no attempt is left, and Pay is offered again later.
      await vi.waitFor(() => expect(tried()[hash]).toBeUndefined());
    } finally {
      setLanguagePref('en');
    }
  });

  it('the box’s final “unknown”: the card never offers Pay again, also after a check finds nothing in the wallet', async () => {
    const bolt11 = invoice({ purpose: 'tacos' });
    const hash = hostDecode(bolt11).payment_hash;
    const host = stubHost(oneMac(['owner_device_approval_v1', PAY_CAP], {
      messages_list: () => [msg('in-1', bolt11)],
      payment_pay_once: () => { throw { code: 'payment_unknown_final', message: 'Your box can’t tell whether the payment went through. Ask the recipient before you pay again.' }; },
    }));
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-message="in-1"] [data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    await vi.waitFor(() => expect(text('[data-message="in-1"] [data-request-unknown]')).toBe('Your box can’t tell whether the payment went through. Ask the recipient before you pay again.'));
    expect($('[data-message="in-1"] [data-request-pay]')).toBeNull();
    // Kept on this device as unknown, whatever the wallet's record says (here: nothing).
    expect(JSON.parse(localStorage.getItem('bitsov.payment-records.v1') ?? '{}')[OWN].unknown[hash]).toBeTypeOf('number');
    setLanguagePref('da');
    try {
      await vi.waitFor(() => expect(text('[data-message="in-1"] [data-request-unknown]')).toBe('Boksen kan ikke se, om betalingen gik igennem. Spørg modtageren, før du betaler igen.'));
    } finally {
      setLanguagePref('en');
    }
  });

  it('a request expires by the box’s clock from the same read, not this computer’s', async () => {
    const bolt11 = invoice({ purpose: 'tacos', expiry: 3600 });
    const ahead = (ms: number): Reply => (args) => (args!.bolt11 as string[]).map((b) => ({ ...noRecord(hostDecode(b).payment_hash), box_now_ms: Date.now() + ms }));
    // The box is two hours ahead: its request has run out there.
    stubHost({ messages_list: () => [msg('in-1', bolt11)], payment_records: ahead(2 * 3_600_000) });
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('expired'));
    expect($('[data-message="in-1"] [data-request-pay]')).toBeNull();
    closeShell();
    // The same box on time: payable. And a box that names no time: this computer's clock.
    for (const read of [ahead(0), undefined]) {
      stubHost({ messages_list: () => [msg('in-1', bolt11)], ...(read ? { payment_records: read } : {}) });
      await openShell();
      await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')!.getAttribute('data-request-status')).toBe('payable'));
      closeShell();
    }
  });
});

describe('a request in chat under the funding guards', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  // Invoices made by earlier tests stay open in the app's log and would take from the room.
  beforeEach(() => resetActivityLog());

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }
  const request = (sats: string) => {
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    type('[data-request-amount]', sats);
    $<HTMLButtonElement>('[data-send]')!.click();
  };

  it('no saved phrase on this Mac: the chat shows the same line, note and button as Receive', async () => {
    assumeWordsSavedForTests(false);
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    request('21');
    await vi.waitFor(() => expect($('[data-composer] [data-fund-words]')).not.toBeNull());
    expect(text('[data-composer] [data-fund-words]')).toContain('Save your recovery phrase first. Then you can add money.');
    expect($('[data-composer] [data-fund-words-note]')).not.toBeNull();
    expect($('[data-composer-note]')).toBeNull();
    expect(host.used('invoice_create')).toHaveLength(0);
    $<HTMLButtonElement>('[data-composer] [data-fund-words-saved]')!.click();
    await vi.waitFor(() => expect($('[data-composer] [data-fund-words]')).toBeNull());
    expect(wordsRecorded(OWN)).toBe(true);
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(host.used('invoice_create')).toHaveLength(1));
  });

  it('cap on: a request above the ceiling makes no invoice, says how much fits, and keeps the typed amount', async () => {
    vi.stubEnv('VITE_BETA_FUNDING_CAP_SATS', '50000');
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    request('60000');
    // 1,000 sats held: 49,000 left under the ceiling.
    await vi.waitFor(() => expect(text('[data-composer-note]')).toContain('No invoice was made. There is room for at most 49,000 sats now.'));
    expect(host.used('invoice_create')).toHaveLength(0);
    expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('60000');
    // The amount it named is made as typed.
    request('49000');
    await vi.waitFor(() => expect(host.used('invoice_create')).toHaveLength(1));
    expect(host.used('invoice_create')[0].args!.amount_msat).toBe(49_000_000);
  });

  it('cap on: a request under what is left says nothing about the ceiling', async () => {
    vi.stubEnv('VITE_BETA_FUNDING_CAP_SATS', '50000');
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    request('21');
    await vi.waitFor(() => expect(host.used('invoice_create')).toHaveLength(1));
    expect(host.used('invoice_create')[0].args!.amount_msat).toBe(21_000);
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    expect(text('[data-composer-note]')).not.toContain('room for at most');
  });
});

describe('test money in the app, from the box\'s own network', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.unstubAllGlobals(); });
  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }

  const openWallet = async () => {
    $<HTMLButtonElement>('[data-profile]')!.click();
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-page] [data-wallet-balance]')).not.toBeNull());
  };

  it.each([['signet', 'lntbs210n'], ['testnet', 'lntb210n'], ['regtest', 'lnbcrt210n']])('%s: the request card, the pay panel and the wallet say "Test money"; a message price does not', async (network, hrp) => {
    const bolt11 = invoice({ hrp, purpose: 'tacos' });
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11), msg('in-2', 'hello')] }, network);
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card] [data-test-money]')).not.toBeNull());
    expect($('[data-message="in-1"] [data-request-card] [data-test-money]')!.textContent).toBe('Test money');
    // A message and its price stamp carry no mark.
    expect($('[data-message="in-2"]')!.querySelector('[data-test-money]')).toBeNull();
    // A pasted invoice: its amount carries the mark while it is read, before any review.
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    const paste = $<HTMLTextAreaElement>('[data-pay-invoice]')!;
    paste.value = bolt11;
    paste.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect($('[data-pay-invoice-amount="21000"]')).not.toBeNull());
    expect($('[data-pay-invoice-amount]')!.parentElement!.querySelector('[data-test-money]')?.textContent).toBe('Test money');
    $<HTMLButtonElement>('[data-composer-close]')!.click();
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-composer] [data-test-money]')).not.toBeNull());
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="payment"] [data-test-money]')).not.toBeNull());
    await openWallet();
    expect($('[data-wallet-page] [data-wallet-balance] [data-test-money]')!.textContent).toBe('Test money');
    expect($('[data-wallet-page] [data-test-money-first]')!.textContent).toBe('This is test money. It is worth nothing and cannot be cashed out.');
    $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-receive] > [data-test-money]')).not.toBeNull());
    expect(mount.textContent).not.toMatch(/(?<!\p{L})kr\.?(?!\p{L})|DKK|EUR|€/u);
  });

  it('mainnet: no test mark anywhere, on the card, the pay panel, the wallet or Receive', async () => {
    const bolt11 = invoice({ hrp: 'lnbc210n', purpose: 'tacos' });
    const host = stubHost({ messages_list: () => [msg('in-1', bolt11)] }, 'mainnet');
    host.spend.v = openView();
    await openShell();
    await vi.waitFor(() => expect($('[data-message="in-1"] [data-request-card]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="payment"]')).not.toBeNull());
    await openWallet();
    $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
    expect(mount.querySelector('[data-test-money], [data-test-money-first]')).toBeNull();
    expect(mount.textContent).not.toMatch(/Test money|Testpenge/);
  });

  it('unknown network, or a reading from another box: neither claim', async () => {
    for (const overview of [undefined, { node_id: 'f'.repeat(64), network: 'signet' }]) {
      const host = stubHost(overview ? {
        node_overview: () => ({ node_id: overview.node_id, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
          lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), network: overview.network }),
      } : {}, null);
      host.spend.v = openView();
      await openShell();
      await openWallet();
      $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
      await vi.waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
      expect(mount.querySelector('[data-test-money], [data-test-money-first]')).toBeNull();
      dispose?.(); dispose = undefined; mount.remove(); vi.unstubAllGlobals();
    }
  });
});

