// @shadojus/open-energy-grid — zero-dependency core.
import { readFileSync, writeFileSync, existsSync, mkdirSync, lstatSync, renameSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, '..', 'data');
const readJson = (f) => JSON.parse(readFileSync(join(dataDir, f), 'utf8'));

/** Package version, read once from package.json so every surface reports the same number. */
export const VERSION = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;

let _seed, _sources;
export const seed = () => (_seed ??= readJson('seed.json'));
export const sources = () => (_sources ??= readJson('SOURCES.json'));

export const SOURCE_KEYS = ['solarMw', 'windOnshoreMw', 'windOffshoreMw', 'hydroMw', 'biomassMw', 'nuclearMw', 'gasMw', 'coalMw', 'oilMw', 'otherMw'];
/**
 * Lifecycle gCO2/kWh. IPCC AR5 medians for the first eight; oil and "other" (waste, unspecified)
 * have no IPCC median and use common working values. See data/SOURCES.json.
 */
export const EMISSION_FACTORS = { solarMw: 41, windOnshoreMw: 11, windOffshoreMw: 12, hydroMw: 24, biomassMw: 230, nuclearMw: 12, gasMw: 490, coalMw: 820, oilMw: 650, otherMw: 350 };
const RENEWABLE = ['solarMw', 'windOnshoreMw', 'windOffshoreMw', 'hydroMw', 'biomassMw'];
export const MODES = ['greenest', 'cheapest', 'balanced'];
export const ALLOWED_HOSTS = new Set(['api.energy-charts.info', 'www.smard.de']);
export const LIVE_CACHE_TTL_MS = 5 * 60 * 1000;
/** A failed live lookup is remembered this long, so callers cannot turn us into an upstream flood. */
export const LIVE_ERROR_TTL_MS = 30 * 1000;
/** Hard cap for one upstream response body. */
export const MAX_UPSTREAM_BYTES = 5 * 1024 * 1024;

export const ZONE_ALIASES = Object.freeze({
  'DE-LU': 'DE',
  AT: 'AT',
  CH: 'CH',
  FR: 'FR',
  NL: 'NL',
  ES: 'ES',
  PL: 'PL',
  NO1: 'NO', NO2: 'NO', NO3: 'NO', NO4: 'NO', NO5: 'NO',
  DK1: 'DK', DK2: 'DK',
  SE1: 'SE', SE2: 'SE', SE3: 'SE', SE4: 'SE',
});

const _liveMemCache = new Map();
const _liveErrCache = new Map();
const _liveInFlight = new Map();

export class EnergyGridError extends Error {
  constructor(message, code = 'bad_request', status = 400) { super(message); this.name = 'EnergyGridError'; this.code = code; this.status = status; }
}

