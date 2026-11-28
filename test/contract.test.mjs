import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../src/index.mjs';
import { createApp, rateKey, RateLimiter, openapi } from '../src/server.mjs';
import { run as runCli } from '../src/cli.mjs';
import { handle as handleMcp, PROTOCOL_VERSION, TOOLS } from '../src/mcp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('seed & country resolution', () => {
  const countries = core.listCountries();
  assert.equal(countries.length, 10);
  assert.equal(core.resolveCountry('de'), 'DE');
  assert.equal(core.resolveCountry('DE-LU'), 'DE');
  assert.equal(core.resolveCountry('NO2'), 'NO');
  assert.throws(() => core.resolveCountry('ZZ'), /unknown country/);
  assert.ok(core.seed().chargers.length >= 75);
});

test('getGridMix seed + live Energy-Charts & SMARD fallback', async () => {
  const m = await core.getGridMix('DE', { hour: 12 });
  assert.equal(m.country, 'DE');
  assert.equal(m.live, false);
  assert.equal(m.source, 'seed');
  assert.ok(m.renewableSharePct > 0 && m.renewableSharePct <= 100);
  assert.ok(m.co2IntensityGPerKwh > 0);
  for (const k of core.SOURCE_KEYS) assert.equal(typeof m[k], 'number');

  // Mock Energy-Charts live response
  const mockEc = async (url) => {
    assert.ok(url.startsWith('https://api.energy-charts.info/public_power?country=de'));
    return {
      ok: true, status: 200,
      async json() {
        return {
          unix_seconds: [1700000000, 1700003600],
          production_types: [
            { name: 'Solar', data: [0, 10000] },
            { name: 'Wind onshore', data: [0, 20000] },
            { name: 'Wind offshore', data: [0, 5000] },
            { name: 'Hydro Run-of-River', data: [0, 2000] },
            { name: 'Biomass', data: [0, 3000] },
            { name: 'Nuclear', data: [0, 0] },
            { name: 'Fossil gas', data: [0, 5000] },
            { name: 'Fossil hard coal', data: [0, 5000] },
          ],
        };
      },
    };
  };
  const liveEc = await core.getGridMix('DE', { live: true, fetchImpl: mockEc });
  assert.equal(liveEc.live, true);
  assert.equal(liveEc.source, 'energy-charts');
  assert.equal(liveEc.solarMw, 10000);
  assert.equal(liveEc.renewableSharePct, 80);

  // Mock SMARD fallback when Energy-Charts fails
  const mockSmard = async (url) => {
    if (url.includes('energy-charts.info')) return { ok: false, status: 503, async json() { return {}; } };
    if (url.endsWith('index_hour.json')) return { ok: true, status: 200, async json() { return { timestamps: [1700000000000] }; } };
    return { ok: true, status: 200, async json() { return { series: [[1700000000000, 1000]] }; } };
  };
  const liveSmard = await core.getGridMix('DE', { live: true, fetchImpl: mockSmard });
  assert.equal(liveSmard.live, true);
  assert.equal(liveSmard.source, 'smard');
  assert.ok(liveSmard.totalMw > 0);
});

test('getSpotPrices seed + live mock', async () => {
  const p = await core.getSpotPrices('DE-LU');
  assert.equal(p.zone, 'DE-LU');
  assert.equal(p.unit, 'EUR/MWh');
  assert.equal(p.hours.length, 24);
  assert.ok(p.minEurMwh <= p.avgEurMwh && p.avgEurMwh <= p.maxEurMwh);

  const mockPrice = async () => ({
    ok: true, status: 200,
    async json() { return { unix_seconds: [1700000000, 1700003600], price: [40.5, 60.5] }; },
  });
  const live = await core.getSpotPrices('FR', { live: true, fetchImpl: mockPrice });
  assert.equal(live.live, true);
  assert.equal(live.avgEurMwh, 50.5);
});

test('allowlist blocks non-HTTPS and unknown hosts', () => {
  assert.throws(() => core.assertAllowed('http://api.energy-charts.info/public_power'), /allowlisted/);
  assert.throws(() => core.assertAllowed('https://evil.example.com/data'), /allowlisted/);
  assert.ok(core.assertAllowed('https://api.energy-charts.info/public_power'));
  assert.ok(core.assertAllowed('https://www.smard.de/app/chart_data/4068/DE/index_hour.json'));
});

test('OpenChargeMap & BNetzA CSV parsers', () => {
  const ocm = core.parseOpenChargeMap([{
    ID: 42,
    AddressInfo: { Title: 'Test Hub', Latitude: 52.5, Longitude: 13.4, Country: { ISOCode: 'DE' } },
    OperatorInfo: { Title: 'IONITY' },
    NumberOfPoints: 6,
    Connections: [{ PowerKW: 350, ConnectionType: { Title: 'CCS' } }],
  }]);
  assert.equal(ocm.length, 1);
  assert.equal(ocm[0].id, 'OCM-42');
  assert.equal(ocm[0].maxKw, 350);

  const csv = [
    'Ladesäulenregister',
    'Betreiber;Standortbezeichnung;Breitengrad;Längengrad;Nennleistung Ladeeinrichtung [kW];Anzahl Ladepunkte',
    'EnBW;A8 Raststätte;48,7758;9,1829;300;8',
  ].join('\n');
  const bna = core.parseBnetzaCsv(csv);
  assert.equal(bna.length, 1);
  assert.equal(bna[0].operator, 'EnBW');
  assert.equal(bna[0].maxKw, 300);
  assert.equal(bna[0].stalls, 8);
});

