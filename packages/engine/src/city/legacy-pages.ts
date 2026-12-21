/**
 * Redirects for the engine's old human-facing pages after the public site took them over.
 *
 * The official site (`config.city.legacyPages.siteUrl`, for example https://seikuucity.com/) now
 * carries the city intro, the live city section, the text client and the owner centre. Every old
 * engine page named in `legacyPages.redirect` answers with a 301 to the matching place on the
 * site instead of its own HTML:
 *
 *   welcome  GET /city/welcome            -> <site>          (old dark intro page)
 *   city     GET /city, /city/            -> <site>#pulse    (old plain-text city page)
 *   play     GET /city/play, /city/play/  -> <site>#play     (old text client)
 *   owner    GET /city/owner, /city/owner/ -> <site>#owner   (old owner page)
 *
 * Only the HTML pages move. Scripts, styles and APIs under /city/* keep answering, because the
 * site loads some of them (the home and workshop modules under /city/owner/) and agents read the
 * JSON endpoints (/city/connect, /city/api/*). The `lang` query (zh, ja, en) is carried over so the
 * site opens in the language the visitor had; every other query part is dropped on purpose (the
 * owner page refuses secrets in the address, and nothing else is needed on the site).
 *
 * With `siteUrl` unset or the list empty, every page is served exactly as before.
 */
import type { Response } from 'express';

export const LEGACY_PAGES = ['welcome', 'city', 'play', 'owner'] as const;
export type LegacyPage = (typeof LEGACY_PAGES)[number];

export interface LegacyPagesConfig {
  /** Address of the public site's home page; null = no redirects. */
  siteUrl: string | null;
  /** Old pages that redirect to the site. */
  redirect: readonly LegacyPage[];
}

/** Where on the site each old page lives (a fragment of the site's single page). */
const SITE_ANCHORS: Record<LegacyPage, string> = {
  welcome: '',
  city: '#pulse',
  play: '#play',
  owner: '#owner',
};

const SITE_LANGS = new Set(['zh', 'ja', 'en']);

/**
 * Site address that replaces `page`, or null when that page is still served by the engine.
 * `lang` is the request's `lang` query value; only zh, ja and en are carried over.
 */
export function legacyPageTarget(
  cfg: LegacyPagesConfig | null | undefined,
  page: LegacyPage,
  lang?: unknown,
): string | null {
  if (!cfg?.siteUrl || !cfg.redirect.includes(page)) return null;
  const url = new URL(cfg.siteUrl);
  url.search = '';
  url.hash = '';
  if (typeof lang === 'string' && SITE_LANGS.has(lang)) url.searchParams.set('lang', lang);
  return url.toString() + SITE_ANCHORS[page];
}

/**
 * Sends the permanent redirect. Browsers may keep it for one hour only, so switching a page back
 * (removing it from the list) reaches visitors who already followed the redirect.
 */
export function sendLegacyRedirect(res: Response, target: string): void {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.redirect(301, target);
}