// ---------- helpers ----------
/** Caller input echoed in messages: control characters stripped, length capped. */
export const printable = (v, max = 40) => String(v ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(0, max);
const round = (n, d = 1) => { const f = 10 ** d; return Math.round(n * f) / f; };

export function resolveZone(input) {
  const s = seed();
  const k = String(input ?? '').trim().toUpperCase();
  const unknown = () => new EnergyGridError(`unknown country/zone '${printable(input)}'. Supported: ${Object.keys(s.countries).join(', ')}, DE-LU, NO1..NO5, DK1..DK2, SE1..SE4`, 'unknown_country', 404);
  if (!k) throw unknown();
  if (s.countries[k]) return { country: k, zone: s.countries[k].zone };
  if (ZONE_ALIASES[k]) return { country: ZONE_ALIASES[k], zone: k };
  for (const [cc, c] of Object.entries(s.countries)) if (c.zone.toUpperCase() === k) return { country: cc, zone: c.zone };
  throw unknown();
}

export function resolveCountry(input) {
  return resolveZone(input).country;
}

export function clearLiveCache() {
  _liveMemCache.clear();
  _liveErrCache.clear();
}

/** Private per-user cache directory (0700). Null when it is not exclusively ours, e.g. planted by another user. */
function cacheDir() {
  const uid = process.getuid?.();
  const dir = join(tmpdir(), `open-energy-grid-${uid ?? 'user'}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory()) return null;
    if (uid !== undefined && (st.uid !== uid || (st.mode & 0o077) !== 0)) return null;
    return dir;
  } catch { return null; }
}

function cacheFile(key) {
  const dir = cacheDir();
  return dir && join(dir, `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
}

function readCachedLive(key, useSharedCache) {
  if (!useSharedCache) return null;
  const mem = _liveMemCache.get(key);
  if (mem && Date.now() - mem.at < LIVE_CACHE_TTL_MS) return mem.value;
  const p = cacheFile(key);
  if (p && existsSync(p)) {
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      if (parsed && parsed.value && Date.now() - parsed.at < LIVE_CACHE_TTL_MS) {
        _liveMemCache.set(key, parsed);
        return parsed.value;
      }
    } catch { /* ignore stale/corrupt cache */ }
  }
  return null;
}

function writeCachedLive(key, value, useSharedCache) {
  if (!useSharedCache) return;
  const entry = { at: Date.now(), value };
  _liveMemCache.set(key, entry);
  const p = cacheFile(key);
  if (!p) return;
  const tmp = `${p}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, p);
  } catch { rmSync(tmp, { force: true }); }
}

/** Run a live lookup at most once at a time per key; remember success for the TTL and failure briefly. */
async function liveOnce(key, useSharedCache, load) {
  if (!useSharedCache) return load();
  const cached = readCachedLive(key, true);
  if (cached) return cached;
  const failed = _liveErrCache.get(key);
  if (failed && Date.now() - failed.at < LIVE_ERROR_TTL_MS) throw new EnergyGridError(failed.message, 'upstream_error', 502);
  if (_liveInFlight.has(key)) return _liveInFlight.get(key);
  const task = (async () => {
    try {
      const value = await load();
      writeCachedLive(key, value, true);
      return value;
    } catch (err) {
      _liveErrCache.set(key, { at: Date.now(), message: err?.message ?? String(err) });
      throw err;
    } finally {
      _liveInFlight.delete(key);
    }
  })();
  _liveInFlight.set(key, task);
  return task;
}

export function summarize(mix) {
  const total = SOURCE_KEYS.reduce((a, k) => a + (mix[k] || 0), 0);
  const ren = RENEWABLE.reduce((a, k) => a + (mix[k] || 0), 0);
  const co2 = SOURCE_KEYS.reduce((a, k) => a + (mix[k] || 0) * EMISSION_FACTORS[k], 0);
  return {
    totalMw: Math.round(total),
    renewableSharePct: total ? round((ren / total) * 100, 1) : 0,
    co2IntensityGPerKwh: total ? Math.round(co2 / total) : 0,
  };
}

// ---------- allowlisted fetch ----------
export function assertAllowed(url) {
  let u;
  try { u = new URL(url); } catch { throw new EnergyGridError('invalid URL', 'blocked_url', 400); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !ALLOWED_HOSTS.has(u.hostname)) throw new EnergyGridError(`host not allowlisted: ${u.hostname}`, 'blocked_url', 400);
  return u;
}

/** Read a JSON body with a hard size cap. Parser messages are dropped: they quote upstream content. */
async function readJsonBounded(r) {
  const reader = r.body?.getReader?.();
  let text;
  if (reader) {
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UPSTREAM_BYTES) {
        reader.cancel().catch(() => {});
        throw new EnergyGridError('upstream response too large', 'upstream_error', 502);
      }
      chunks.push(value);
    }
    text = new TextDecoder().decode(Buffer.concat(chunks, total));
  }
  try { return text === undefined ? await r.json() : JSON.parse(text); }
  catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const bad = new EnergyGridError('upstream sent invalid JSON', 'parse_error', 502);
    bad.upstreamStatus = 502; // retry like any other broken gateway answer
    throw bad;
  }
}

export async function safeFetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const u = assertAllowed(url);
  if (typeof fetchImpl !== 'function') throw new EnergyGridError('no fetch available', 'no_fetch', 500);
  const isDefaultFetch = fetchImpl === globalThis.fetch;
  const attempts = isDefaultFetch ? 3 : 1;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(u.href, { signal: ctl.signal, redirect: 'manual', headers: { accept: 'application/json', 'user-agent': `open-energy-grid/${VERSION}` } });
      if (!r.ok) {
        const err = new EnergyGridError(`upstream ${r.status}`, 'upstream_error', 502);
        err.upstreamStatus = r.status;
        throw err;
      }
      return await readJsonBounded(r);
    } catch (err) {
      lastErr = err;
      const retryable = err?.upstreamStatus === 429 || (err?.upstreamStatus >= 500) || !(err instanceof EnergyGridError);
      if (i + 1 < attempts && retryable) {
        const delayMs = err?.upstreamStatus === 429 ? 1600 * (i + 1) : 500 * (i + 1);
        await new Promise((res) => setTimeout(res, delayMs));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

// ---------- parsers: Energy-Charts ----------
const EC_MAP = [
  [/^solar/i, 'solarMw'], [/wind offshore/i, 'windOffshoreMw'], [/wind onshore/i, 'windOnshoreMw'],
  [/^hydro (run|water)|^hydro$/i, 'hydroMw'], [/biomass|geothermal|other renewables/i, 'biomassMw'], [/nuclear/i, 'nuclearMw'],
  [/fossil gas|fossil coal-derived gas/i, 'gasMw'], [/hard coal|brown coal|lignite|peat/i, 'coalMw'],
  [/fossil oil|oil shale/i, 'oilMw'], [/waste|others/i, 'otherMw'],
];

/**
 * Parse /public_power response → [{ts, solarMw, ...}]. Null values are skipped. Pumped storage,
 * load and cross-border trading are not generation and stay out of the mix.
 */
export function parseEnergyChartsPower(json) {
  if (!json || !Array.isArray(json.unix_seconds) || !Array.isArray(json.production_types)) throw new EnergyGridError('unexpected energy-charts payload', 'parse_error', 502);
  const rows = [];
  for (let i = 0; i < json.unix_seconds.length; i++) {
    const ts = json.unix_seconds[i];
    if (typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    const row = { ts, ...Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0])) };
    for (const pt of json.production_types) {
      if (!pt || typeof pt.name !== 'string') continue;
      const hit = EC_MAP.find(([re]) => re.test(pt.name));
      const v = pt.data?.[i];
      if (hit && typeof v === 'number' && Number.isFinite(v) && v > 0) row[hit[1]] += v;
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Latest row in which every source that normally reports has a value. Sources arrive at different
 * times, so the newest rows are often partial and would skew the mix.
 */
export function latestCompleteRow(json, rows = parseEnergyChartsPower(json)) {
  const tsIndex = new Map();
  if (Array.isArray(json?.unix_seconds)) json.unix_seconds.forEach((ts, idx) => { if (typeof ts === 'number' && Number.isFinite(ts)) tsIndex.set(ts, idx); });
  const expected = (json?.production_types ?? []).filter((pt) => {
    if (!pt || typeof pt.name !== 'string' || !EC_MAP.some(([re]) => re.test(pt.name)) || !Array.isArray(pt.data)) return false;
    const filled = pt.data.filter((v) => typeof v === 'number' && Number.isFinite(v));
    return filled.length > rows.length / 2 && filled.some((v) => v > 0);
  });
  for (let i = rows.length - 1; i >= 0; i--) {
    const idx = tsIndex.get(rows[i].ts) ?? i;
    if (SOURCE_KEYS.some((k) => rows[i][k] > 0) && expected.every((pt) => typeof pt.data[idx] === 'number' && Number.isFinite(pt.data[idx]))) return rows[i];
  }
  return undefined;
}

/** Parse /price response → [{ts, priceEurMwh}] */
export function parseEnergyChartsPrice(json) {
  if (!json || !Array.isArray(json.unix_seconds) || !Array.isArray(json.price)) throw new EnergyGridError('unexpected energy-charts price payload', 'parse_error', 502);
  return json.unix_seconds
    .map((ts, i) => ({ ts, priceEurMwh: json.price[i] }))
    .filter((r) => typeof r.ts === 'number' && Number.isFinite(r.ts) && typeof r.priceEurMwh === 'number' && Number.isFinite(r.priceEurMwh));
}

// ---------- parsers: SMARD ----------
// Active German SMARD generation filters (dead nuclear filter 1224 removed).
export const SMARD_FILTERS = {
  1223: 'coalMw',
  1225: 'windOffshoreMw',
  4067: 'windOnshoreMw',
  4068: 'solarMw',
  4069: 'coalMw',
  1226: 'hydroMw',
  4066: 'biomassMw',
  4071: 'gasMw',
  1227: 'otherMw', // "Sonstige Konventionelle"
  1228: 'biomassMw', // "Sonstige Erneuerbare": mostly landfill, sewage and mine gas, geothermal
};
/** Every SMARD region publishes solar: its index names the current weekly file. */
const SMARD_INDEX_FILTER = 4068;

/** Parse a SMARD chart_data series ({series:[[ms, value|null],...]}) → [{ts(sec), value}] */
export function parseSmardSeries(json) {
  if (!json || !Array.isArray(json.series)) throw new EnergyGridError('unexpected SMARD payload', 'parse_error', 502);
  return json.series.filter((p) => Array.isArray(p) && typeof p[1] === 'number').map(([ms, v]) => ({ ts: Math.floor(ms / 1000), value: v }));
}

async function smardSeries(filter, region, opts, sharedStamp) {
  const base = `https://www.smard.de/app/chart_data/${filter}/${region}`;
  let last = sharedStamp;
  if (!last) {
    const idx = await safeFetchJson(`${base}/index_hour.json`, opts);
    const stamps = idx?.timestamps;
    if (!Array.isArray(stamps) || !stamps.length) throw new EnergyGridError('SMARD index empty', 'parse_error', 502);
    last = stamps[stamps.length - 1];
  }
  // The stamp comes from upstream and becomes part of the next URL.
  if (!Number.isSafeInteger(last) || last < 0) throw new EnergyGridError('SMARD index malformed', 'parse_error', 502);
  let json;
  try {
    json = await safeFetchJson(`${base}/${filter}_${region}_hour_${last}.json`, opts);
  } catch (err) {
    // A region does not publish every source (AT has no lignite and no offshore wind). Only a source
    // without any index counts as absent; a missing weekly file of an existing source stays an error.
    if (err?.upstreamStatus === 404 && sharedStamp && !(await smardPublishes(base, opts))) return null;
    throw err;
  }
  const data = parseSmardSeries(json);
  if (!data.length) throw new EnergyGridError(`SMARD series empty for ${filter}`, 'parse_error', 502);
  return data;
}

async function smardPublishes(base, opts) {
  try {
    const idx = await safeFetchJson(`${base}/index_hour.json`, opts);
    return Array.isArray(idx?.timestamps) && idx.timestamps.length > 0;
  } catch (err) {
    if (err?.upstreamStatus === 404) return false;
    throw err;
  }
}

/**
 * Sources report at different times. Take the newest hour that every series has, so the mix never
 * adds up values from different hours.
 */
export function alignSmardSeries(seriesList) {
  const maps = seriesList.map((rows) => new Map(rows.map((r) => [r.ts, r.value])));
  const candidates = [...maps[0].keys()].sort((a, b) => b - a);
  const ts = candidates.find((t) => maps.every((m) => m.has(t)));
  if (ts === undefined) throw new EnergyGridError('SMARD series share no common hour', 'parse_error', 502);
  return { ts, values: maps.map((m) => m.get(ts)) };
}

function berlinMondayMs(nowMs = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin',
    year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
  const dowMap = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const wk = String(parts.weekday || '').slice(0, 3);
  const daysSinceMon = dowMap[wk] ?? 0;
  // Walk back to Monday noon UTC, then find exact 00:00:00 Europe/Berlin for that calendar Monday
  const monNoonUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - daysSinceMon, 12, 0, 0);
  const monParts = Object.fromEntries(fmt.formatToParts(new Date(monNoonUtc)).map((p) => [p.type, p.value]));
  const h = Number(monParts.hour) % 24;
  return monNoonUtc - (h * 3600 + Number(monParts.minute) * 60 + Number(monParts.second)) * 1000;
}