test('optimalWindow greenest / cheapest / balanced & midnight wrap', () => {
  const g = core.optimalWindow('DE', { durationHours: 3, mode: 'greenest' });
  const c = core.optimalWindow('DE', { durationHours: 3, mode: 'cheapest' });
  const b = core.optimalWindow('DE', { durationHours: 3, mode: 'balanced' });
  assert.equal(g.hoursUtc.length, 3);
  assert.equal(c.mode, 'cheapest');
  assert.equal(b.mode, 'balanced');
  assert.ok(g.co2SavingVsWorstPct >= 0);

  // Synthetic curve where 23, 0, 1 is unambiguously best
  const curve = Array.from({ length: 24 }, (_, hour) => ({
    hour, co2IntensityGPerKwh: (hour === 23 || hour === 0 || hour === 1) ? 10 : 500, priceEurMwh: 100,
  }));
  const w = core.optimalWindow('DE', { durationHours: 3, mode: 'greenest', curve });
  assert.equal(w.startHour, 23);
  assert.equal(w.endHour, 2);
  assert.deepEqual(w.hoursUtc, [23, 0, 1]);
  assert.throws(() => core.optimalWindow('DE', { durationHours: 0 }), /durationHours/);
  assert.throws(() => core.optimalWindow('DE', { mode: 'fastest' }), /mode/);
});

test('chargersNear haversine sorting and minKw filter', () => {
  const nearBerlin = core.chargersNear(52.52, 13.405, { radiusKm: 50, minKw: 200 });
  assert.ok(nearBerlin.length >= 1);
  assert.equal(nearBerlin[0].country, 'DE');
  for (let i = 1; i < nearBerlin.length; i++) assert.ok(nearBerlin[i].distanceKm >= nearBerlin[i - 1].distanceKm);
  const none = core.chargersNear(52.52, 13.405, { radiusKm: 50, minKw: 999 });
  assert.equal(none.length, 0);
});

test('IPv6 /64 rateKey & RateLimiter', () => {
  assert.equal(rateKey('2001:0db8:0001:0002:abcd:ef01:2345:6789'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:db8:1:2::9999'), '2001:db8:1:2::/64');
  assert.equal(rateKey('::ffff:192.0.2.1'), '192.0.2.1');
  const rl = new RateLimiter({ limit: 2, windowMs: 1000 });
  assert.equal(rl.check('2001:db8:1:2::1').allowed, true);
  assert.equal(rl.check('2001:db8:1:2::2').allowed, true);
  assert.equal(rl.check('2001:db8:1:2::3').allowed, false);
});

test('HTTP server endpoints, OpenAPI 3.1.0, ETag 304, 429', async () => {
  const srv = createApp({ rateLimit: { limit: 20, windowMs: 60_000 } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const h = await fetch(`${base}/health`);
    assert.equal(h.status, 200);
    assert.equal((await h.json()).status, 'ok');

    const oa = await fetch(`${base}/openapi.json`);
    assert.equal(oa.status, 200);
    const spec = await oa.json();
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/v1/grid/{country}']);

    const g1 = await fetch(`${base}/v1/grid/DE`);
    assert.equal(g1.status, 200);
    const etag = g1.headers.get('etag');
    assert.ok(etag);
    const g2 = await fetch(`${base}/v1/grid/DE`, { headers: { 'if-none-match': etag } });
    assert.equal(g2.status, 304);

    const pr = await fetch(`${base}/v1/prices/DE-LU`);
    assert.equal(pr.status, 200);
    assert.equal((await pr.json()).zone, 'DE-LU');

    const ow = await fetch(`${base}/v1/optimal-window?country=DE&durationHours=4&mode=balanced`);
    assert.equal(ow.status, 200);
    assert.equal((await ow.json()).durationHours, 4);

    const ch = await fetch(`${base}/v1/chargers/near?lat=52.52&lng=13.405&radiusKm=50&minKw=200`);
    assert.equal(ch.status, 200);
    assert.ok((await ch.json()).count >= 1);

    const src = await fetch(`${base}/v1/sources`);
    assert.equal(src.status, 200);
    assert.ok(Array.isArray((await src.json()).sources));

    const bad = await fetch(`${base}/v1/grid/ZZ`);
    assert.equal(bad.status, 404);
  } finally {
    srv.close();
  }
});

test('CLI commands', async () => {
  const out = [];
  await runCli(['grid', 'DE'], (s) => out.push(s));
  assert.equal(JSON.parse(out[0]).country, 'DE');
  out.length = 0;
  await runCli(['window', 'FR', '--hours', '2', '--mode', 'cheapest'], (s) => out.push(s));
  assert.equal(JSON.parse(out[0]).durationHours, 2);
});

test('MCP 2024-11-05 protocol', async () => {
  const init = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.protocolVersion, PROTOCOL_VERSION);
  const list = await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, TOOLS.length);
  const call = await handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'optimal_window', arguments: { country: 'DE', durationHours: 3, mode: 'greenest' } } });
  const parsed = JSON.parse(call.result.content[0].text);
  assert.equal(parsed.country, 'DE');
  assert.equal(parsed.durationHours, 3);
});

test('build-data.mjs creates sqlite DB cleanly', () => {
  const tmp = join(root, 'data', 'test-tmp.sqlite');
  try {
    const out = execFileSync(process.execPath, [join(root, 'tools', 'build-data.mjs'), tmp], { encoding: 'utf8' });
    assert.match(out, /countries=10 hourly=240 chargers=80/);
    assert.ok(existsSync(tmp));
  } finally {
    rmSync(tmp, { force: true });
  }
});
