import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../src/index.mjs';
import { createApp, rateKey, RateLimiter, clientAddress, openapi } from '../src/server.mjs';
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

  const mockPrice = async (url) => {
    assert.ok(url.includes('?bzn=FR'), `expected ?bzn=FR, got ${url}`);
    assert.ok(!url.includes('bidding_zone'), 'must never send deprecated bidding_zone param');
    return {
      ok: true, status: 200,
      async json() { return { unix_seconds: [1700000000, 1700003600], price: [40.5, 60.5] }; },
    };
  };
  const live = await core.getSpotPrices('FR', { live: true, fetchImpl: mockPrice });
  assert.equal(live.live, true);
  assert.equal(live.isLive, true);
  assert.equal(live.fallback, false);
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

test('remediation regressions: NO1/DK1 zones, parallel SMARD without 1224, fallback metadata, CLI, HEAD, self-contained docs & workflows', async () => {
  const { readFileSync } = await import('node:fs');

  // 1. Zone aliases NO1, DK1, DK2 + fallback metadata
  assert.equal(core.resolveCountry('NO1'), 'NO');
  assert.deepEqual(core.resolveZone('NO1'), { country: 'NO', zone: 'NO1' });
  assert.deepEqual(core.resolveZone('DK'), { country: 'DK', zone: 'DK1' });
  assert.deepEqual(core.resolveZone('DK2'), { country: 'DK', zone: 'DK2' });

  let capturedUrl = '';
  const no1Price = await core.getSpotPrices('NO1', {
    live: true,
    fetchImpl: async (u) => { capturedUrl = u; return { ok: true, status: 200, async json() { return { unix_seconds: [1700000000], price: [42.25] }; } }; },
  });
  assert.match(capturedUrl, /\?bzn=NO1$/);
  assert.equal(no1Price.zone, 'NO1');
  assert.equal(no1Price.country, 'NO');
  assert.equal(no1Price.isLive, true);

  const dkFallback = await core.getGridMix('DK', {
    live: true,
    fetchImpl: async () => ({ ok: false, status: 404, async json() { return {}; } }),
  });
  assert.equal(dkFallback.source, 'seed');
  assert.equal(dkFallback.isLive, false);
  assert.equal(dkFallback.fallback, true);
  assert.match(dkFallback.liveError, /404/);

  // 2. SMARD: dead nuclear filter 1224 removed + parallel Promise.all execution + strict host allowlist
  assert.equal(core.SMARD_FILTERS[1224], undefined);
  assert.deepEqual([...core.ALLOWED_HOSTS].sort(), ['api.energy-charts.info', 'www.smard.de']);
  let inflight = 0, maxInflight = 0;
  await core.fetchSmardMix('DE', {
    fetchImpl: async (u) => {
      if (u.endsWith('index_hour.json')) return { ok: true, status: 200, async json() { return { timestamps: [1700000000000] }; } };
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 25));
      inflight--;
      return { ok: true, status: 200, async json() { return { series: [[1700000000000, 500]] }; } };
    },
  });
  assert.ok(maxInflight >= 4, `expected parallel SMARD fetches, got maxInflight=${maxInflight}`);

  // 3. Entrypoint shebang + CLI aliases, comma/space coords, boolean flag ordering
  const mcpSrc = readFileSync(join(root, 'src', 'mcp.mjs'), 'utf8');
  assert.ok(mcpSrc.startsWith('#!/usr/bin/env node\n') || mcpSrc.startsWith('#!/usr/bin/env node\r\n'));

  const out = [];
  await runCli(['optimal-window', 'DE', '--duration', '4', '--mode', 'balanced'], (s) => out.push(s));
  assert.equal(JSON.parse(out.pop()).durationHours, 4);

  await runCli(['chargers', '52.52,13.405', '--radius', '50', '--min-kw', '200'], (s) => out.push(s));
  const cComma = JSON.parse(out.pop());
  await runCli(['chargers', '52.52', '13.405', '--radius', '50', '--min-kw', '200'], (s) => out.push(s));
  const cSpace = JSON.parse(out.pop());
  assert.equal(cComma.length, cSpace.length);
  assert.ok(cComma.length >= 1);

  await runCli(['grid', '--json', 'DE'], (s) => out.push(s));
  assert.equal(JSON.parse(out.pop()).country, 'DE');

  // 4. HTTP HEAD empty body & Null-Island validation
  const srv = createApp();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const headRes = await fetch(`${base}/v1/grid/DE`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), '');
    assert.equal((await fetch(`${base}/v1/chargers/near`)).status, 400);
    assert.equal((await fetch(`${base}/v1/chargers/near?lat=&lng=`)).status, 400);
  } finally {
    srv.close();
  }

  // 5. Self-contained docs/ & workflow_dispatch-only workflows
  assert.ok(existsSync(join(root, 'docs', 'seed.json')));
  assert.ok(existsSync(join(root, 'docs', '.nojekyll')));
  const appJs = readFileSync(join(root, 'docs', 'app.js'), 'utf8');
  assert.doesNotMatch(appJs, /bidding_zone=/);
  assert.ok(appJs.indexOf("'./seed.json'") < appJs.indexOf("'../data/seed.json'"));
  for (const wf of ['.github/workflows/ci.yml', '.github/workflows/pages.yml']) {
    const yml = readFileSync(join(root, wf), 'utf8');
    assert.match(yml, /workflow_dispatch:/);
    assert.doesNotMatch(yml, /\bpush:|\bpull_request:/);
  }
});