export async function fetchSmardMix(region, opts = {}) {
  const smardOpts = { ...opts, timeoutMs: opts.timeoutMs ?? 8000 };
  const entries = Object.entries(SMARD_FILTERS);
  const isDefaultFetch = !opts.fetchImpl || opts.fetchImpl === globalThis.fetch;
  let keys = [];
  const load = async (stamp) => {
    const all = await Promise.all(entries.map(([f]) => smardSeries(f, region, smardOpts, stamp)));
    const present = entries.map(([, key], i) => ({ key, rows: all[i] })).filter((e) => e.rows);
    if (!present.length) throw new EnergyGridError(`SMARD publishes no series for ${printable(region)}`, 'parse_error', 502);
    keys = present.map((e) => e.key);
    return alignSmardSeries(present.map((e) => e.rows));
  };
  let aligned;
  if (isDefaultFetch) {
    // Weekly files start Monday 00:00 Europe/Berlin: guessing the stamp saves the index round trip.
    try { aligned = await load(berlinMondayMs()); } catch { aligned = null; }
  }
  if (!aligned) {
    const idx = await safeFetchJson(`https://www.smard.de/app/chart_data/${SMARD_INDEX_FILTER}/${region}/index_hour.json`, smardOpts);
    const stamps = idx?.timestamps;
    if (!Array.isArray(stamps) || !stamps.length) throw new EnergyGridError('SMARD index empty', 'parse_error', 502);
    // Right after a week starts the newest file can still be empty for some sources: then the week before counts.
    let lastErr;
    for (const stamp of stamps.slice(-2).reverse()) {
      try { aligned = await load(stamp); break; } catch (err) {
        lastErr = err;
        if (/malformed/.test(err?.message ?? '')) break;
      }
    }
    if (!aligned) throw lastErr;
  }
  const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0]));
  keys.forEach((key, i) => { mix[key] += Math.max(0, Math.round(aligned.values[i])); });
  return { mix, ts: aligned.ts };
}

