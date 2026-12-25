// Mesh surf v0 (genome docs/design/MESH-SURF-V0.md): a contact's whole static
// site, fetched as one paid porch read of `/surf.json`. The host has already
// checked the bundle and cleaned every page; this module reads it again with
// the same limits, and resolves links between its pages so moving between
// them happens here, with no further read and no payment. A link that names
// anything outside the bundle is shown, never opened.

import { porchPath } from './porchText';

/** Genome `SURF_BUNDLE_PATH`. */
export const SURF_PATH = '/surf.json';
/** Genome `SURF_INDEX_PATH`, `MAX_SURF_PAGES`. */
export const SURF_INDEX = '/index.md';
export const MAX_SURF_PAGES = 32;

export type SurfPage = { path: string; kind: 'markdown' | 'text'; body: string };
export type SurfBundle = { title: string; pages: SurfPage[] };

/** The reader is built in only when `VITE_MESH_SURF` is `1` (off by default). */
export type SurfEnv = { VITE_MESH_SURF?: string };
export const meshSurfOn = (env: SurfEnv = import.meta.env as SurfEnv) => env.VITE_MESH_SURF === '1';

/** A host-checked bundle, or null when it is not one this reader shows. */
export function parseSurf(json: string): SurfBundle | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const { v, title, pages } = raw as { v?: unknown; title?: unknown; pages?: unknown };
  if (v !== 0 || typeof title !== 'string' || !Array.isArray(pages)) return null;
  if (pages.length === 0 || pages.length > MAX_SURF_PAGES) return null;
  const seen = new Set<string>();
  const out: SurfPage[] = [];
  for (const p of pages as unknown[]) {
    if (!p || typeof p !== 'object') return null;
    const { path, content_type, body } = p as Record<string, unknown>;
    if (typeof path !== 'string' || typeof body !== 'string' || porchPath(path) !== path) return null;
    const kind = content_type === 'text/markdown' && path.endsWith('.md') ? 'markdown'
      : content_type === 'text/plain' && path.endsWith('.txt') ? 'text' : null;
    if (!kind || seen.has(path)) return null;
    seen.add(path);
    out.push({ path, kind, body });
  }
  if (out[0].path !== SURF_INDEX) return null;
  return { title, pages: out };
}

/**
 * The bundle page a link names (`about.md`, `/about.md`, `./about.md`, with or
 * without a `#section`), or null: an outside link is never followed.
 */
export function surfTarget(url: string, bundle: SurfBundle): string | null {
  const bare = url.trim().replace(/#.*$/, '').replace(/^\.\//, '');
  if (!bare || /^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith('//')) return null;
  const path = porchPath(bare);
  return path && bundle.pages.some((p) => p.path === path) ? path : null;
}