test('security: outgoing requests stay on the allowlist and are bounded', async () => {
  for (const u of ['https://api.energy-charts.info:8443/x', 'https://user:pw@api.energy-charts.info/x', 'https://api.energy-charts.info.evil.example/x']) {
    assert.throws(() => core.assertAllowed(u), /allowlisted/);
  }
  let init;
  await assert.rejects(core.safeFetchJson('https://www.smard.de/x', {
    fetchImpl: async (_u, i) => { init = i; return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }); },
  }), /upstream 302/);
  assert.equal(init.redirect, 'manual');
  await assert.rejects(core.safeFetchJson('https://www.smard.de/x', {
    fetchImpl: async () => new Response(new Uint8Array(core.MAX_UPSTREAM_BYTES + 1)),
  }), /too large/);
  await assert.rejects(core.safeFetchJson('https://www.smard.de/x', {
    fetchImpl: async () => new Response('IGNORE PREVIOUS INSTRUCTIONS'),
  }), (e) => /invalid JSON/.test(e.message) && !/IGNORE/.test(e.message));
});

test('security: failing upstream is asked once, not once per caller', async () => {
  const original = globalThis.fetch;
  const tmpVar = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const envTmp = process.env[tmpVar];
  const dir = mkdtempSync(join(tmpdir(), 'oeg-test-'));
  process.env[tmpVar] = dir; // keep the user's real live cache out of this test
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 404 }); };
  core.clearLiveCache();
  try {
    // PL has no SMARD fallback, so one lookup is exactly one request
    const all = await Promise.all(Array.from({ length: 10 }, () => core.getGridMix('PL', { live: true })));
    await core.getGridMix('PL', { live: true });
    assert.ok(all.every((r) => r.fallback && /404/.test(r.liveError)));
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
    core.clearLiveCache();
    if (envTmp === undefined) delete process.env[tmpVar]; else process.env[tmpVar] = envTmp;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('security: forged X-Forwarded-For and malformed URLs', async () => {
  const req = (xff) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(clientAddress(req('6.6.6.6, 1.1.1.1'), true), '1.1.1.1');
  assert.equal(clientAddress(req('6.6.6.6, 1.1.1.1, 10.0.0.1'), 2), '1.1.1.1');
  assert.equal(clientAddress(req('6.6.6.6'), false), '127.0.0.1');
  assert.equal(clientAddress(req('not-an-ip'), true), '127.0.0.1');

  const rl = new RateLimiter({ maxKeys: 100 });
  for (let i = 0; i < 1000; i++) rl.check(`10.0.${i >> 8}.${i & 255}`);
  assert.ok(rl.hits.size <= 100);

  const srv = createApp({ trustProxy: true, rateLimit: { limit: 5, windowMs: 60_000 } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/v1/grid/%E0%A4%A`)).status, 400);
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push((await fetch(`${base}/health`, { headers: { 'x-forwarded-for': `9.9.9.${i}, 1.1.1.1` } })).status);
    assert.deepEqual(seen, [200, 200, 200, 200, 200, 429]);
  } finally {
    srv.close();
  }
});

test('security: MCP survives invalid messages', async () => {
  for (const bad of [null, 1, 'x', []]) assert.equal((await handleMcp(bad)).error.code, -32600);
  const r = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_grid_mix', arguments: { country: `\u001b[2J${'A'.repeat(5000)}` } } });
  assert.equal(r.result.isError, true);
  assert.ok(r.result.content[0].text.length < 300 && !r.result.content[0].text.includes('\u001b'));
});

test('security: docs page only trusts its own origin or a local API', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(join(root, 'docs', 'app.js'), 'utf8').match(/function trustedApiBase\(raw\) \{[\s\S]*?\n  \}/)[0];
  const trusted = new Function('location', 'URL', `${src}; return trustedApiBase;`)({ href: 'https://page.example/', origin: 'https://page.example' }, URL);
  assert.equal(trusted('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(trusted('https://page.example/api'), 'https://page.example/api');
  for (const bad of ['https://evil.example', '//evil.example', 'http://127.0.0.1@evil.example', 'http://localhost.evil.example', 'javascript:alert(1)']) assert.equal(trusted(bad), null);
  assert.match(readFileSync(join(root, 'docs', 'index.html'), 'utf8'), /Content-Security-Policy" content="default-src 'none'; script-src 'self'/);
});

test('security: workflow actions are pinned to commits', async () => {
  const { readFileSync } = await import('node:fs');
  for (const wf of ['ci.yml', 'pages.yml']) {
    const uses = readFileSync(join(root, '.github', 'workflows', wf), 'utf8').match(/uses: .*/g);
    for (const u of uses) assert.match(u, /@[0-9a-f]{40}\b/);
  }
});

test('SMARD: a non-numeric stamp from upstream never reaches a URL', async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return Response.json({ timestamps: ['../../x'] }); };
  await assert.rejects(core.fetchSmardMix('DE', { fetchImpl }), /SMARD index malformed/);
  assert.ok(urls.every((u) => u.endsWith('/index_hour.json')));
});

test('live mix skips partial newest rows', async () => {
  const payload = {
    unix_seconds: [1700000000, 1700000900, 1700001800],
    production_types: [
      { name: 'Solar', data: [100, 110, 120] },
      { name: 'Fossil gas', data: [300, 310, null] },
      { name: 'Wind offshore', data: [null, null, null] },
    ],
  };
  const d = await core.getGridMix('DE', { live: true, fetchImpl: async () => ({ ok: true, status: 200, async json() { return payload; } }) });
  assert.equal(d.live, true);
  assert.equal(d.solarMw, 110);
  assert.equal(d.gasMw, 310);
  assert.equal(d.timestamp, new Date(1700000900 * 1000).toISOString());
});

test('consistency: one version on every surface', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(core.VERSION, pkg.version);
  const out = [];
  await runCli(['--version'], (s) => out.push(s));
  assert.equal(out.pop(), pkg.version);
  assert.equal((await handleMcp({ jsonrpc: '2.0', id: 1, method: 'initialize' })).result.serverInfo.version, pkg.version);
  assert.equal(openapi().info.version, pkg.version);
  assert.match(readFileSync(join(root, 'python', 'pyproject.toml'), 'utf8'), new RegExp(`^version = "${pkg.version}"$`, 'm'));
  assert.match(readFileSync(join(root, 'python', 'shadojus_energy_grid', '__init__.py'), 'utf8'), new RegExp(`^__version__ = "${pkg.version}"$`, 'm'));
});

test('consistency: seed copies, generator, emission factors and average prices agree', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(join(root, 'data', 'seed.json'), 'utf8');
  assert.equal(readFileSync(join(root, 'docs', 'seed.json'), 'utf8'), main);
  assert.equal(readFileSync(join(root, 'python', 'shadojus_energy_grid', 'seed.json'), 'utf8'), main);
  const s = core.seed();
  for (const [cc, c] of Object.entries(s.countries)) {
    const mean = s.hourly[cc].reduce((a, e) => a + e.priceEurMwh, 0) / 24;
    assert.ok(Math.abs(mean - c.avgPriceEurMwh) < 0.05, `${cc}: curve mean ${mean} vs stated ${c.avgPriceEurMwh}`);
    for (const e of s.hourly[cc]) {
      const sum = core.summarize(e);
      assert.equal(sum.co2IntensityGPerKwh, e.co2IntensityGPerKwh, `${cc} h${e.hour} co2`);
      assert.equal(sum.renewableSharePct, e.renewableSharePct, `${cc} h${e.hour} renewable share`);
    }
  }
  const ef = core.listSources().emissionFactorsGPerKwh;
  for (const k of core.SOURCE_KEYS) assert.equal(ef[k.replace(/Mw$/, '')], core.EMISSION_FACTORS[k], k);
  const py = readFileSync(join(root, 'python', 'shadojus_energy_grid', '__init__.py'), 'utf8');
  const docs = readFileSync(join(root, 'docs', 'app.js'), 'utf8');
  for (const k of core.SOURCE_KEYS) {
    assert.match(py, new RegExp(`"${k}": ${core.EMISSION_FACTORS[k]},`), `python factor ${k}`);
    assert.match(docs, new RegExp(`${k}: ${core.EMISSION_FACTORS[k]},`), `docs factor ${k}`);
  }
});

test('mix counts oil and unspecified generation, not storage or trading', async () => {
  const payload = {
    unix_seconds: [1700000000],
    production_types: [
      { name: 'Solar', data: [100] },
      { name: 'Fossil oil', data: [50] },
      { name: 'Fossil oil shale', data: [25] },
      { name: 'Waste', data: [15] },
      { name: 'Others', data: [10] },
      { name: 'Hydro pumped storage', data: [400] },
      { name: 'Hydro pumped storage consumption', data: [-300] },
      { name: 'Cross border electricity trading', data: [900] },
      { name: 'Load', data: [5000] },
      { name: 'Residual load', data: [4000] },
      { name: 'Renewable share of load', data: [40] },
    ],
  };
  const d = await core.getGridMix('DE', { live: true, fetchImpl: async () => ({ ok: true, status: 200, async json() { return payload; } }) });
  assert.equal(d.oilMw, 75);
  assert.equal(d.otherMw, 25);
  assert.equal(d.totalMw, 200);
  assert.equal(d.renewableSharePct, 50);
  assert.equal(d.co2IntensityGPerKwh, Math.round((100 * 41 + 75 * 650 + 25 * 350) / 200));
});

test('hour: validated on every surface, never silently replaced by the clock', async () => {
  await assert.rejects(core.getGridMix('DE', { hour: 24 }), /hour must be an integer 0\.\.23/);
  await assert.rejects(core.getGridMix('DE', { hour: 5.5 }), /hour must be an integer/);
  await assert.rejects(core.getGridMix('DE', { hour: '5' }), /hour must be an integer/);
  assert.equal((await core.getGridMix('DE', { hour: 0 })).hour, 0);
  const out = [];
  await runCli(['grid', 'DE', '--hour', '7'], (s) => out.push(s));
  assert.equal(JSON.parse(out.pop()).hour, 7);
  await assert.rejects(runCli(['grid', 'DE', '--hour', 'x'], () => {}), /hour must be an integer/);
  await runCli(['countries'], (s) => out.push(s));
  assert.equal(JSON.parse(out.pop()).length, 10);
  const viaMcp = await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_grid_mix', arguments: { country: 'DE', hour: 7 } } });
  assert.equal(JSON.parse(viaMcp.result.content[0].text).hour, 7);
  const nullArgs = await handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_grid_mix', arguments: null } });
  assert.equal(nullArgs.result.isError, true);
  assert.match(nullArgs.result.content[0].text, /unknown country/);

  const srv = createApp({});
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await (await fetch(`${base}/v1/grid/DE?hour=7`)).json()).hour, 7);
    assert.equal((await fetch(`${base}/v1/grid/DE?hour=`)).status, 400);
    assert.equal((await fetch(`${base}/v1/grid/DE?hour=24`)).status, 400);
    assert.equal((await fetch(`${base}/v1/optimal-window?country=DE&durationHours=`)).status, 400);
    assert.equal((await (await fetch(`${base}/v1/optimal-window?country=DE&hours=5`)).json()).durationHours, 5);
    assert.equal((await (await fetch(`${base}/v1/countries`)).json()).length, 10);
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.ok(spec.paths['/v1/countries']);
    assert.ok(spec.paths['/v1/grid/{country}'].get.parameters.some((p) => p.name === 'hour'));
  } finally { srv.close(); }
});

test('SMARD: the mix never adds up different hours', async () => {
  const H = 3600_000, t0 = 1700000000000;
  const fetchImpl = async (u) => {
    if (u.endsWith('index_hour.json')) return Response.json({ timestamps: [t0] });
    // Solar (4068) already has the newest hour, everything else is one hour behind.
    const ahead = u.includes('/4068/');
    return Response.json({ series: [[t0, 100], [t0 + H, 200], [t0 + 2 * H, ahead ? 999 : null]] });
  };
  const { mix, ts } = await core.fetchSmardMix('DE', { fetchImpl });
  assert.equal(ts, (t0 + H) / 1000);
  assert.equal(mix.solarMw, 200);
  assert.equal(mix.coalMw, 400); // two coal filters, both from the same hour
  assert.throws(() => core.alignSmardSeries([[{ ts: 1, value: 1 }], [{ ts: 2, value: 1 }]]), /no common hour/);
});

test('world catalog: documented source, lookups by ISO-2 and ISO-3', () => {
  const wg = core.loadWorldGrids();
  assert.equal(wg.count, wg.countries.length);
  assert.equal(core.getWorldGrid('de').en, 'Germany');
  assert.equal(core.getWorldGrid('DEU').c, 'DE');
  assert.equal(core.getWorldGrid('??'), null);
  assert.ok(core.listWorldGrids({ continent: 'EU' }).length > 30);
  assert.ok(core.listSources().sources.some((s) => s.id === 'owid-ember' && s.license === 'CC BY 4.0'));
});

test('docs dashboard: window wraps midnight like the library, no dead parser', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(join(root, 'docs', 'app.js'), 'utf8');
  assert.doesNotMatch(src, /parseEnergyChartsLive|classifyProductionType/);
  const fnSrc = src.match(/function computeOptimalWindow\(hourly, duration, mode\) \{[\s\S]*?\n  \}/)[0];
  const compute = new Function(`${fnSrc}; return computeOptimalWindow;`)();
  for (const cc of Object.keys(core.seed().hourly)) {
    for (const mode of core.MODES) for (const d of [1, 3, 6, 11, 24]) {
      const lib = core.optimalWindow(cc, { durationHours: d, mode });
      const ui = compute(core.seed().hourly[cc], d, mode);
      assert.equal(ui.start, lib.startHour, `${cc} ${mode} ${d}h start`);
      assert.equal(ui.end, lib.endHour, `${cc} ${mode} ${d}h end`);
      assert.equal(Math.round(ui.meanCo2), lib.avgCo2GPerKwh);
    }
  }
  const flat = Array.from({ length: 24 }, (_, hour) => ({ hour, co2IntensityGPerKwh: hour >= 22 || hour < 2 ? 10 : 500, priceEurMwh: 50, renewableSharePct: 50 }));
  const w = compute(flat, 4, 'greenest');
  assert.deepEqual([w.start, w.end, w.wraps], [22, 2, true]);
  assert.ok(w.contains(23) && w.contains(1) && !w.contains(2) && !w.contains(21));
});

test('SMARD: a region without lignite and offshore wind still answers; other sources count', async () => {
  const t0 = 1700000000000;
  const absent = (u) => u.includes('/1223/') || u.includes('/1225/');
  const fetchImpl = async (u) => {
    if (absent(u)) return new Response('not found', { status: 404 });
    if (u.endsWith('index_hour.json')) return Response.json({ timestamps: [t0] });
    return Response.json({ series: [[t0, 100]] });
  };
  const { mix } = await core.fetchSmardMix('AT', { fetchImpl });
  assert.equal(mix.windOffshoreMw, 0);
  assert.equal(mix.coalMw, 100); // hard coal only
  assert.equal(mix.otherMw, 100); // "Sonstige Konventionelle"
  assert.equal(mix.biomassMw, 200); // biomass + "Sonstige Erneuerbare"

  // A source that has an index but no file for this week is a real gap, not an absent source.
  const gap = async (u) => {
    if (u.endsWith('index_hour.json')) return Response.json({ timestamps: [t0] });
    if (u.includes('/4071/')) return new Response('not found', { status: 404 });
    return Response.json({ series: [[t0, 100]] });
  };
  await assert.rejects(core.fetchSmardMix('DE', { fetchImpl: gap }), /upstream 404/);
});

test('CLI rejects missing option values and server rejects empty minKw instead of coercing to 1 or 0', async () => {
  for (const args of [
    ['grid', 'DE', '--hour'],
    ['grid', 'DE', '--hour', '--live'],
    ['optimal-window', 'DE', '--hours'],
    ['chargers', '52.52,13.405', '--radius'],
    ['chargers', '52.52,13.405', '--min-kw'],
    ['serve', '--port'],
  ]) {
    await assert.rejects(runCli(args, () => {}), /EnergyGridError|requires a value|integer|must be/, args.join(' '));
  }

  const srv = createApp();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/v1/chargers/near?lat=52.52&lng=13.405&minKw=`)).status, 400);
    assert.equal((await fetch(`${base}/v1/chargers/near?lat=52.52&lng=13.405&radiusKm=`)).status, 400);
  } finally {
    srv.close();
  }
});

test('parseEnergyChartsPower skips malformed production_types entries and non-finite timestamps', () => {
  const payload = {
    unix_seconds: [1700000000, null],
    production_types: [
      null,
      { name: 123, data: [100, 200] },
      { name: 'Solar', data: [250, 300] },
    ],
  };
  const rows = core.parseEnergyChartsPower(payload);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].solarMw, 250);
  assert.equal(core.latestCompleteRow(payload, rows)?.ts, 1700000000);
});