// ---------- offline import parsers: EV chargers ----------
/** OpenChargeMap /v3/poi offline JSON array → normalized chargers. */
export function parseOpenChargeMap(arr) {
  if (!Array.isArray(arr)) throw new EnergyGridError('unexpected OCM payload', 'parse_error', 502);
  return arr.filter((p) => p?.AddressInfo && Number.isFinite(p.AddressInfo.Latitude)).map((p) => {
    const conns = p.Connections || [];
    return {
      id: `OCM-${p.ID}`, name: p.AddressInfo.Title || 'Unnamed', operator: p.OperatorInfo?.Title || 'Unknown',
      country: p.AddressInfo.Country?.ISOCode || null, lat: p.AddressInfo.Latitude, lng: p.AddressInfo.Longitude,
      maxKw: Math.max(0, ...conns.map((c) => c.PowerKW || 0)),
      connectors: [...new Set(conns.map((c) => c.ConnectionType?.Title).filter(Boolean))], stalls: p.NumberOfPoints ?? conns.length,
    };
  });
}

/** BNetzA Ladesäulenregister offline CSV (semicolon, German headers) → normalized chargers. */
export function parseBnetzaCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const hi = lines.findIndex((l) => /Betreiber/i.test(l) && /Breitengrad/i.test(l));
  if (hi < 0) throw new EnergyGridError('BNetzA header not found', 'parse_error', 502);
  const head = lines[hi].split(';').map((s) => s.trim().replace(/^"|"$/g, ''));
  const col = (re) => head.findIndex((h) => re.test(h));
  const ci = { op: col(/^Betreiber/i), kw: col(/Nennleistung Ladeeinrichtung/i), lat: col(/Breitengrad/i), lng: col(/Längengrad|L.ngengrad/i), pts: col(/Anzahl Ladepunkte|Anzzahl Ladepunkte/i), name: col(/Standortbezeichnung|Straße/i) };
  const num = (s) => parseFloat(String(s ?? '').replace(/"/g, '').replace(',', '.'));
  return lines.slice(hi + 1).map((l, i) => {
    const c = l.split(';').map((s) => s.replace(/^"|"$/g, ''));
    return { id: `BNA-${i + 1}`, name: c[ci.name] || 'Ladesäule', operator: c[ci.op] || 'Unknown', country: 'DE', lat: num(c[ci.lat]), lng: num(c[ci.lng]), maxKw: num(c[ci.kw]) || 0, connectors: [], stalls: ci.pts >= 0 ? parseInt(c[ci.pts], 10) || 1 : 1 };
  }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}

// ---------- public API ----------
const SMARD_REGION = { DE: 'DE', AT: 'AT' };

async function fetchLiveGrid(cc, zone, opts) {
  const errors = [];
  try {
    const json = await safeFetchJson(`https://api.energy-charts.info/public_power?country=${cc.toLowerCase()}`, opts);
    const row = latestCompleteRow(json, parseEnergyChartsPower(json));
    if (row) {
      const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, Math.round(row[k])]));
      return {
        country: cc, zone, source: 'energy-charts', live: true, isLive: true, fallback: false,
        timestamp: new Date(row.ts * 1000).toISOString(), ...summarize(mix), ...mix,
        license: 'CC BY 4.0', attribution: 'Fraunhofer ISE, energy-charts.info',
      };
    }
    errors.push(`energy-charts public_power returned no complete rows for ${cc}`);
  } catch (err) {
    errors.push(`energy-charts (${cc}): ${err?.message ?? String(err)}`);
  }
  if (SMARD_REGION[cc]) {
    try {
      const { mix, ts } = await fetchSmardMix(SMARD_REGION[cc], opts);
      return {
        country: cc, zone, source: 'smard', live: true, isLive: true, fallback: false,
        timestamp: new Date(ts * 1000).toISOString(), ...summarize(mix), ...mix,
        license: 'CC BY 4.0', attribution: 'Bundesnetzagentur | SMARD.de',
      };
    } catch (err) {
      errors.push(`smard (${SMARD_REGION[cc]}): ${err?.message ?? String(err)}`);
    }
  }
  throw new EnergyGridError(errors.join('; ') || `live public_power unavailable for ${cc}`, 'upstream_error', 502);
}

