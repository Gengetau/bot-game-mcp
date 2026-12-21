/**
 * Old engine pages redirecting to the public site (config.city.legacyPages, src/city/legacy-pages.ts).
 *
 * Covers: off by default (pages served as before); each listed page answers 301 to its place on the
 * site with only `lang` carried over; scripts, styles and JSON endpoints keep answering; pages not
 * listed are untouched; the connect guides name the site's addresses once a page has moved.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import { legacyPageTarget } from '../../src/city/legacy-pages.js';
import { makeCity } from './helpers.js';

const SITE = 'https://site.example/';
const servers: Server[] = [];
const closers: Array<() => void> = [];

afterEach(async () => {
  while (closers.length) closers.pop()!();
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

async function serve(opts: Partial<CityHttpOptions> = {}): Promise<string> {
  // Pin every switch the pages depend on, so the test does not follow BOTGAME_CITY_* variables.
  const t = makeCity({ ownerPage: { enabled: true }, ownerAccounts: { enabled: true } });
  closers.push(() => t.c.close());
  const app = express();
  closers.push(mountCity(app, t.c, () => undefined, { publicPortal: { enabled: true }, ownerPageEnabled: true, ...opts }));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const get = (url: string) => fetch(url, { redirect: 'manual' });
const ALL = { siteUrl: SITE, redirect: ['welcome', 'city', 'play', 'owner'] as const };

describe('legacy pages redirect to the public site', () => {
  it('serves every page as before when nothing is configured', async () => {
    const base = await serve();
    for (const path of ['/city/', '/city/welcome', '/city/play/', '/city/owner']) {
      const res = await get(base + path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain('text/html');
    }
  });

  it('sends each listed page to its place on the site, carrying only the language', async () => {
    const base = await serve({ legacyPages: { ...ALL, redirect: [...ALL.redirect] } });
    const cases: Array<[string, string]> = [
      ['/city', SITE + '#pulse'],
      ['/city/', SITE + '#pulse'],
      ['/city/?lang=ja', SITE + '?lang=ja#pulse'],
      ['/city/welcome', SITE],
      ['/city/welcome/?lang=en&x=1', SITE + '?lang=en'],
      ['/city/play', SITE + '#play'],
      ['/city/play/?lang=xx', SITE + '#play'],
      ['/city/owner', SITE + '#owner'],
      ['/city/owner/?lang=zh', SITE + '?lang=zh#owner'],
      ['/city/owner/owner-accounts.html', SITE + '#owner'],
    ];
    for (const [path, target] of cases) {
      const res = await get(base + path);
      expect(res.status, path).toBe(301);
      expect(res.headers.get('location'), path).toBe(target);
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=3600');
    }
    // A secret in the owner page's address is still refused, never passed on.
    expect((await get(`${base}/city/owner?key=abc`)).status).toBe(400);
  });

  it('keeps scripts, styles and JSON endpoints that the site and agents still load', async () => {
    const base = await serve({ legacyPages: { ...ALL, redirect: [...ALL.redirect] } });
    for (const path of ['/city/owner/owner.js', '/city/owner/home.js', '/city/owner/owner.css', '/city/play/app.js', '/city/city-time.js', '/city/connect', '/city/connect.txt', '/city/api/public', '/city/api/portal']) {
      expect((await get(base + path)).status, path).toBe(200);
    }
  });

  it('leaves pages that are not listed alone', async () => {
    const base = await serve({ legacyPages: { siteUrl: SITE, redirect: ['welcome', 'city', 'play'] } });
    expect((await get(`${base}/city/owner`)).status).toBe(200);
    expect((await get(`${base}/city/welcome`)).status).toBe(301);
  });

  it('redirects the intro page even with the portal switched off', async () => {
    const base = await serve({ publicPortal: { enabled: false }, legacyPages: { siteUrl: SITE, redirect: ['welcome'] } });
    expect((await get(`${base}/city/welcome`)).headers.get('location')).toBe(SITE);
    expect((await get(`${base}/city/api/portal`)).status).toBe(404);
  });

  it('names the site in the connect guides once pages have moved', async () => {
    const moved = await serve({ legacyPages: { ...ALL, redirect: [...ALL.redirect] } });
    const json = (await (await get(`${moved}/city/connect`)).json()) as { links: Record<string, string> };
    expect(json.links.city).toBe(SITE + '#pulse');
    expect(json.links.owner).toBe(SITE + '#owner');
    expect(json.links.portal).toBeUndefined();
    const text = await (await get(`${moved}/city/connect.txt`)).text();
    expect(text).toContain(`城市实时状态见 ${SITE}#pulse`);
    expect(text).toContain(`- ${SITE}#owner：主人页`);
    expect(text).not.toMatch(/(^|[\s（])\/city\/owner/m);

    const before = await serve();
    const old = (await (await get(`${before}/city/connect`)).json()) as { links: Record<string, string> };
    expect(old.links.city).toBe('/city/');
    expect(old.links.owner).toBe('/city/owner');
    expect(old.links.portal).toBe('/city/welcome');
  });

  it('builds targets only from a configured site and a listed page', () => {
    expect(legacyPageTarget(undefined, 'city')).toBeNull();
    expect(legacyPageTarget({ siteUrl: null, redirect: ['city'] }, 'city')).toBeNull();
    expect(legacyPageTarget({ siteUrl: SITE, redirect: [] }, 'city')).toBeNull();
    expect(legacyPageTarget({ siteUrl: 'https://site.example/?a=1#x', redirect: ['owner'] }, 'owner', 'en')).toBe(
      'https://site.example/?lang=en#owner',
    );
  });

  it('reads the setting from the configuration with nothing moved by default', () => {
    expect(loadConfig(undefined, {}, () => undefined).city.legacyPages).toEqual({ siteUrl: null, redirect: [] });
  });
});
