// @shadojus/open-energy-grid — zero-dependency core.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, '..', 'data');
const readJson = (f) => JSON.parse(readFileSync(join(dataDir, f), 'utf8'));

let _seed, _sources;
export const seed = () => (_seed ??= readJson('seed.json'));
export const sources = () => (_sources ??= readJson('SOURCES.json'));

export const SOURCE_KEYS = ['solarMw', 'windOnshoreMw', 'windOffshoreMw', 'hydroMw', 'biomassMw', 'nuclearMw', 'gasMw', 'coalMw'];
export const EMISSION_FACTORS = { solarMw: 41, windOnshoreMw: 11, windOffshoreMw: 12, hydroMw: 24, biomassMw: 230, nuclearMw: 12, gasMw: 490, coalMw: 820 };
const RENEWABLE = ['solarMw', 'windOnshoreMw', 'windOffshoreMw', 'hydroMw', 'biomassMw'];
export const MODES = ['greenest', 'cheapest', 'balanced'];
export const ALLOWED_HOSTS = new Set(['api.energy-charts.info', 'www.smard.de', 'api.openchargemap.io', 'www.bundesnetzagentur.de']);

export class EnergyGridError extends Error {
  constructor(message, code = 'bad_request', status = 400) { super(message); this.name = 'EnergyGridError'; this.code = code; this.status = status; }
}

// ---------- helpers ----------
const round = (n, d = 1) => { const f = 10 ** d; return Math.round(n * f) / f; };

export function resolveCountry(input) {
  const s = seed();
  const k = String(input ?? '').toUpperCase();
  if (s.countries[k]) return k;
  for (const [cc, c] of Object.entries(s.countries)) if (c.zone === k) return cc;
  throw new EnergyGridError(`unknown country/zone '${input}'. Supported: ${Object.keys(s.countries).join(', ')}`, 'unknown_country', 404);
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
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) throw new EnergyGridError(`host not allowlisted: ${u.hostname}`, 'blocked_url', 400);
  return u;
}

export async function safeFetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const u = assertAllowed(url);
  if (typeof fetchImpl !== 'function') throw new EnergyGridError('no fetch available', 'no_fetch', 500);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(u.href, { signal: ctl.signal, headers: { accept: 'application/json', 'user-agent': 'open-energy-grid/0.1' } });
    if (!r.ok) throw new EnergyGridError(`upstream ${r.status}`, 'upstream_error', 502);
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------- parsers: Energy-Charts ----------
const EC_MAP = [
  [/^solar/i, 'solarMw'], [/wind offshore/i, 'windOffshoreMw'], [/wind onshore/i, 'windOnshoreMw'],
  [/^hydro (run|water)|^hydro$/i, 'hydroMw'], [/biomass/i, 'biomassMw'], [/nuclear/i, 'nuclearMw'],
  [/fossil gas/i, 'gasMw'], [/hard coal|brown coal|lignite/i, 'coalMw'],
];

/** Parse /public_power response → [{ts, solarMw, ...}] (null values skipped, pumped storage ignored). */
export function parseEnergyChartsPower(json) {
  if (!json || !Array.isArray(json.unix_seconds) || !Array.isArray(json.production_types)) throw new EnergyGridError('unexpected energy-charts payload', 'parse_error', 502);
  return json.unix_seconds.map((ts, i) => {
    const row = { ts, ...Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0])) };
    for (const pt of json.production_types) {
      const hit = EC_MAP.find(([re]) => re.test(pt.name));
      const v = pt.data?.[i];
      if (hit && typeof v === 'number' && v > 0) row[hit[1]] += v;
    }
    return row;
  });
}

/** Parse /price response → [{ts, priceEurMwh}] */
export function parseEnergyChartsPrice(json) {
  if (!json || !Array.isArray(json.unix_seconds) || !Array.isArray(json.price)) throw new EnergyGridError('unexpected energy-charts price payload', 'parse_error', 502);
  return json.unix_seconds.map((ts, i) => ({ ts, priceEurMwh: json.price[i] })).filter((r) => typeof r.priceEurMwh === 'number');
}

// ---------- parsers: SMARD ----------
export const SMARD_FILTERS = { 1223: 'coalMw', 1224: 'nuclearMw', 1225: 'windOffshoreMw', 4067: 'windOnshoreMw', 4068: 'solarMw', 4069: 'coalMw', 4070: null, 1226: 'hydroMw', 4066: 'biomassMw', 4071: 'gasMw', 1227: null };

/** Parse a SMARD chart_data series ({series:[[ms, value|null],...]}) → [{ts(sec), value}] */
export function parseSmardSeries(json) {
  if (!json || !Array.isArray(json.series)) throw new EnergyGridError('unexpected SMARD payload', 'parse_error', 502);
  return json.series.filter((p) => Array.isArray(p) && typeof p[1] === 'number').map(([ms, v]) => ({ ts: Math.floor(ms / 1000), value: v }));
}