/** Hour of the seed profile (UTC, 0..23). Omitted means the current UTC hour; anything else must be a valid hour. */
function seedHour(hour) {
  if (hour === undefined || hour === null) return new Date().getUTCHours();
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new EnergyGridError('hour must be an integer 0..23');
  return hour;
}

export async function getGridMix(country, { live = false, fetchImpl, hour, timeoutMs = 15000 } = {}) {
  const { country: cc, zone } = resolveZone(country);
  const seedH = seedHour(hour); // validate before any network call
  const useSharedCache = !fetchImpl || fetchImpl === globalThis.fetch;
  let liveError;
  if (live) {
    try {
      const out = await liveOnce(`grid:${cc}:${zone}`, useSharedCache, () => fetchLiveGrid(cc, zone, { fetchImpl, timeoutMs }));
      return { ...out, zone };
    } catch (err) {
      liveError = err?.message ?? String(err);
    }
  }
  const h = seedH;
  const e = seed().hourly[cc][h];
  const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, e[k] ?? 0]));
  return {
    country: cc, zone, source: 'seed', live: false, isLive: false, fallback: Boolean(live),
    ...(live && liveError ? { liveError } : {}),
    hour: h, ...summarize(mix), ...mix, license: 'CC0-1.0 (synthetic)',
  };
}

