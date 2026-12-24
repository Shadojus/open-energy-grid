// Builds data/energy.sqlite from data/seed.json using node:sqlite (Node >= 22.5). Output is gitignored.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] || join(root, 'data', 'energy.sqlite');
const seed = JSON.parse(readFileSync(join(root, 'data', 'seed.json'), 'utf8'));
rmSync(out, { force: true });
const db = new DatabaseSync(out);
db.exec(`
CREATE TABLE countries(country TEXT PRIMARY KEY, name TEXT, zone TEXT, avg_price_eur_mwh REAL);
CREATE TABLE hourly(country TEXT, hour INTEGER, solar_mw INT, wind_onshore_mw INT, wind_offshore_mw INT, hydro_mw INT, biomass_mw INT, nuclear_mw INT, gas_mw INT, coal_mw INT, oil_mw INT, other_mw INT, load_mw INT, renewable_share_pct REAL, co2_g_per_kwh INT, price_eur_mwh REAL, PRIMARY KEY(country,hour));
CREATE TABLE chargers(id TEXT PRIMARY KEY, name TEXT, operator TEXT, country TEXT, lat REAL, lng REAL, max_kw INT, connectors TEXT, stalls INT);
CREATE INDEX chargers_geo ON chargers(lat,lng);`);
const c = db.prepare('INSERT INTO countries VALUES(?,?,?,?)');
const h = db.prepare('INSERT INTO hourly VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const ch = db.prepare('INSERT INTO chargers VALUES(?,?,?,?,?,?,?,?,?)');
db.exec('BEGIN');
for (const [cc, v] of Object.entries(seed.countries)) c.run(cc, v.name, v.zone, v.avgPriceEurMwh);
for (const [cc, rows] of Object.entries(seed.hourly)) for (const e of rows) h.run(cc, e.hour, e.solarMw, e.windOnshoreMw, e.windOffshoreMw, e.hydroMw, e.biomassMw, e.nuclearMw, e.gasMw, e.coalMw, e.oilMw ?? 0, e.otherMw ?? 0, e.loadMw, e.renewableSharePct, e.co2IntensityGPerKwh, e.priceEurMwh);
for (const x of seed.chargers) ch.run(x.id, x.name, x.operator, x.country, x.lat, x.lng, x.maxKw, x.connectors.join(','), x.stalls);
db.exec('COMMIT');
const n = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
console.log(`built ${out}: countries=${n('countries')} hourly=${n('hourly')} chargers=${n('chargers')}`);
db.close();
