(() => {
  'use strict';

  const COUNTRIES = ['DE', 'AT', 'CH', 'FR', 'NO', 'SE', 'DK', 'NL', 'ES', 'PL'];

  // Stack order: clean baseload -> variable renewables -> thermal/fossil
  const SOURCES = [
    { key: 'nuclearMw',      label: 'Nuclear',       color: '#A855F7', renewable: false },
    { key: 'hydroMw',        label: 'Hydro',         color: '#3B82F6', renewable: true  },
    { key: 'biomassMw',      label: 'Biomass',       color: '#10B981', renewable: true  },
    { key: 'windOffshoreMw', label: 'Wind Offshore', color: '#0284C7', renewable: true  },
    { key: 'windOnshoreMw',  label: 'Wind Onshore',  color: '#22D3EE', renewable: true  },
    { key: 'solarMw',        label: 'Solar',         color: '#F59E0B', renewable: true  },
    { key: 'gasMw',          label: 'Gas',           color: '#F97316', renewable: false },
    { key: 'coalMw',         label: 'Coal',          color: '#64748B', renewable: false },
  ];

  // Lifecycle gCO2/kWh (IPCC medians, matching tools/gen-seed.mjs)
  const EF = {
    solarMw: 41,
    windOnshoreMw: 11,
    windOffshoreMw: 12,
    hydroMw: 24,
    biomassMw: 230,
    nuclearMw: 12,
    gasMw: 490,
    coalMw: 820,
  };

  const MODE_META = {
    greenest: { label: 'GREENEST', formula: 'MIN MEAN CO2', accent: '#10B981', fill: 'rgba(16, 185, 129, 0.16)' },
    cheapest: { label: 'CHEAPEST', formula: 'MIN MEAN PRICE', accent: '#22D3EE', fill: 'rgba(34, 211, 238, 0.16)' },
    balanced: { label: 'BALANCED', formula: '0.5 NORM CO2 + 0.5 NORM PRICE', accent: '#A855F7', fill: 'rgba(168, 85, 247, 0.18)' },
  };

  // Simplified equirectangular coastlines (lng, lat) for visual context (no external tiles)
  const EUROPE_LANDMASSES = [
    // Continental Western / Central / Southern / Eastern Europe
    [
      [-9.2, 38.7], [-8.9, 41.9], [-9.2, 43.0], [-5.0, 43.5], [-1.8, 43.4],
      [-1.3, 46.1], [-4.5, 48.4], [-1.8, 49.6], [1.6, 50.9], [4.0, 52.0],
      [5.5, 53.3], [8.5, 53.9], [8.6, 55.5], [8.2, 57.1], [10.6, 57.7],
      [10.2, 55.3], [11.0, 54.1], [14.2, 54.0], [18.5, 54.6], [21.0, 55.7],
      [24.0, 57.0], [26.0, 57.5], [26.0, 44.0], [22.0, 44.0], [19.5, 45.0],
      [13.8, 45.6], [12.3, 45.4], [12.6, 44.0], [14.2, 42.5], [16.0, 41.5],
      [18.4, 40.2], [16.5, 38.0], [15.6, 38.2], [14.0, 40.8], [12.2, 41.8],
      [10.3, 43.8], [8.9, 44.4], [7.5, 43.8], [5.0, 43.3], [3.1, 42.4],
      [1.2, 41.1], [-0.4, 39.4], [-1.0, 37.6], [-4.4, 36.7], [-5.6, 36.0],
      [-7.4, 37.1], [-8.9, 37.1], [-9.2, 38.7]
    ],
    // Scandinavia (Norway + Sweden + Finland west)
    [
      [5.2, 59.0], [5.0, 61.5], [6.5, 62.8], [9.5, 63.8], [12.0, 65.5],
      [14.5, 66.0], [21.5, 66.0], [21.3, 63.8], [18.5, 62.5], [17.5, 60.5],
      [18.8, 59.3], [16.5, 57.0], [15.5, 56.1], [13.0, 55.4], [12.5, 56.3],
      [11.8, 57.7], [11.2, 58.9], [10.6, 59.8], [9.0, 58.6], [7.8, 58.0],
      [6.0, 58.6], [5.2, 59.0]
    ],
    // Great Britain
    [
      [-5.5, 50.1], [-3.0, 51.4], [-4.8, 52.0], [-4.0, 53.3], [-3.5, 54.8],
      [-5.5, 56.0], [-5.2, 58.5], [-3.1, 58.6], [-2.0, 57.6], [-2.5, 56.0],
      [-1.0, 54.5], [0.2, 53.5], [1.7, 52.5], [1.4, 51.2], [-1.0, 50.7],
      [-3.5, 50.3], [-5.5, 50.1]
    ],
    // Ireland
    [
      [-9.8, 51.6], [-9.5, 53.5], [-8.0, 55.2], [-6.0, 55.0], [-6.2, 53.3],
      [-6.5, 52.2], [-8.5, 51.7], [-9.8, 51.6]
    ],
    // Denmark Zealand
    [
      [11.1, 55.3], [11.7, 56.0], [12.6, 56.0], [12.5, 55.3], [11.7, 55.0], [11.1, 55.3]
    ]
  ];

  const COUNTRY_LABELS = [
    { cc: 'DE', lat: 51.2, lng: 10.4 },
    { cc: 'AT', lat: 47.6, lng: 14.2 },
    { cc: 'CH', lat: 46.8, lng: 8.2 },
    { cc: 'FR', lat: 46.6, lng: 2.4 },
    { cc: 'NO', lat: 61.2, lng: 8.5 },
    { cc: 'SE', lat: 60.5, lng: 15.5 },
    { cc: 'DK', lat: 56.2, lng: 9.5 },
    { cc: 'NL', lat: 52.4, lng: 5.5 },
    { cc: 'ES', lat: 40.3, lng: -3.7 },
    { cc: 'PL', lat: 52.1, lng: 19.2 },
  ];

  // Application state
  const state = {
    seed: null,
    liveDE: null,
    liveTimestamp: null,
    country: 'DE',
    duration: 4,
    mode: 'greenest',
    minKw: 0,
    countryOnly: false,
    selectedChargerId: null,
    hoveredHour: null,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function fmtHour(h) {
    return `${String(h).padStart(2, '0')}:00`;
  }

  function fmtNum(n, digits = 0) {
    return Number.isFinite(n) ? n.toFixed(digits) : '--';
  }

  function fmtMw(mw) {
    if (!Number.isFinite(mw)) return '--';
    if (mw >= 1000) return `${(mw / 1000).toFixed(1)} GW`;
    return `${Math.round(mw)} MW`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Fetch with AbortController timeout
  async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // Load local self-contained seed first (./seed.json), falling back to ../data/seed.json
  async function loadSeedData() {
    const candidates = ['./seed.json', '../data/seed.json'];
    let lastErr = null;
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const json = await res.json();
          if (json && json.hourly && json.countries) return json;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Unable to load seed.json');
  }

  // Map Fraunhofer Energy-Charts production_types name to our schema key
  function classifyProductionType(name) {
    const n = String(name || '').toLowerCase();
    if (n.includes('solar')) return 'solarMw';
    if (n.includes('wind onshore')) return 'windOnshoreMw';
    if (n.includes('wind offshore')) return 'windOffshoreMw';
    if (n.includes('hydro') && !n.includes('consumption')) return 'hydroMw';
    if (n.includes('biomass')) return 'biomassMw';
    if (n.includes('nuclear')) return 'nuclearMw';
    if (n.includes('fossil gas')) return 'gasMw';
    if (n.includes('coal') || n.includes('lignite')) return 'coalMw';
    if (n === 'load' || n.includes('residual load') === false && n.startsWith('load')) return 'loadMw';
    return null;
  }

  // Parse Fraunhofer ISE Energy-Charts live DE response into 24h array
  function parseEnergyChartsLive(powerJson, priceJson, fallbackHourly) {
    if (!powerJson || !Array.isArray(powerJson.unix_seconds) || !Array.isArray(powerJson.production_types)) {
      throw new Error('Unexpected public_power payload');
    }

    const times = powerJson.unix_seconds;
    if (times.length < 24) throw new Error('Insufficient live timestamps');

    // Bucket into 24 UTC/local hours (using latest 24 hours available)
    const maxTs = times[times.length - 1];
    const cutoffTs = maxTs - 24 * 3600 + 1;

    const buckets = Array.from({ length: 24 }, (_, h) => ({
      hour: h,
      counts: {},
      sums: {
        solarMw: 0, windOnshoreMw: 0, windOffshoreMw: 0, hydroMw: 0,
        biomassMw: 0, nuclearMw: 0, gasMw: 0, coalMw: 0, loadMw: 0,
      },
      priceSum: 0,
      priceCount: 0,
    }));

    // Track per-type series indices
    for (const pt of powerJson.production_types) {
      const key = classifyProductionType(pt.name);
      if (!key || !Array.isArray(pt.data)) continue;

      // Aggregate per timestamp index first so multiple coal/hydro subtypes sum cleanly
      for (let i = 0; i < times.length; i++) {
        const ts = times[i];
        if (ts < cutoffTs) continue;
        const val = pt.data[i];
        if (val == null || !Number.isFinite(val)) continue;
        const h = new Date(ts * 1000).getHours();
        const b = buckets[h];
        b.sums[key] += Math.max(0, val);
        b.counts[key] = (b.counts[key] || 0) + 1;
      }
    }

    // Count how many subtypes contributed to each key so we compute mean per hour accurately
    const subtypeCounts = {};
    for (const pt of powerJson.production_types) {
      const key = classifyProductionType(pt.name);
      if (key) subtypeCounts[key] = (subtypeCounts[key] || 0) + 1;
    }

    // Merge price data if available
    if (priceJson && Array.isArray(priceJson.unix_seconds) && Array.isArray(priceJson.price)) {
      const pTimes = priceJson.unix_seconds;
      const pMax = pTimes[pTimes.length - 1];
      const pCutoff = pMax - 24 * 3600 + 1;
      for (let i = 0; i < pTimes.length; i++) {
        const ts = pTimes[i];
        if (ts < pCutoff) continue;
        const p = priceJson.price[i];
        if (p == null || !Number.isFinite(p)) continue;
        const h = new Date(ts * 1000).getHours();
        buckets[h].priceSum += p;
        buckets[h].priceCount += 1;
      }
    }

    let validHours = 0;
    const hourly = buckets.map((b, h) => {
      const fb = fallbackHourly ? fallbackHourly[h] : null;
      const rec = { hour: h };
      let total = 0;

      for (const s of SOURCES) {
        const k = s.key;
        const rawCount = b.counts[k] || 0;
        const subC = subtypeCounts[k] || 1;
        const samplesPerSubtype = rawCount / subC;
        const mw = samplesPerSubtype > 0 ? Math.round(b.sums[k] / samplesPerSubtype) : 0;
        rec[k] = mw;
        total += mw;
      }

      if (total > 100) validHours++;

      // Fallback individual hour if live data had a gap
      if (total <= 100 && fb) {
        return { ...fb };
      }

      const loadSamples = b.counts.loadMw || 0;
      rec.loadMw = loadSamples > 0 ? Math.round(b.sums.loadMw / loadSamples) : total;

      const ren = rec.solarMw + rec.windOnshoreMw + rec.windOffshoreMw + rec.hydroMw + rec.biomassMw;
      const denom = total || 1;
      rec.renewableSharePct = Math.round((ren / denom) * 1000) / 10;

      const co2 = SOURCES.reduce((acc, s) => acc + rec[s.key] * EF[s.key], 0) / denom;
      rec.co2IntensityGPerKwh = Math.round(co2);

      rec.priceEurMwh = b.priceCount > 0
        ? Math.round((b.priceSum / b.priceCount) * 100) / 100
        : (fb ? fb.priceEurMwh : 82);

      return rec;
    });

    if (validHours < 18) throw new Error('Live dataset incomplete');
    return { hourly, timestamp: new Date(maxTs * 1000) };
  }

  // api.energy-charts.info restricts Browser CORS to https://www.api.energy-charts.info.
  // Only attempt browser live fetch when an explicit local API server (?api=http://127.0.0.1:8787)
  // or same-origin /v1 endpoint is configured; otherwise render ./seed.json cleanly with zero CORS errors.
  // ?api= is attacker-controllable via a link: accept only this origin or a server on the visitor's own machine.
  function trustedApiBase(raw) {
    try {
      const u = new URL(raw, location.href);
      const local = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
      if (u.username || u.password || (u.origin !== location.origin && !local)) return null;
      return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
    } catch {
      return null;
    }
  }

  async function tryFetchLiveDE() {
    const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    const base = params && params.get('api') ? trustedApiBase(params.get('api')) : null;
    if (!base) {
      state.liveDE = null;
      return false;
    }
    const bzn = 'DE-LU';
    try {
      const [gridRes, priceRes] = await Promise.allSettled([
        fetchJsonWithTimeout(`${base}/v1/grid/DE?live=true`, 900),
        fetchJsonWithTimeout(`${base}/v1/prices/${encodeURIComponent(bzn)}?live=true`, 900),
      ]);
      if (gridRes.status !== 'fulfilled' || !gridRes.value || !gridRes.value.isLive) {
        state.liveDE = null;
        return false;
      }
      const g = gridRes.value;
      const p = priceRes.status === 'fulfilled' && priceRes.value?.isLive ? priceRes.value : null;
      const baseCurve = (state.seed?.hourly?.DE || []).map((row) => ({ ...row }));
      if (p && Array.isArray(p.hours)) {
        for (const item of p.hours.slice(-24)) {
          const h = item.timestamp ? new Date(item.timestamp).getUTCHours() : item.hour;
          if (Number.isInteger(h) && baseCurve[h] && Number.isFinite(item.priceEurMwh)) {
            baseCurve[h].priceEurMwh = item.priceEurMwh;
          }
        }
      }
      const curH = g.timestamp ? new Date(g.timestamp).getUTCHours() : new Date().getUTCHours();
      if (baseCurve[curH]) {
        for (const s of SOURCES) {
          if (Number.isFinite(g[s.key])) baseCurve[curH][s.key] = g[s.key];
        }
        // Numbers only: these values are rendered into markup.
        if (Number.isFinite(g.renewableSharePct)) baseCurve[curH].renewableSharePct = g.renewableSharePct;
        if (Number.isFinite(g.co2IntensityGPerKwh)) baseCurve[curH].co2IntensityGPerKwh = g.co2IntensityGPerKwh;
      }
      state.liveDE = baseCurve;
      state.liveTimestamp = g.timestamp ? new Date(g.timestamp) : new Date();
      return true;
    } catch {
      state.liveDE = null;
      return false;
    }
  }

  function getActiveHourly() {
    if (state.country === 'DE' && state.liveDE) {
      return { hourly: state.liveDE, isLive: true };
    }
    return { hourly: state.seed.hourly[state.country] || [], isLive: false };
  }

  // Smart-Charging Optimizer (contiguous window within 0..23)
  function computeOptimalWindow(hourly, duration, mode) {
    const n = hourly.length;
    const d = Math.max(1, Math.min(duration, n));

    const co2Vals = hourly.map((h) => h.co2IntensityGPerKwh);
    const priceVals = hourly.map((h) => h.priceEurMwh);
    const minCo2 = Math.min(...co2Vals);
    const maxCo2 = Math.max(...co2Vals);
    const minPrice = Math.min(...priceVals);
    const maxPrice = Math.max(...priceVals);
    const co2Span = maxCo2 - minCo2 || 1;
    const priceSpan = maxPrice - minPrice || 1;

    // Per-hour objective score (lower is better)
    const hourScores = hourly.map((h) => {
      if (mode === 'greenest') return h.co2IntensityGPerKwh;
      if (mode === 'cheapest') return h.priceEurMwh;
      const nCo2 = (h.co2IntensityGPerKwh - minCo2) / co2Span;
      const nPrice = (h.priceEurMwh - minPrice) / priceSpan;
      return 0.5 * nCo2 + 0.5 * nPrice;
    });

    let bestStart = 0;
    let bestScore = Infinity;

    for (let start = 0; start <= n - d; start++) {
      let sum = 0;
      for (let i = 0; i < d; i++) sum += hourScores[start + i];
      const mean = sum / d;
      if (mean < bestScore) {
        bestScore = mean;
        bestStart = start;
      }
    }

    const slice = hourly.slice(bestStart, bestStart + d);
    const meanCo2 = slice.reduce((a, h) => a + h.co2IntensityGPerKwh, 0) / d;
    const meanPrice = slice.reduce((a, h) => a + h.priceEurMwh, 0) / d;
    const meanRen = slice.reduce((a, h) => a + h.renewableSharePct, 0) / d;

    return {
      start: bestStart,
      end: bestStart + d, // exclusive hour (1..24)
      duration: d,
      meanCo2,
      meanPrice,
      meanRen,
      hourScores,
    };
  }

  // Render Country Selector
  function renderCountryControls() {
    const bar = $('country-bar');
    const mobile = $('country-select-mobile');
    bar.innerHTML = '';
    mobile.innerHTML = '';

    for (const cc of COUNTRIES) {
      const info = state.seed?.countries?.[cc];
      const name = info ? info.name : cc;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `country-btn${cc === state.country ? ' active' : ''}`;
      btn.textContent = cc;
      btn.title = `${name} (${info?.zone || cc})`;
      btn.addEventListener('click', () => selectCountry(cc));
      bar.appendChild(btn);

      const opt = document.createElement('option');
      opt.value = cc;
      opt.textContent = `${cc} — ${name}`;
      if (cc === state.country) opt.selected = true;
      mobile.appendChild(opt);
    }
  }

  function selectCountry(cc) {
    if (!COUNTRIES.includes(cc)) return;
    state.country = cc;
    state.hoveredHour = null;
    updateAll();
  }

  // Update Status Badge & Header
  function updateHeader(isLive) {
    const info = state.seed.countries[state.country] || { name: state.country, zone: state.country };
    $('region-subtitle').textContent = `${state.country} · ${info.name} · Bidding Zone ${info.zone}`;
    $('kpi-zone-tag').textContent = info.zone;

    const badge = $('data-badge');
    const badgeText = $('data-badge-text');
    badge.classList.remove('live', 'seed', 'loading');
    if (isLive) {
      badge.classList.add('live');
      badgeText.textContent = 'LIVE';
      badge.title = `Live Fraunhofer ISE Energy-Charts telemetry (${state.liveTimestamp ? state.liveTimestamp.toLocaleTimeString() : 'DE'})`;
      $('footer-status').textContent = `SOURCE: LIVE ENERGY-CHARTS API (${state.country})`;
    } else {
      badge.classList.add('seed');
      badgeText.textContent = 'SEED CURVE';
      badge.title = 'SEED CURVE (USE CLI/MCP FOR LIVE FRAUNHOFER API — CORS RESTRICTED)';
      $('footer-status').textContent = `SEED CURVE (USE CLI/MCP FOR LIVE FRAUNHOFER API — CORS RESTRICTED) · ${state.country}`;
    }

    // Sync active button state
    document.querySelectorAll('.country-btn').forEach((b) => {
      b.classList.toggle('active', b.textContent === state.country);
    });
    $('country-select-mobile').value = state.country;
  }

  // Update KPI Cards
  function updateKPIs(hourly, opt) {
    const n = hourly.length || 1;
    const avgCo2 = hourly.reduce((a, h) => a + h.co2IntensityGPerKwh, 0) / n;
    const minCo2 = Math.min(...hourly.map((h) => h.co2IntensityGPerKwh));
    const maxCo2 = Math.max(...hourly.map((h) => h.co2IntensityGPerKwh));

    const avgRen = hourly.reduce((a, h) => a + h.renewableSharePct, 0) / n;

    const avgPrice = hourly.reduce((a, h) => a + h.priceEurMwh, 0) / n;
    const minPrice = Math.min(...hourly.map((h) => h.priceEurMwh));
    const maxPrice = Math.max(...hourly.map((h) => h.priceEurMwh));

    const totals = hourly.map((h) => SOURCES.reduce((s, src) => s + (h[src.key] || 0), 0));
    const avgLoadGw = (totals.reduce((a, v) => a + v, 0) / n) / 1000;
    let peakVal = 0;
    let peakHr = 0;
    totals.forEach((v, idx) => {
      if (v > peakVal) { peakVal = v; peakHr = idx; }
    });

    const co2Grade = avgCo2 < 100 ? 'ULTRA-LOW' : avgCo2 < 250 ? 'LOW' : avgCo2 < 420 ? 'MODERATE' : 'HIGH';
    $('kpi-co2-grade').textContent = co2Grade;
    $('kpi-co2-val').textContent = Math.round(avgCo2);
    $('kpi-co2-range').textContent = `MIN ${Math.round(minCo2)} / MAX ${Math.round(maxCo2)}`;
    $('kpi-co2-opt').textContent = `OPT ${Math.round(opt.meanCo2)}`;

    $('kpi-ren-val').textContent = avgRen.toFixed(1);
    $('kpi-ren-bar').style.width = `${Math.max(0, Math.min(100, avgRen))}%`;

    $('kpi-price-val').textContent = avgPrice.toFixed(1);
    $('kpi-price-range').textContent = `MIN ${minPrice.toFixed(0)} / MAX ${maxPrice.toFixed(0)}`;
    $('kpi-price-opt').textContent = `OPT ${opt.meanPrice.toFixed(1)}`;

    $('kpi-load-val').textContent = avgLoadGw.toFixed(1);
    $('kpi-load-peak').textContent = `PEAK ${(peakVal / 1000).toFixed(1)} GW`;
    $('kpi-load-hour').textContent = `@ ${fmtHour(peakHr)}`;

    return { avgCo2, avgPrice, avgRen };
  }

  // Update Smart-Charging Optimizer Panel
  function updateOptimizerUI(hourly, opt, dailyAvg) {
    const meta = MODE_META[state.mode];
    $('duration-readout').textContent = `${state.duration}h`;
    $('mode-formula').textContent = meta.formula;
    $('opt-mode-badge').textContent = meta.label;
    $('opt-mode-badge').style.color = meta.accent;
    $('opt-mode-badge').style.borderColor = meta.accent;

    const endLabel = opt.end === 24 ? '24:00' : fmtHour(opt.end);
    const windowStr = `${fmtHour(opt.start)} – ${endLabel}`;
    $('opt-window-time').textContent = windowStr;
    $('opt-window-time').style.color = meta.accent;
    $('chart-window-tag').textContent = `OPTIMAL: ${windowStr}`;
    $('chart-window-tag').style.color = meta.accent;

    // CO2 stat + delta
    const co2DiffPct = dailyAvg.avgCo2 > 0 ? ((opt.meanCo2 - dailyAvg.avgCo2) / dailyAvg.avgCo2) * 100 : 0;
    $('opt-co2').textContent = `${Math.round(opt.meanCo2)} g/kWh`;
    const co2DeltaEl = $('opt-co2-delta');
    co2DeltaEl.textContent = `${co2DiffPct <= 0 ? '' : '+'}${co2DiffPct.toFixed(0)}% vs 24h`;
    co2DeltaEl.className = `opt-stat-delta ${co2DiffPct <= 0 ? 'delta-good' : 'delta-bad'}`;

    // Price stat + delta
    const priceDiffPct = dailyAvg.avgPrice !== 0 ? ((opt.meanPrice - dailyAvg.avgPrice) / Math.abs(dailyAvg.avgPrice)) * 100 : 0;
    $('opt-price').textContent = `${opt.meanPrice.toFixed(1)} €/MWh`;
    const priceDeltaEl = $('opt-price-delta');
    priceDeltaEl.textContent = `${priceDiffPct <= 0 ? '' : '+'}${priceDiffPct.toFixed(0)}% vs 24h`;
    priceDeltaEl.className = `opt-stat-delta ${priceDiffPct <= 0 ? 'delta-good' : 'delta-bad'}`;

    // Renewables stat + delta
    const renDiff = opt.meanRen - dailyAvg.avgRen;
    $('opt-ren').textContent = `${opt.meanRen.toFixed(1)}%`;
    const renDeltaEl = $('opt-ren-delta');
    renDeltaEl.textContent = `${renDiff >= 0 ? '+' : ''}${renDiff.toFixed(1)} pp vs 24h`;
    renDeltaEl.className = `opt-stat-delta ${renDiff >= 0 ? 'delta-good' : 'delta-warn'}`;

    // 50 kWh EV charge session estimate (spot energy component)
    const sessionCost = (opt.meanPrice / 1000) * 50; // €/MWh -> €/kWh * 50 kWh
    const sessionCo2Kg = (opt.meanCo2 * 50) / 1000;
    $('opt-session-cost').textContent = `€${sessionCost.toFixed(2)}`;
    $('opt-session-co2').textContent = `${sessionCo2Kg.toFixed(2)} kg CO₂`;

    // 24h Score Strip
    const strip = $('score-strip');
    strip.style.setProperty('--opt-accent', meta.accent);
    const minS = Math.min(...opt.hourScores);
    const maxS = Math.max(...opt.hourScores);
    const span = maxS - minS || 1;
    strip.innerHTML = '';
    opt.hourScores.forEach((sc, h) => {
      const bar = document.createElement('div');
      const norm = (sc - minS) / span;
      const pct = Math.round(18 + norm * 82);
      const inWin = h >= opt.start && h < opt.end;
      bar.className = `score-bar${inWin ? ' in-window' : ''}`;
      bar.style.height = `${pct}%`;
      bar.title = `${fmtHour(h)} · CO₂ ${hourly[h].co2IntensityGPerKwh} g/kWh · €${hourly[h].priceEurMwh.toFixed(1)}/MWh`;
      strip.appendChild(bar);
    });
  }

  // Render 24h Stacked Area Chart + Price Line Overlay + Optimal Window Highlight
  function renderMixChart(hourly, opt) {
    const svg = $('mix-chart');
    const W = 860;
    const H = 350;
    const pad = { top: 34, right: 62, bottom: 34, left: 56 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const xFor = (h) => pad.left + (h / 23) * plotW;

    // Compute stacked cumulative series per hour
    const stacked = hourly.map((row) => {
      let acc = 0;
      const layers = {};
      for (const s of SOURCES) {
        const v = Math.max(0, row[s.key] || 0);
        layers[s.key] = [acc, acc + v];
        acc += v;
      }
      return { total: acc, layers };
    });

    const rawMaxMw = Math.max(...stacked.map((d) => d.total), 1000);
    const maxGw = Math.ceil((rawMaxMw / 1000) * 1.12);
    const maxMw = maxGw * 1000;
    const yMw = (mw) => pad.top + plotH - (mw / maxMw) * plotH;

    // Price Y-axis scale
    const prices = hourly.map((h) => h.priceEurMwh);
    const minP = Math.min(0, Math.floor(Math.min(...prices) / 20) * 20);
    const maxP = Math.max(40, Math.ceil((Math.max(...prices) * 1.15) / 20) * 20);
    const pSpan = maxP - minP || 1;
    const yPrice = (p) => pad.top + plotH - ((p - minP) / pSpan) * plotH;

    const meta = MODE_META[state.mode];
    const parts = [];

    // Defs for subtle glow
    parts.push(`<defs>
      <linearGradient id="optGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${meta.accent}" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="${meta.accent}" stop-opacity="0.06"/>
      </linearGradient>
    </defs>`);

    // Horizontal gridlines + left (GW) & right (€/MWh) axis labels
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const frac = i / ticks;
      const y = pad.top + plotH - frac * plotH;
      const gwVal = (maxGw * frac);
      const pVal = minP + pSpan * frac;

      parts.push(`<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="#172030" stroke-width="1" stroke-dasharray="${i === 0 ? 'none' : '3 4'}"/>`);
      parts.push(`<text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#7D8DA6" font-family="ui-monospace,monospace" font-size="10">${gwVal.toFixed(maxGw < 10 ? 1 : 0)} GW</text>`);
      parts.push(`<text x="${W - pad.right + 8}" y="${(y + 4).toFixed(1)}" text-anchor="start" fill="#FB7185" font-family="ui-monospace,monospace" font-size="10">€${Math.round(pVal)}</text>`);
    }

    // Vertical hour ticks (every 3h)
    for (let h = 0; h < 24; h += 3) {
      const x = xFor(h);
      parts.push(`<line x1="${x.toFixed(1)}" y1="${pad.top}" x2="${x.toFixed(1)}" y2="${pad.top + plotH}" stroke="#141C2B" stroke-width="1"/>`);
      parts.push(`<text x="${x.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="#7D8DA6" font-family="ui-monospace,monospace" font-size="10">${String(h).padStart(2, '0')}:00</text>`);
    }
    // 23:00 end label
    parts.push(`<text x="${xFor(23).toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="#7D8DA6" font-family="ui-monospace,monospace" font-size="10">23:00</text>`);

    // Stacked area polygons
    for (const src of SOURCES) {
      const topPts = [];
      const botPts = [];
      for (let h = 0; h < 24; h++) {
        const [y0, y1] = stacked[h].layers[src.key];
        const x = xFor(h).toFixed(1);
        topPts.push(`${x},${yMw(y1).toFixed(1)}`);
        botPts.unshift(`${x},${yMw(y0).toFixed(1)}`);
      }
      const d = `M ${topPts.join(' L ')} L ${botPts.join(' L ')} Z`;
      parts.push(`<path d="${d}" fill="${src.color}" fill-opacity="0.78" stroke="${src.color}" stroke-opacity="0.9" stroke-width="0.6"/>`);
    }

    // Optimal Charging Window Highlight Band
    const stepPx = plotW / 23;
    const winX1 = Math.max(pad.left, xFor(opt.start) - stepPx * 0.35);
    const winX2 = Math.min(pad.left + plotW, xFor(opt.end - 1) + stepPx * 0.35);
    const winW = Math.max(12, winX2 - winX1);
    const winCenter = winX1 + winW / 2;
    const endLbl = opt.end === 24 ? '24:00' : fmtHour(opt.end);
    const badgeLabel = `OPT ${fmtHour(opt.start)}–${endLbl}`;
    const badgeW = Math.max(106, badgeLabel.length * 6.8 + 14);
    const badgeX = Math.max(pad.left, Math.min(W - pad.right - badgeW, winCenter - badgeW / 2));

    parts.push(`<rect x="${winX1.toFixed(1)}" y="${pad.top}" width="${winW.toFixed(1)}" height="${plotH}" fill="url(#optGrad)" stroke="${meta.accent}" stroke-width="1.5" stroke-dasharray="4 3"/>`);
    parts.push(`<rect x="${badgeX.toFixed(1)}" y="7" width="${badgeW.toFixed(1)}" height="20" rx="3" fill="#0B111A" stroke="${meta.accent}" stroke-width="1.2"/>`);
    parts.push(`<text x="${(badgeX + badgeW / 2).toFixed(1)}" y="20.5" text-anchor="middle" fill="${meta.accent}" font-family="ui-monospace,monospace" font-size="10.5" font-weight="700">${badgeLabel}</text>`);

    // Price Line Overlay (€/MWh)
    const pricePts = hourly.map((row, h) => `${xFor(h).toFixed(1)},${yPrice(row.priceEurMwh).toFixed(1)}`).join(' ');
    parts.push(`<polyline points="${pricePts}" fill="none" stroke="#07090E" stroke-width="4.5" stroke-linejoin="round" stroke-linecap="round" opacity="0.75"/>`);
    parts.push(`<polyline points="${pricePts}" fill="none" stroke="#FB7185" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`);
    hourly.forEach((row, h) => {
      const cx = xFor(h).toFixed(1);
      const cy = yPrice(row.priceEurMwh).toFixed(1);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="2.7" fill="#07090E" stroke="#FB7185" stroke-width="1.6"/>`);
    });

    // Axes border lines
    parts.push(`<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${W - pad.right}" y2="${pad.top + plotH}" stroke="#27344D" stroke-width="1.2"/>`);

    // Hover crosshair group (updated dynamically)
    parts.push(`<g id="chart-hover-group" visibility="hidden">
      <line id="chart-hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="#E6EDF7" stroke-width="1" stroke-dasharray="3 2" opacity="0.8"/>
      <circle id="chart-hover-dot" cx="0" cy="0" r="5" fill="#FB7185" stroke="#07090E" stroke-width="2"/>
    </g>`);

    // Transparent interaction rect
    parts.push(`<rect id="chart-hit-area" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;"/>`);

    svg.innerHTML = parts.join('');

    // Wire hover interactions
    const hit = svg.querySelector('#chart-hit-area');
    const hoverGroup = svg.querySelector('#chart-hover-group');
    const hoverLine = svg.querySelector('#chart-hover-line');
    const hoverDot = svg.querySelector('#chart-hover-dot');
    const tooltip = $('chart-tooltip');
    const wrap = $('chart-wrap');

    const showHour = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((clientX - rect.left) / rect.width) * W;
      const rawH = Math.round(((svgX - pad.left) / plotW) * 23);
      const h = Math.max(0, Math.min(23, rawH));
      state.hoveredHour = h;

      const row = hourly[h];
      const cx = xFor(h);
      const cy = yPrice(row.priceEurMwh);
      hoverLine.setAttribute('x1', cx.toFixed(1));
      hoverLine.setAttribute('x2', cx.toFixed(1));
      hoverDot.setAttribute('cx', cx.toFixed(1));
      hoverDot.setAttribute('cy', cy.toFixed(1));
      hoverGroup.setAttribute('visibility', 'visible');

      const inOpt = h >= opt.start && h < opt.end;
      const rowsHtml = [...SOURCES].reverse().map((s) => {
        const val = row[s.key] || 0;
        if (val <= 0) return '';
        return `<div class="tt-row">
          <span class="tt-label"><span class="tt-swatch" style="background:${s.color};"></span>${s.label}</span>
          <span>${fmtMw(val)}</span>
        </div>`;
      }).join('');

      tooltip.innerHTML = `
        <div class="tt-head">
          <span>${fmtHour(h)} &ndash; ${fmtHour((h + 1) % 24)}</span>
          <span style="color:${inOpt ? meta.accent : '#8B9BB4'};">${inOpt ? 'OPTIMAL' : state.country}</span>
        </div>
        <div class="tt-metrics">
          <div><span style="color:#8B9BB4;">PRICE</span> <strong style="color:#FB7185;">€${row.priceEurMwh.toFixed(1)}</strong></div>
          <div><span style="color:#8B9BB4;">CO₂</span> <strong>${row.co2IntensityGPerKwh} g</strong></div>
          <div><span style="color:#8B9BB4;">REN</span> <strong style="color:#22D3EE;">${row.renewableSharePct.toFixed(1)}%</strong></div>
          <div><span style="color:#8B9BB4;">LOAD</span> <strong>${fmtMw(row.loadMw)}</strong></div>
        </div>
        ${rowsHtml}
      `;
      tooltip.classList.add('visible');

      // Position tooltip smartly inside wrap
      const wrapRect = wrap.getBoundingClientRect();
      const relX = clientX - wrapRect.left;
      const ttW = tooltip.offsetWidth || 220;
      const leftPos = relX + 16 + ttW > wrapRect.width ? Math.max(8, relX - ttW - 16) : relX + 16;
      tooltip.style.left = `${leftPos}px`;
      tooltip.style.top = `14px`;
    };

    const hideHour = () => {
      state.hoveredHour = null;
      hoverGroup.setAttribute('visibility', 'hidden');
      tooltip.classList.remove('visible');
    };

    hit.addEventListener('mousemove', (e) => showHour(e.clientX));
    hit.addEventListener('mouseleave', hideHour);
    hit.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) showHour(e.touches[0].clientX);
    }, { passive: true });
    hit.addEventListener('touchend', hideHour);

    // Legend with 24h mean MW per source
    const legend = $('mix-legend');
    legend.innerHTML = '';
    const allSources = [...SOURCES].reverse();
    for (const s of allSources) {
      const avg = hourly.reduce((a, r) => a + (r[s.key] || 0), 0) / (hourly.length || 1);
      const item = document.createElement('div');
      item.className = 'legend-item';
      item.innerHTML = `
        <span class="legend-left"><span class="tt-swatch" style="background:${s.color};"></span>${s.label}</span>
        <span class="legend-val">${fmtMw(avg)}</span>
      `;
      legend.appendChild(item);
    }
    const priceLegend = document.createElement('div');
    priceLegend.className = 'legend-item';
    const avgP = hourly.reduce((a, r) => a + r.priceEurMwh, 0) / (hourly.length || 1);
    priceLegend.innerHTML = `
      <span class="legend-left"><span class="tt-swatch" style="background:#FB7185;border-radius:50%;"></span>Spot Price</span>
      <span class="legend-val" style="color:#FB7185;">€${avgP.toFixed(1)}</span>
    `;
    legend.appendChild(priceLegend);
  }

  // EV Charger Map (Inline SVG Equirectangular Europe Scatter)
  function kwColor(kw) {
    if (kw >= 350) return '#22D3EE';
    if (kw >= 300) return '#38BDF8';
    if (kw >= 250) return '#F59E0B';
    return '#10B981';
  }

  function getFilteredChargers() {
    const all = state.seed?.chargers || [];
    return all.filter((c) => {
      if (c.maxKw < state.minKw) return false;
      if (state.countryOnly && c.country !== state.country) return false;
      return true;
    });
  }

  function renderChargerSection() {
    const filtered = getFilteredChargers();
    $('charger-count-tag').textContent = `${filtered.length} HUB${filtered.length === 1 ? '' : 'S'}`;

    // Ensure selected charger is valid
    if (!filtered.some((c) => c.id === state.selectedChargerId)) {
      const inCountry = filtered.find((c) => c.country === state.country);
      state.selectedChargerId = (inCountry || filtered[0])?.id || null;
    }

    renderChargerMap(filtered);
    renderChargerList(filtered);
    renderChargerDetail(filtered.find((c) => c.id === state.selectedChargerId) || null);
  }

  function renderChargerMap(chargers) {
    const svg = $('charger-map');
    const W = 720;
    const H = 440;
    const pad = { top: 20, right: 20, bottom: 26, left: 38 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const LNG_MIN = -10;
    const LNG_MAX = 26;
    const LAT_MIN = 34;
    const LAT_MAX = 66;

    const projX = (lng) => pad.left + ((lng - LNG_MIN) / (LNG_MAX - LNG_MIN)) * plotW;
    const projY = (lat) => pad.top + ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * plotH;

    const parts = [];

    // Ocean backdrop
    parts.push(`<rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="#070B12" stroke="#1B2435" stroke-width="1"/>`);

    // Graticule lines (every 5 deg)
    for (let lng = -5; lng <= 25; lng += 5) {
      const x = projX(lng);
      parts.push(`<line x1="${x.toFixed(1)}" y1="${pad.top}" x2="${x.toFixed(1)}" y2="${pad.top + plotH}" stroke="#121B2B" stroke-width="1"/>`);
      const label = lng < 0 ? `${Math.abs(lng)}°W` : `${lng}°E`;
      parts.push(`<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#56657D" font-family="ui-monospace,monospace" font-size="9.5">${label}</text>`);
    }
    for (let lat = 35; lat <= 65; lat += 5) {
      const y = projY(lat);
      parts.push(`<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${pad.left + plotW}" y2="${y.toFixed(1)}" stroke="#121B2B" stroke-width="1"/>`);
      parts.push(`<text x="${pad.left - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#56657D" font-family="ui-monospace,monospace" font-size="9.5">${lat}°N</text>`);
    }

    // Simplified vector Europe coastlines
    for (const poly of EUROPE_LANDMASSES) {
      const pts = poly.map(([lng, lat]) => `${projX(lng).toFixed(1)},${projY(lat).toFixed(1)}`).join(' ');
      parts.push(`<polygon points="${pts}" fill="#0F1726" stroke="#22314A" stroke-width="1.1" stroke-linejoin="round"/>`);
    }

    // Country code watermarks
    for (const cl of COUNTRY_LABELS) {
      const isSel = cl.cc === state.country;
      parts.push(`<text x="${projX(cl.lng).toFixed(1)}" y="${projY(cl.lat).toFixed(1)}" text-anchor="middle" fill="${isSel ? '#22D3EE' : '#334663'}" font-family="ui-monospace,monospace" font-size="${isSel ? '12' : '10'}" font-weight="700" opacity="${isSel ? '0.85' : '0.65'}">${cl.cc}</text>`);
    }

    // Draw chargers (non-selected country first, selected country on top, selected dot very top)
    const sorted = [...chargers].sort((a, b) => {
      const aSel = a.id === state.selectedChargerId ? 2 : a.country === state.country ? 1 : 0;
      const bSel = b.id === state.selectedChargerId ? 2 : b.country === state.country ? 1 : 0;
      return aSel - bSel;
    });

    for (const c of sorted) {
      const cx = projX(c.lng);
      const cy = projY(c.lat);
      const isSelected = c.id === state.selectedChargerId;
      const inActiveCountry = c.country === state.country;
      const color = kwColor(c.maxKw);
      const r = isSelected ? 6.5 : inActiveCountry ? 4.8 : 3.6;
      const opacity = isSelected ? 1 : inActiveCountry ? 0.95 : 0.45;

      if (isSelected) {
        parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="12" fill="none" stroke="${color}" stroke-width="1.4" stroke-dasharray="3 2" opacity="0.85"/>`);
      }

      parts.push(`<circle class="charger-dot" data-id="${escapeHtml(c.id)}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="${opacity}" stroke="#07090E" stroke-width="1.2">
        <title>${escapeHtml(c.operator)} ${escapeHtml(c.name)} (${c.country}) · ${c.maxKw} kW · ${c.stalls} stalls</title>
      </circle>`);
    }

    svg.innerHTML = parts.join('');

    svg.querySelectorAll('.charger-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        state.selectedChargerId = dot.getAttribute('data-id');
        renderChargerSection();
      });
    });
  }

  function renderChargerDetail(charger) {
    const card = $('charger-detail');
    if (!charger) {
      card.innerHTML = `
        <div class="cd-header">
          <div class="cd-name">No matching hubs</div>
          <span class="cd-kw">-- kW</span>
        </div>
        <div class="cd-grid">
          <span>Adjust kW filter or toggle country filter.</span>
        </div>
      `;
      return;
    }

    const color = kwColor(charger.maxKw);
    card.innerHTML = `
      <div class="cd-header">
        <div class="cd-name">${escapeHtml(charger.name)}</div>
        <span class="cd-kw" style="color:${color};border-color:${color};">${charger.maxKw} kW</span>
      </div>
      <div class="cd-grid">
        <span>Operator: <strong>${escapeHtml(charger.operator)}</strong></span>
        <span>Country: <strong>${escapeHtml(charger.country)} (${escapeHtml(charger.id)})</strong></span>
        <span>Stalls: <strong>${charger.stalls}</strong></span>
        <span>Connectors: <strong>${escapeHtml((charger.connectors || []).join(', '))}</strong></span>
        <span>Coords: <strong>${charger.lat.toFixed(2)}°N, ${charger.lng.toFixed(2)}°E</strong></span>
        <span>Hours: <strong>${escapeHtml(charger.openingHours || '24/7')}</strong></span>
      </div>
    `;
  }

  function renderChargerList(chargers) {
    const list = $('charger-list');
    list.innerHTML = '';

    // Sort active country first, then maxKw desc
    const sorted = [...chargers].sort((a, b) => {
      const aC = a.country === state.country ? 1 : 0;
      const bC = b.country === state.country ? 1 : 0;
      if (aC !== bC) return bC - aC;
      return b.maxKw - a.maxKw;
    });

    for (const c of sorted) {
      const row = document.createElement('div');
      row.className = `charger-row${c.id === state.selectedChargerId ? ' selected' : ''}`;
      row.innerHTML = `
        <div class="cr-main">
          <div class="cr-title">${escapeHtml(c.operator)} · ${escapeHtml(c.name)}</div>
          <div class="cr-sub">${escapeHtml(c.country)} · ${c.stalls} stalls · ${escapeHtml((c.connectors || []).join('/'))}</div>
        </div>
        <span class="cr-kw" style="color:${kwColor(c.maxKw)};">${c.maxKw} kW</span>
      `;
      row.addEventListener('click', () => {
        state.selectedChargerId = c.id;
        renderChargerSection();
      });
      list.appendChild(row);
    }
  }

  // Full render pass
  function updateAll() {
    if (!state.seed) return;
    const { hourly, isLive } = getActiveHourly();
    if (!hourly.length) return;

    updateHeader(isLive);
    const opt = computeOptimalWindow(hourly, state.duration, state.mode);
    const dailyAvg = updateKPIs(hourly, opt);
    updateOptimizerUI(hourly, opt, dailyAvg);
    renderMixChart(hourly, opt);
    renderChargerSection();
  }

  // Wire static UI event handlers
  function bindEvents() {
    $('country-select-mobile').addEventListener('change', (e) => {
      selectCountry(e.target.value);
    });

    $('duration-slider').addEventListener('input', (e) => {
      state.duration = parseInt(e.target.value, 10) || 4;
      updateAll();
    });

    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = btn.dataset.mode;
        document.querySelectorAll('.mode-btn').forEach((b) => {
          const active = b.dataset.mode === state.mode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', String(active));
        });
        updateAll();
      });
    });

    document.querySelectorAll('.kw-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.minKw = parseInt(pill.dataset.kw, 10) || 0;
        document.querySelectorAll('.kw-pill').forEach((p) => {
          p.classList.toggle('active', p === pill);
        });
        renderChargerSection();
      });
    });

    $('country-only-toggle').addEventListener('change', (e) => {
      state.countryOnly = Boolean(e.target.checked);
      renderChargerSection();
    });
  }

  // Bootstrap
  async function init() {
    bindEvents();
    try {
      state.seed = await loadSeedData();
      renderCountryControls();
      // Render immediately with seed data so UI is instant
      updateAll();
      // Then attempt live Energy-Charts fetch for DE in background
      const ok = await tryFetchLiveDE();
      if (ok && state.country === 'DE') {
        updateAll();
      }
    } catch (err) {
      const badge = $('data-badge');
      badge.classList.remove('loading');
      badge.classList.add('seed');
      $('data-badge-text').textContent = 'ERR';
      $('region-subtitle').textContent = `Failed to load telemetry seed: ${err.message}`;
    }
  }

  init();
})();