async function fetchLivePrices(cc, z, opts) {
  let rows;
  try {
    rows = parseEnergyChartsPrice(await safeFetchJson(`https://api.energy-charts.info/price?bzn=${encodeURIComponent(z)}`, opts));
  } catch (err) {
    throw new EnergyGridError(`energy-charts price (bzn=${z}): ${err?.message ?? String(err)}`, 'upstream_error', 502);
  }
  if (!rows.length) throw new EnergyGridError(`energy-charts price returned empty series for bzn=${z}`, 'upstream_error', 502);
  const last = rows.slice(-96);
  return {
    zone: z, country: cc, unit: 'EUR/MWh', source: 'energy-charts', live: true, isLive: true, fallback: false,
    license: 'CC BY 4.0', attribution: 'Fraunhofer ISE, energy-charts.info',
    hours: last.map((r) => ({ timestamp: new Date(r.ts * 1000).toISOString(), priceEurMwh: r.priceEurMwh })),
    ...priceStats(last.map((r) => r.priceEurMwh)),
  };
}

export async function getSpotPrices(zoneInput, { live = false, fetchImpl, timeoutMs = 15000 } = {}) {
  const { country: cc, zone: z } = resolveZone(zoneInput);
  const useSharedCache = !fetchImpl || fetchImpl === globalThis.fetch;
  let liveError;
  if (live) {
    try {
      return await liveOnce(`price:${z}`, useSharedCache, () => fetchLivePrices(cc, z, { fetchImpl, timeoutMs }));
    } catch (err) {
      liveError = err?.message ?? String(err);
    }
  }
  const hours = seed().hourly[cc].map((e) => ({ hour: e.hour, priceEurMwh: e.priceEurMwh }));
  return {
    zone: z, country: cc, unit: 'EUR/MWh', source: 'seed', live: false, isLive: false, fallback: Boolean(live),
    ...(live && liveError ? { liveError } : {}),
    license: 'CC0-1.0 (synthetic)', hours, ...priceStats(hours.map((h) => h.priceEurMwh)),
  };
}