async function smardLatest(filter, region, opts) {
  const base = `https://www.smard.de/app/chart_data/${filter}/${region}`;
  const idx = await safeFetchJson(`${base}/index_hour.json`, opts);
  const stamps = idx?.timestamps;
  if (!Array.isArray(stamps) || !stamps.length) throw new EnergyGridError('SMARD index empty', 'parse_error', 502);
  const last = stamps[stamps.length - 1];
  const data = parseSmardSeries(await safeFetchJson(`${base}/${filter}_${region}_hour_${last}.json`, opts));
  return data[data.length - 1];
}

// ---------- parsers: chargers ----------
/** OpenChargeMap /v3/poi array → normalized chargers. */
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

/** BNetzA Ladesäulenregister CSV (semicolon, German headers) → normalized chargers. */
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
const SMARD_REGION = { DE: 'DE' };

export async function getGridMix(country, { live = false, fetchImpl, hour } = {}) {
  const cc = resolveCountry(country);
  const meta = seed().countries[cc];
  if (live) {
    const opts = { fetchImpl };
    try {
      const rows = parseEnergyChartsPower(await safeFetchJson(`https://api.energy-charts.info/public_power?country=${cc.toLowerCase()}`, opts));
      const row = [...rows].reverse().find((r) => SOURCE_KEYS.some((k) => r[k] > 0));
      if (row) {
        const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, Math.round(row[k])]));
        return { country: cc, zone: meta.zone, source: 'energy-charts', live: true, timestamp: new Date(row.ts * 1000).toISOString(), ...summarize(mix), ...mix, license: 'CC BY 4.0', attribution: 'Fraunhofer ISE, energy-charts.info' };
      }
    } catch { /* fall through */ }
    if (SMARD_REGION[cc]) {
      try {
        const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, 0]));
        let ts = 0;
        for (const [f, key] of Object.entries(SMARD_FILTERS)) {
          if (!key) continue;
          const p = await smardLatest(f, SMARD_REGION[cc], opts);
          mix[key] += Math.max(0, Math.round(p.value)); ts = Math.max(ts, p.ts);
        }
        return { country: cc, zone: meta.zone, source: 'smard', live: true, timestamp: new Date(ts * 1000).toISOString(), ...summarize(mix), ...mix, license: 'CC BY 4.0', attribution: 'Bundesnetzagentur | SMARD.de' };
      } catch { /* fall through */ }
    }
  }
  const h = Number.isInteger(hour) ? hour : new Date().getUTCHours();
  if (h < 0 || h > 23) throw new EnergyGridError('hour must be 0..23');
  const e = seed().hourly[cc][h];
  const mix = Object.fromEntries(SOURCE_KEYS.map((k) => [k, e[k]]));
  return { country: cc, zone: meta.zone, source: 'seed', live: false, hour: h, ...summarize(mix), ...mix, license: 'CC0-1.0 (synthetic)' };
}

export async function getSpotPrices(zone, { live = false, fetchImpl } = {}) {
  const cc = resolveCountry(zone);
  const z = seed().countries[cc].zone;
  if (live) {
    try {
      const rows = parseEnergyChartsPrice(await safeFetchJson(`https://api.energy-charts.info/price?bidding_zone=${encodeURIComponent(z)}`, { fetchImpl }));
      if (rows.length) {
        const last = rows.slice(-96);
        return { zone: z, country: cc, unit: 'EUR/MWh', source: 'energy-charts', live: true, license: 'CC BY 4.0', hours: last.map((r) => ({ timestamp: new Date(r.ts * 1000).toISOString(), priceEurMwh: r.priceEurMwh })), ...priceStats(last.map((r) => r.priceEurMwh)) };
      }
    } catch { /* fall through */ }
  }
  const hours = seed().hourly[cc].map((e) => ({ hour: e.hour, priceEurMwh: e.priceEurMwh }));
  return { zone: z, country: cc, unit: 'EUR/MWh', source: 'seed', live: false, license: 'CC0-1.0 (synthetic)', hours, ...priceStats(hours.map((h) => h.priceEurMwh)) };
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
  lat = Number(lat); lng = Number(lng);
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) throw new EnergyGridError('lat/lng out of range');
  if (!(Number(radiusKm) > 0)) throw new EnergyGridError('radiusKm must be > 0');
  return (chargers ?? seed().chargers)
    .map((c) => ({ ...c, distanceKm: round(haversineKm(lat, lng, c.lat, c.lng), 2) }))
    .filter((c) => c.distanceKm <= radiusKm && c.maxKw >= minKw)
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

export function listSources() { return sources(); }
export function listCountries() { return Object.entries(seed().countries).map(([cc, c]) => ({ country: cc, name: c.name, zone: c.zone })); }
