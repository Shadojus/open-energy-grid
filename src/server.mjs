import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isIP, isIPv6 } from 'node:net';
import * as core from './index.mjs';

const { VERSION } = core;

/** Integer query value, or undefined when the parameter is absent. Empty and non-numeric values are errors, not defaults. */
function intParam(q, name) {
  if (!q.has(name)) return undefined;
  const raw = q.get(name).trim();
  if (!/^-?\d+$/.test(raw)) throw new core.EnergyGridError(`${name} must be an integer`);
  return Number(raw);
}

function numParam(q, name, fallback) {
  if (!q.has(name)) return fallback;
  const raw = q.get(name).trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n)) throw new core.EnergyGridError(`${name} must be a number`);
  return n;
}

/** Rate-limit key: IPv4 as-is, IPv6 collapsed to its /64. */
export function rateKey(ip = '') {
  ip = ip.replace(/^::ffff:/i, '');
  if (!isIPv6(ip)) return ip;
  let [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/**
 * Client address for rate limiting. `trustProxy` is the number of reverse proxies in front (true = 1):
 * only the X-Forwarded-For entry written by the outermost of them counts, everything left of it is
 * caller-supplied and could be forged. Anything that is not an IP falls back to the socket address.
 */
export function clientAddress(req, trustProxy = false) {
  const sock = req.socket.remoteAddress || '';
  const hops = trustProxy === true ? 1 : Number(trustProxy) || 0;
  if (hops < 1) return sock;
  const list = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim());
  const ip = list[list.length - hops] || '';
  return isIP(ip) ? ip : sock;
}

export class RateLimiter {
  constructor({ limit = 60, windowMs = 60_000, now = Date.now, maxKeys = 10_000 } = {}) { Object.assign(this, { limit, windowMs, now, maxKeys }); this.hits = new Map(); this.sweepAt = 0; }
  check(ip) {
    const key = rateKey(ip), t = this.now();
    let e = this.hits.get(key);
    if (!e || t >= e.reset) {
      this.hits.delete(key);
      this.makeRoom(t);
      e = { count: 0, reset: t + this.windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    return { allowed: e.count <= this.limit, remaining: Math.max(0, this.limit - e.count), retryAfterSec: Math.ceil((e.reset - t) / 1000), key };
  }
  /** Keep the table bounded: full sweep at most once per second, then drop the oldest entry. */
  makeRoom(t) {
    if (this.hits.size < this.maxKeys) return;
    if (t >= this.sweepAt) {
      this.sweepAt = t + 1000;
      for (const [k, v] of this.hits) if (t >= v.reset) this.hits.delete(k);
    }
    while (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
  }
}

export function openapi() {
  const q = (name, schema, required = false, description = '') => ({ name, in: 'query', required, schema, description });
  const p = (name) => ({ name, in: 'path', required: true, schema: { type: 'string' } });
  const ok = (description) => ({ '200': { description, content: { 'application/json': { schema: { type: 'object' } } } }, '400': { description: 'Bad request' }, '404': { description: 'Not found' }, '429': { description: 'Rate limited' } });
  return {
    openapi: '3.1.0',
    info: { title: 'open-energy-grid', version: VERSION, description: 'Grid generation mix, CO2 intensity, day-ahead prices and EV fast chargers. Data: Fraunhofer ISE Energy-Charts / SMARD (CC BY 4.0), seed fallback.', license: { name: 'MIT', identifier: 'MIT' } },
    paths: {
      '/health': { get: { summary: 'Liveness', responses: ok('OK') } },
      '/openapi.json': { get: { summary: 'This document', responses: ok('OpenAPI 3.1.0') } },
      '/v1/countries': { get: { summary: 'Supported countries and their default bidding zone', responses: ok('Countries') } },
      '/v1/grid/{country}': { get: { summary: 'Generation mix + CO2 intensity', parameters: [p('country'), q('live', { type: 'boolean' }), q('hour', { type: 'integer', minimum: 0, maximum: 23 }, false, 'UTC hour of the offline seed profile (default: current UTC hour). Ignored when live data is returned.')], responses: ok('Grid mix') } },
      '/v1/prices/{zone}': { get: { summary: 'Day-ahead spot prices (EUR/MWh)', parameters: [p('zone'), q('live', { type: 'boolean' })], responses: ok('Prices') } },
      '/v1/optimal-window': { get: { summary: 'Best contiguous window over the typical-day seed profile (hours in UTC, wraps midnight)', parameters: [q('country', { type: 'string' }, true), q('durationHours', { type: 'integer', minimum: 1, maximum: 24, default: 3 }), q('hours', { type: 'integer', minimum: 1, maximum: 24 }, false, 'Alias of durationHours'), q('mode', { enum: ['greenest', 'cheapest', 'balanced'], default: 'greenest' })], responses: ok('Window') } },
      '/v1/chargers/near': { get: { summary: 'Sample fast-charging hubs near a point (illustrative seed, not a verified registry)', parameters: [q('lat', { type: 'number' }, true), q('lng', { type: 'number' }, true), q('radiusKm', { type: 'number', default: 25 }), q('minKw', { type: 'number', default: 50 })], responses: ok('Chargers') } },
      '/v1/sources': { get: { summary: 'Data sources and licenses', responses: ok('Sources') } },
    },
  };
}

const decodeSegment = (s) => {
  try { return decodeURIComponent(s); } catch { throw new core.EnergyGridError('malformed URL encoding'); }
};
const parseUrl = (raw) => {
  try { return new URL(raw, 'http://localhost'); } catch { throw new core.EnergyGridError('malformed URL'); }
};

export function createApp({ rateLimit = { limit: 60, windowMs: 60_000 }, fetchImpl, trustProxy = false } = {}) {
  const limiter = new RateLimiter(rateLimit);
  const route = async (url) => {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;
    const live = q.get('live') === 'true' || q.get('live') === '1';
    let m;
    if (path === '/health') return { body: { status: 'ok', version: VERSION }, cache: false };
    if (path === '/openapi.json') return { body: openapi() };
    if (path === '/v1/sources') return { body: core.listSources() };
    if (path === '/v1/countries') return { body: core.listCountries() };
    if ((m = path.match(/^\/v1\/grid\/([^/]+)$/))) return { body: await core.getGridMix(decodeSegment(m[1]), { live, fetchImpl, hour: intParam(q, 'hour') }), cache: !live };
    if ((m = path.match(/^\/v1\/prices\/([^/]+)$/))) return { body: await core.getSpotPrices(decodeSegment(m[1]), { live, fetchImpl }), cache: !live };
    if (path === '/v1/optimal-window') {
      if (!q.get('country')) throw new core.EnergyGridError('country is required');
      const duration = intParam(q, q.has('durationHours') ? 'durationHours' : 'hours');
      return { body: core.optimalWindow(q.get('country'), { durationHours: duration ?? 3, mode: q.get('mode') || 'greenest' }) };
    }
    if (path === '/v1/chargers/near') {
      if (!q.has('lat') || !q.has('lng') || q.get('lat').trim() === '' || q.get('lng').trim() === '') {
        throw new core.EnergyGridError('lat and lng are required');
      }
      const results = core.chargersNear(q.get('lat'), q.get('lng'), { radiusKm: numParam(q, 'radiusKm', 25), minKw: numParam(q, 'minKw', 50) });
      return { body: { count: results.length, results } };
    }
    throw new core.EnergyGridError('not found', 'not_found', 404);
  };

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
    const send = (status, body, extra = {}) => {
      const data = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", ...extra });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': 'content-type, if-none-match' }); return res.end(); }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'method_not_allowed' }, { allow: 'GET, HEAD, OPTIONS' });
      const rl = limiter.check(clientAddress(req, trustProxy));
      const rlh = { 'x-ratelimit-limit': String(limiter.limit), 'x-ratelimit-remaining': String(rl.remaining) };
      if (!rl.allowed) return send(429, { error: 'rate_limited', retryAfterSec: rl.retryAfterSec }, { ...rlh, 'retry-after': String(rl.retryAfterSec) });
      const { body, cache = true } = await route(parseUrl(req.url));
      const json = JSON.stringify(body);
      const headers = { ...rlh };
      if (cache) {
        const etag = '"' + createHash('sha1').update(json).digest('base64url').slice(0, 27) + '"';
        headers.etag = etag; headers['cache-control'] = 'public, max-age=60';
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { 'access-control-allow-origin': '*', ...headers }); return res.end(); }
      } else headers['cache-control'] = 'no-store';
      send(200, body, headers);
    } catch (e) {
      if (e instanceof core.EnergyGridError) return send(e.status, { error: e.code, message: e.message });
      send(500, { error: 'internal_error' });
    }
  });
  server.maxConnections = 512;
  return server;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST || '127.0.0.1';
  const srv = createApp({ trustProxy: Number(process.env.TRUST_PROXY) || 0 });
  srv.listen(port, host, () => console.log(`open-energy-grid listening on http://${host}:${srv.address().port}`));
}
