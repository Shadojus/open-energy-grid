// Deterministic generator for the bundled seed (illustrative, realistic-magnitude profiles; NOT live data).
// Writes data/seed.json and its two copies (docs/, python/) so the three can never drift apart.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// name, default bidding zone, average day-ahead price (EUR/MWh), average MW per source
const C = {
  DE: ['Germany', 'DE-LU', 82, { solarMw: 9000, windOnshoreMw: 14000, windOffshoreMw: 2800, hydroMw: 1700, biomassMw: 4200, nuclearMw: 0, gasMw: 6500, coalMw: 14000 }],
  AT: ['Austria', 'AT', 85, { solarMw: 1500, windOnshoreMw: 1700, windOffshoreMw: 0, hydroMw: 5200, biomassMw: 450, nuclearMw: 0, gasMw: 1100, coalMw: 100 }],
  CH: ['Switzerland', 'CH', 88, { solarMw: 1200, windOnshoreMw: 40, windOffshoreMw: 0, hydroMw: 4600, biomassMw: 150, nuclearMw: 2900, gasMw: 60, coalMw: 0 }],
  FR: ['France', 'FR', 62, { solarMw: 4500, windOnshoreMw: 4800, windOffshoreMw: 200, hydroMw: 6200, biomassMw: 700, nuclearMw: 38000, gasMw: 1800, coalMw: 150 }],
  NO: ['Norway', 'NO2', 48, { solarMw: 40, windOnshoreMw: 2200, windOffshoreMw: 0, hydroMw: 14500, biomassMw: 30, nuclearMw: 0, gasMw: 250, coalMw: 0 }],
  SE: ['Sweden', 'SE3', 44, { solarMw: 350, windOnshoreMw: 4200, windOffshoreMw: 300, hydroMw: 6200, biomassMw: 1100, nuclearMw: 6800, gasMw: 100, coalMw: 0 }],
  DK: ['Denmark', 'DK1', 74, { solarMw: 700, windOnshoreMw: 1800, windOffshoreMw: 1100, hydroMw: 0, biomassMw: 1000, nuclearMw: 0, gasMw: 350, coalMw: 500 }],
  NL: ['Netherlands', 'NL', 89, { solarMw: 3800, windOnshoreMw: 2000, windOffshoreMw: 1600, hydroMw: 0, biomassMw: 500, nuclearMw: 480, gasMw: 6500, coalMw: 1800 }],
  ES: ['Spain', 'ES', 58, { solarMw: 6500, windOnshoreMw: 6200, windOffshoreMw: 0, hydroMw: 2800, biomassMw: 300, nuclearMw: 6000, gasMw: 4200, coalMw: 300 }],
  PL: ['Poland', 'PL', 105, { solarMw: 2200, windOnshoreMw: 3200, windOffshoreMw: 0, hydroMw: 250, biomassMw: 600, nuclearMw: 0, gasMw: 2300, coalMw: 11500 }],
};
// lifecycle gCO2/kWh, same values as EMISSION_FACTORS in src/index.mjs
const EF = { solarMw: 41, windOnshoreMw: 11, windOffshoreMw: 12, hydroMw: 24, biomassMw: 230, nuclearMw: 12, gasMw: 490, coalMw: 820, oilMw: 650, otherMw: 350 };
const SRC = Object.keys(EF);
const sh = (h) => Math.max(0, Math.sin(((h - 6) / 12) * Math.PI)); // solar shape 6-18h
const out = {
  schema: 1,
  note: 'Illustrative seed profiles, not live measurements. Typical-day synthetic curves, hours in UTC.',
  chargersNote: 'Sample fast-charging hubs for demos and tests: approximate city-level coordinates and synthetic stall counts. Not a verified registry and not for navigation; import real data with parseBnetzaCsv / parseOpenChargeMap.',
  license: 'CC0-1.0 (synthetic)', countries: {}, hourly: {}, chargers: [],
};
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
for (const [cc, [name, zone, price, mix]] of Object.entries(C)) {
  out.countries[cc] = { name, zone, avgPriceEurMwh: price, avgMixMw: mix };
  const hours = [];
  const windPhase = rnd() * 6;
  for (let h = 0; h < 24; h++) {
    const m = {};
    const solarF = sh(h) * 2.0 * (h >= 6 && h <= 18 ? 1 : 0);
    const windF = 1 + 0.35 * Math.sin(((h + windPhase) / 24) * 2 * Math.PI);
    m.solarMw = Math.round(mix.solarMw * solarF);
    m.windOnshoreMw = Math.round(mix.windOnshoreMw * windF);
    m.windOffshoreMw = Math.round(mix.windOffshoreMw * (windF * 1.05));
    m.hydroMw = Math.round(mix.hydroMw * (0.9 + 0.2 * Math.sin(((h - 8) / 24) * 2 * Math.PI)));
    m.biomassMw = mix.biomassMw;
    m.nuclearMw = mix.nuclearMw;
    const demand = 1 + 0.18 * Math.sin(((h - 9) / 24) * 2 * Math.PI) + (h >= 17 && h <= 20 ? 0.08 : 0);
    const base = Object.values(mix).reduce((a, b) => a + b, 0) * demand;
    const clean = m.solarMw + m.windOnshoreMw + m.windOffshoreMw + m.hydroMw + m.biomassMw + m.nuclearMw;
    const fossilNeed = Math.max(0, base - clean);
    const gasShare = (mix.gasMw + 1) / (mix.gasMw + mix.coalMw + 1);
    m.gasMw = Math.round(fossilNeed * gasShare);
    m.coalMw = Math.round(fossilNeed * (1 - gasShare));
    m.oilMw = 0; // the typical-day profiles model no oil or unspecified generation
    m.otherMw = 0;
    const total = SRC.reduce((a, k) => a + m[k], 0);
    const ren = m.solarMw + m.windOnshoreMw + m.windOffshoreMw + m.hydroMw + m.biomassMw;
    const co2 = SRC.reduce((a, k) => a + m[k] * EF[k], 0) / total;
    const scarcity = fossilNeed / (base || 1);
    let p = price * (0.55 + 1.3 * scarcity + (h >= 17 && h <= 20 ? 0.25 : 0) - 0.25 * (sh(h) > 0.6 ? 1 : 0) * (mix.solarMw / (base || 1)) * 8);
    p = Math.round((p + (rnd() - 0.5) * 4) * 100) / 100;
    hours.push({ hour: h, ...m, loadMw: Math.round(base), renewableSharePct: Math.round((ren / total) * 1000) / 10, co2IntensityGPerKwh: Math.round(co2), priceEurMwh: p });
  }
  // Scale the curve so that its mean is the stated average price: shape stays, level matches avgPriceEurMwh.
  const scale = price / (hours.reduce((a, e) => a + e.priceEurMwh, 0) / hours.length);
  for (const e of hours) e.priceEurMwh = Math.round(e.priceEurMwh * scale * 100) / 100;
  out.hourly[cc] = hours;
}
// 80 sample fast-charging hubs (approximate locations, see chargersNote): [operator, name, country, lat, lng, kw, connectors]
const H = [
  ['IONITY', 'Wilnsdorf Ost', 'DE', 50.7766, 8.0905, 350, 'CCS'], ['IONITY', 'Montabaur', 'DE', 50.4467, 7.8336, 350, 'CCS'],
  ['Tesla', 'Supercharger Berlin Lichtenberg', 'DE', 52.5160, 13.5130, 250, 'NACS/CCS'], ['EnBW', 'Hypernetz Hamburg Nord', 'DE', 53.6240, 9.9800, 300, 'CCS'],
  ['Fastned', 'Munich Ost', 'DE', 48.1330, 11.7000, 300, 'CCS'], ['Allego', 'Cologne Porz', 'DE', 50.8800, 7.0500, 300, 'CCS'],
  ['IONITY', 'Frankfurt Kelsterbach', 'DE', 50.0700, 8.5300, 350, 'CCS'], ['Tesla', 'Supercharger Stuttgart Zuffenhausen', 'DE', 48.8350, 9.1700, 250, 'NACS/CCS'],
  ['EnBW', 'Leipzig Messe', 'DE', 51.3970, 12.4000, 300, 'CCS'], ['Aral pulse', 'Dresden Nord', 'DE', 51.0900, 13.7400, 300, 'CCS'],
  ['Fastned', 'Hannover Messe', 'DE', 52.3200, 9.8100, 300, 'CCS'], ['Electrify', 'Nuremberg Hafen', 'DE', 49.4300, 11.0900, 350, 'CCS'],
  ['IONITY', 'Bremen Horn', 'DE', 53.1000, 8.8800, 350, 'CCS'], ['EnBW', 'Dortmund Hbf', 'DE', 51.5180, 7.4600, 200, 'CCS'],
  ['IONITY', 'Vienna Vösendorf', 'AT', 48.1200, 16.3300, 350, 'CCS'], ['Smatrics', 'Salzburg Nord', 'AT', 47.8300, 13.0400, 300, 'CCS'],
  ['Tesla', 'Supercharger Graz', 'AT', 47.0300, 15.4300, 250, 'NACS/CCS'], ['IONITY', 'Innsbruck Ost', 'AT', 47.2600, 11.4500, 350, 'CCS'],
  ['Smatrics', 'Linz Pichling', 'AT', 48.2400, 14.3400, 300, 'CCS'], ['EVN', 'St. Pölten', 'AT', 48.2000, 15.6300, 150, 'CCS'],
  ['Tesla', 'Supercharger Zurich Oerlikon', 'CH', 47.4100, 8.5500, 250, 'NACS/CCS'], ['Swisscharge', 'Bern Wankdorf', 'CH', 46.9600, 7.4600, 300, 'CCS'],
  ['IONITY', 'Basel Nord', 'CH', 47.5800, 7.5900, 350, 'CCS'], ['Move', 'Lausanne Vennes', 'CH', 46.5300, 6.6600, 150, 'CCS'],
  ['Evpass', 'Geneva Meyrin', 'CH', 46.2300, 6.0800, 150, 'CCS'], ['Tesla', 'Supercharger Lugano', 'CH', 46.0100, 8.9500, 250, 'NACS/CCS'],
  ['IONITY', 'Paris Roissy', 'FR', 49.0000, 2.5200, 350, 'CCS'], ['Tesla', 'Supercharger Lyon Vaise', 'FR', 45.7800, 4.8000, 250, 'NACS/CCS'],
  ['Fastned', 'Lille Seclin', 'FR', 50.5400, 3.0300, 300, 'CCS'], ['TotalEnergies', 'Marseille Plan de Campagne', 'FR', 43.4300, 5.3300, 300, 'CCS'],
  ['IONITY', 'Strasbourg Nord', 'FR', 48.6200, 7.7600, 350, 'CCS'], ['Electra', 'Bordeaux Mérignac', 'FR', 44.8300, -0.6900, 300, 'CCS'],
  ['Electra', 'Toulouse Blagnac', 'FR', 43.6400, 1.3700, 300, 'CCS'], ['Allego', 'Nantes Atlantis', 'FR', 47.2300, -1.6300, 150, 'CCS'],
  ['Mer', 'Oslo Lørenskog', 'NO', 59.9300, 10.9600, 300, 'CCS'], ['Recharge', 'Bergen Åsane', 'NO', 60.4700, 5.3300, 300, 'CCS'],
  ['Tesla', 'Supercharger Trondheim', 'NO', 63.4300, 10.4000, 250, 'NACS/CCS'], ['Ionity', 'Stavanger Forus', 'NO', 58.9100, 5.7200, 350, 'CCS'],
  ['Fortum', 'Drammen', 'NO', 59.7400, 10.2000, 150, 'CCS'], ['Circle K', 'Kristiansand', 'NO', 58.1500, 8.0200, 150, 'CCS'],
  ['Vattenfall', 'Stockholm Järva', 'SE', 59.4000, 17.9400, 300, 'CCS'], ['Ionity', 'Gothenburg Landvetter', 'SE', 57.7000, 12.2800, 350, 'CCS'],
  ['Tesla', 'Supercharger Malmö', 'SE', 55.5800, 13.0300, 250, 'NACS/CCS'], ['Recharge', 'Uppsala', 'SE', 59.8600, 17.6400, 150, 'CCS'],
  ['Mer', 'Linköping', 'SE', 58.4100, 15.6200, 150, 'CCS'], ['Circle K', 'Örebro', 'SE', 59.2700, 15.2100, 150, 'CCS'],
  ['Clever', 'Copenhagen Ishøj', 'DK', 55.6100, 12.3600, 300, 'CCS'], ['Ionity', 'Aarhus Syd', 'DK', 56.0900, 10.2000, 350, 'CCS'],
  ['Tesla', 'Supercharger Odense', 'DK', 55.4000, 10.4000, 250, 'NACS/CCS'], ['Clever', 'Aalborg', 'DK', 57.0300, 9.9200, 300, 'CCS'],
  ['Fastned', 'Esbjerg', 'DK', 55.4700, 8.4500, 300, 'CCS'], ['Clever', 'Kolding', 'DK', 55.4900, 9.4700, 300, 'CCS'],
  ['Fastned', 'Amsterdam Zuidoost', 'NL', 52.3100, 4.9500, 300, 'CCS'], ['Allego', 'Rotterdam Alexander', 'NL', 51.9500, 4.5400, 300, 'CCS'],
  ['Ionity', 'Utrecht Leidsche Rijn', 'NL', 52.0900, 5.0500, 350, 'CCS'], ['Tesla', 'Supercharger Eindhoven', 'NL', 51.4400, 5.4700, 250, 'NACS/CCS'],
  ['Fastned', 'Groningen Eemshaven', 'NL', 53.2200, 6.5700, 300, 'CCS'], ['Shell Recharge', 'The Hague Zuid', 'NL', 52.0500, 4.3200, 150, 'CCS'],
  ['Fastned', 'Maastricht', 'NL', 50.8500, 5.7000, 300, 'CCS'], ['Allego', 'Zwolle', 'NL', 52.5000, 6.0900, 150, 'CCS'],
  ['Iberdrola', 'Madrid Vallecas', 'ES', 40.3700, -3.6200, 350, 'CCS'], ['Tesla', 'Supercharger Barcelona Zona Franca', 'ES', 41.3500, 2.1300, 250, 'NACS/CCS'],
  ['Ionity', 'Valencia Paterna', 'ES', 39.5000, -0.4400, 350, 'CCS'], ['Zunder', 'Seville Este', 'ES', 37.3900, -5.9000, 150, 'CCS'],
  ['Repsol', 'Zaragoza Plaza', 'ES', 41.6600, -0.9300, 150, 'CCS'], ['Iberdrola', 'Bilbao Zorrotza', 'ES', 43.2600, -2.9600, 150, 'CCS'],
  ['Ionity', 'Málaga Alhaurín', 'ES', 36.6600, -4.5600, 350, 'CCS'], ['Zunder', 'Valladolid', 'ES', 41.6400, -4.7300, 150, 'CCS'],
  ['GreenWay', 'Warsaw Janki', 'PL', 52.1400, 20.9300, 350, 'CCS'], ['Ionity', 'Kraków Balice', 'PL', 50.0800, 19.8000, 350, 'CCS'],
  ['Orlen Charge', 'Wrocław Bielany', 'PL', 51.0700, 16.9500, 150, 'CCS'], ['Tesla', 'Supercharger Gdańsk', 'PL', 54.3600, 18.5800, 250, 'NACS/CCS'],
  ['GreenWay', 'Poznań Komorniki', 'PL', 52.3400, 16.7900, 150, 'CCS'], ['Orlen Charge', 'Katowice', 'PL', 50.2400, 19.0000, 150, 'CCS'],
  ['GreenWay', 'Łódź Stryków', 'PL', 51.9000, 19.6000, 350, 'CCS'], ['Ionity', 'Szczecin', 'PL', 53.4000, 14.6000, 350, 'CCS'],
  ['EnBW', 'Kassel Lohfelden', 'DE', 51.2900, 9.5300, 300, 'CCS'], ['Fastned', 'Karlsruhe Ost', 'DE', 49.0100, 8.4800, 300, 'CCS'],
  ['IONITY', 'Rostock Ost', 'DE', 54.0900, 12.2000, 350, 'CCS'], ['Tesla', 'Supercharger Salzburg Wals', 'AT', 47.8000, 12.9600, 250, 'NACS/CCS'],
];
H.forEach(([operator, name, country, lat, lng, maxKw, conn], i) => {
  out.chargers.push({ id: `OEG-${String(i + 1).padStart(3, '0')}`, name, operator, country, lat, lng, maxKw, connectors: conn.split('/'), stalls: 4 + ((i * 7) % 17), openingHours: '24/7' });
});
for (const dir of [['data'], ['docs'], ['python', 'shadojus_energy_grid']]) {
  mkdirSync(join(root, ...dir), { recursive: true });
  writeFileSync(join(root, ...dir, 'seed.json'), JSON.stringify(out));
}
console.log('chargers', out.chargers.length);