function priceStats(v) {
  const sum = v.reduce((a, b) => a + b, 0);
  return { minEurMwh: Math.min(...v), maxEurMwh: Math.max(...v), avgEurMwh: round(sum / v.length, 2) };
}

/** Smart-charging scheduler: best contiguous window (wraps midnight) over the 24h curve. */
export function optimalWindow(country, { durationHours = 3, mode = 'greenest', curve } = {}) {
  const cc = resolveCountry(country);
  if (!MODES.includes(mode)) throw new EnergyGridError(`mode must be one of ${MODES.join('|')}`);
  const d = Number(durationHours);
  if (!Number.isInteger(d) || d < 1 || d > 24) throw new EnergyGridError('durationHours must be an integer 1..24');
  const c = curve ?? seed().hourly[cc];
  if (!Array.isArray(c) || c.length !== 24) throw new EnergyGridError('curve must have 24 entries');
  const co2 = c.map((e) => e.co2IntensityGPerKwh), pr = c.map((e) => e.priceEurMwh);
  const norm = (a) => { const lo = Math.min(...a), hi = Math.max(...a); return a.map((x) => (hi === lo ? 0 : (x - lo) / (hi - lo))); };
  const nc = norm(co2), np = norm(pr);
  const mean = (a, s) => { let t = 0; for (let i = 0; i < d; i++) t += a[(s + i) % 24]; return t / d; };
  let best = -1, bestScore = Infinity;
  for (let s = 0; s < 24; s++) {
    const score = mode === 'greenest' ? mean(co2, s) : mode === 'cheapest' ? mean(pr, s) : 0.5 * mean(nc, s) + 0.5 * mean(np, s);
    if (score < bestScore - 1e-9) { bestScore = score; best = s; }
  }
  const avgCo2 = mean(co2, best), avgPrice = mean(pr, best);
  const worst = Math.max(...Array.from({ length: 24 }, (_, s) => mean(co2, s)));
  return {
    country: cc, mode, durationHours: d, startHour: best, endHour: (best + d) % 24, hoursUtc: Array.from({ length: d }, (_, i) => (best + i) % 24),
    avgCo2GPerKwh: Math.round(avgCo2), avgPriceEurMwh: round(avgPrice, 2),
    co2SavingVsWorstPct: worst ? round(((worst - avgCo2) / worst) * 100, 1) : 0, source: curve ? 'custom' : 'seed',
  };
}

