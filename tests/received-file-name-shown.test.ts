import { describe, expect, it } from 'vitest';
import { attachmentOf, fileNameOf } from '../src/control/voice';

// The name on a file's card comes from the sender. It must read as what it is:
// the same characters the save dialog's name (safe_save_name) replaces are replaced here.
const at = (code: number) => String.fromCodePoint(code);
const HIDDEN = [0x00ad, 0x061c, 0x180e, 0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2028, 0x2029, 0x2060, 0x2066, 0x2069, 0xfeff,
  0x034f, 0x115f, 0x1160, 0x2800, 0x3164, 0xffa0, 0xe0041, 0x0007];

describe('a received file name on its card', () => {
  it('cannot turn its own ending around', () => {
    const name = `report${at(0x202e)}fdp.exe`;
    expect(fileNameOf(name)).toBe('report_fdp.exe');
    expect(fileNameOf(`[file: ${name}]`)).toBe('report_fdp.exe');
    expect(fileNameOf(JSON.stringify({ filename: name }))).toBe('report_fdp.exe');
    expect(attachmentOf(JSON.stringify({ filename: name, data_b64: 'AAAA' }))?.name).toBe('report_fdp.exe');
  });
  it('shows a mark where a hidden character stood', () => {
    for (const code of HIDDEN) expect(fileNameOf(`a${at(code)}b.txt`), code.toString(16)).toBe('a_b.txt');
  });
  it('cannot push its ending out of view with spaces', () => {
    expect(fileNameOf(`invoice.pdf${' '.repeat(200)}.exe`)).toBe('invoice.pdf .exe');
    expect(fileNameOf(`invoice.pdf${at(0xa0)}${at(0x2003)}${at(0x3000)} .exe`)).toBe('invoice.pdf .exe');
  });
  it('leaves ordinary names alone', () => {
    for (const name of ['Kvittering for maj.pdf', 'æøå.txt', '日本語.txt', 'archive.tar.gz', '.env']) expect(fileNameOf(name)).toBe(name);
  });
});