const rad = (x) => (x * Math.PI) / 180;
export function haversineKm(a, b, c, d) {
  const dLat = rad(c - a), dLng = rad(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

export function chargersNear(lat, lng, { radiusKm = 25, minKw = 50, chargers } = {}) {
  if (lat === null || lat === undefined || String(lat).trim() === '' || lng === null || lng === undefined || String(lng).trim() === '') {
    throw new EnergyGridError('lat and lng are required');
  }
  lat = Number(lat); lng = Number(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) throw new EnergyGridError('lat/lng out of range');
  if (!(Number(radiusKm) > 0)) throw new EnergyGridError('radiusKm must be > 0');
  if (!Number.isFinite(Number(minKw))) throw new EnergyGridError('minKw must be numeric');
  return (chargers ?? seed().chargers)
    .map((c) => ({ ...c, distanceKm: round(haversineKm(lat, lng, c.lat, c.lng), 2) }))
    .filter((c) => c.distanceKm <= radiusKm && c.maxKw >= minKw)
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

export function listSources() { return sources(); }
export function listCountries() { return Object.entries(seed().countries).map(([cc, c]) => ({ country: cc, name: c.name, zone: c.zone })); }

// ---------- Catalog: 214 annual country profiles (OWID/Ember), 53 Energy-Charts zones, 14 GB regions ----------
// The zone and region lists are reference data. Live lookups cover the countries in listCountries().
export const ENTSOE_ZONES = Object.freeze([
  'AL', 'AM', 'AT', 'AZ', 'BA', 'BE', 'BG', 'CH', 'CY', 'CZ', 'DE-LU', 'DK1', 'DK2',
  'EE', 'ES', 'FI', 'FR', 'GE', 'GR', 'HR', 'HU', 'IE',
  'IT-North', 'IT-Center-North', 'IT-Center-South', 'IT-South', 'IT-Sicily', 'IT-Sardinia',
  'LT', 'LV', 'MD', 'ME', 'MK', 'NIE', 'NL', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5',
  'PL', 'PT', 'RO', 'RS', 'SE1', 'SE2', 'SE3', 'SE4', 'SI', 'SK', 'TR', 'UA', 'UK',
]);

export const UK_REGIONS = Object.freeze([
  { zone: 'UK-R1', regionId: 1, name: 'North Scotland' },
  { zone: 'UK-R2', regionId: 2, name: 'South Scotland' },
  { zone: 'UK-R3', regionId: 3, name: 'North West England' },
  { zone: 'UK-R4', regionId: 4, name: 'North East England' },
  { zone: 'UK-R5', regionId: 5, name: 'Yorkshire' },
  { zone: 'UK-R6', regionId: 6, name: 'North Wales & Merseyside' },
  { zone: 'UK-R7', regionId: 7, name: 'South Wales' },
  { zone: 'UK-R8', regionId: 8, name: 'West Midlands' },
  { zone: 'UK-R9', regionId: 9, name: 'East Midlands' },
  { zone: 'UK-R10', regionId: 10, name: 'East England' },
  { zone: 'UK-R11', regionId: 11, name: 'South West England' },
  { zone: 'UK-R12', regionId: 12, name: 'South England' },
  { zone: 'UK-R13', regionId: 13, name: 'London' },
  { zone: 'UK-R14', regionId: 14, name: 'South East England' },
]);

let _worldGrids = null;
export function loadWorldGrids() {
  if (!_worldGrids) {
    const p = join(dataDir, 'world-grids.json.gz');
    _worldGrids = existsSync(p) ? JSON.parse(gunzipSync(readFileSync(p)).toString('utf8')) : { count: 0, countries: [] };
  }
  return _worldGrids;
}

export function listWorldGrids({ continent = '', q = '' } = {}) {
  const wg = loadWorldGrids();
  const cf = String(continent || '').trim().toUpperCase();
  const needle = String(q || '').trim().toLowerCase();
  return (wg.countries || []).filter((c) => {
    if (cf && cf !== 'ALL' && c.cont !== cf) return false;
    if (needle && !`${c.c} ${c.iso3 || ''} ${c.en} ${c.de} ${c.city || ''}`.toLowerCase().includes(needle)) return false;
    return true;
  });
}

export function getWorldGrid(code) {
  const k = String(code ?? '').trim().toUpperCase();
  if (!k) return null;
  const wg = loadWorldGrids();
  return (wg.countries || []).find((c) => c.c === k || c.iso3 === k) || null;
}

