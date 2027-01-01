# open-energy-grid (`@shadojus/open-energy-grid`)

Zero-dependency European power grid generation mix, CO2 intensity (`gCO2/kWh`), day-ahead spot prices (`€/MWh`), a smart-charging window optimizer, annual electricity profiles for 214 countries, and sample EV fast-charging hubs.

**Live Tool:** <https://open-energy-grid.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)).

- **Zero runtime dependencies** (Node `>= 22.5`, Python `>= 3.9` stdlib, static self-contained `docs/` UI)
- **Live allowlisted HTTPS adapters** for [Fraunhofer ISE Energy-Charts](https://api.energy-charts.info) (`CC BY 4.0`, `/public_power?country={cc}` and `/price?bzn={bzn}`) and [SMARD Bundesnetzagentur](https://www.smard.de) (`CC BY 4.0`, parallel hourly fallback), with 15s timeout, 5-minute TTL cache, and explicit `{ isLive, fallback, liveError }` metadata
- **Offline seed** with 10 European country profiles (`DE`, `AT`, `CH`, `FR`, `NO`, `SE`, `DK`, `NL`, `ES`, `PL` plus bidding-zone aliases `DE-LU`, `NO1`–`NO5`, `DK1`–`DK2`, `SE1`–`SE4`): a synthetic typical day of hourly mix and spot prices (hours in UTC). It is the fallback when live data is unavailable and is always marked `source: "seed"`; it is **not a measurement and not a forecast**
- **Sample EV hubs**: 80 fast-charging hubs with approximate city-level coordinates and synthetic stall counts, for demos and tests. **Not a verified registry and not for navigation.** For real data use the offline import parsers for the **BNetzA Ladesäulenregister** CSV and **OpenChargeMap** JSON
- **World catalog**: annual electricity profiles for 214 countries (generation, mix, renewable share, carbon intensity, 12-year history) from Our World in Data / Ember, via `listWorldGrids()` and `getWorldGrid()`
- **Six surfaces**: ESM library + TypeScript types, HTTP REST API (OpenAPI 3.1.0, ETag `304`, `HEAD`, IPv6 `/64` rate limiter), CLI (`oeg` / `open-energy-grid`), MCP (`2024-11-05` stdio), Python package + CLI (`shadojus-energy-grid`), and the live explorer. Also included: a SQLite builder (`node:sqlite`) and a static dashboard (`docs/`)

## Install

This project is **not published on npm or PyPI**. Install only from this repository; a registry package with the same name is not ours.

```bash
npm install github:Shadojus/open-energy-grid
pip install "git+https://github.com/Shadojus/open-energy-grid.git#subdirectory=python"
```

## Quick Start (Node.js)

```js
import { getGridMix, getSpotPrices, optimalWindow, chargersNear, getWorldGrid } from '@shadojus/open-energy-grid';

const mix = await getGridMix('DE', { live: true });          // falls back to seed with { isLive, fallback, liveError }
const prices = await getSpotPrices('FR', { live: true });    // EUR/MWh via ?bzn=FR
const win = optimalWindow('DE', { durationHours: 3, mode: 'balanced' }); // typical-day seed profile, hours in UTC
const hubs = chargersNear(52.52, 13.405, { radiusKm: 25, minKw: 150 });  // sample hubs, or pass { chargers } with imported data
const jp = getWorldGrid('JP');                                // annual profile (OWID / Ember)
```

## CLI

```bash
node src/cli.mjs grid DE --live
node src/cli.mjs grid DE --hour 12
node src/cli.mjs prices FR --live
node src/cli.mjs optimal-window DE --hours 3 --mode greenest
node src/cli.mjs chargers 52.52,13.405 --radius 30 --min-kw 150
node src/cli.mjs countries
node src/cli.mjs sources
node src/cli.mjs serve --port 8787
node src/cli.mjs mcp
```

## HTTP API

| Endpoint | Description |
| --- | --- |
| `GET /health` | Liveness check |
| `GET /openapi.json` | OpenAPI 3.1.0 specification |
| `GET /v1/countries` | Supported countries and their default bidding zone |
| `GET /v1/grid/:country` | Generation mix (MW), renewable share %, CO2 intensity (`?live=true` optional, `?hour=0..23` picks the UTC hour of the seed profile) |
| `GET /v1/prices/:zone` | Day-ahead spot prices in `€/MWh` (`?live=true` optional, e.g. `DE-LU`, `AT`, `FR`, `NO1`, `NO2`, `DK1`, `NL`, `PL`) |
| `GET /v1/optimal-window?country=DE&durationHours=3&mode=balanced` | Best contiguous window over the typical-day seed profile (UTC, wraps midnight) |
| `GET /v1/chargers/near?lat=52.52&lng=13.405&radiusKm=25&minKw=50` | Nearby sample fast-charging hubs (illustrative seed) |
| `GET /v1/sources` | Data sources, licenses, and emission factors |

Supports `GET`, `HEAD` (empty body), `ETag` / `If-None-Match` (`304 Not Modified`), and IPv6 `/64` rate limiting.

## Python (`shadojus-energy-grid`)

```python
from shadojus_energy_grid import get_grid_mix, get_spot_prices, optimal_window, chargers_near

print(get_grid_mix("DE", live=True))
print(get_spot_prices("NO1", live=True))
print(optimal_window("DE", duration_hours=3, mode="balanced"))
print(chargers_near(52.52, 13.405, radius_km=30, min_kw=150))
```

## What the numbers mean

- **Mix**: ten sources in MW (`solarMw`, `windOnshoreMw`, `windOffshoreMw`, `hydroMw`, `biomassMw`, `nuclearMw`, `gasMw`, `coalMw`, `oilMw`, `otherMw`). Pumped storage, load and cross-border trading are not generation and stay out. Geothermal and "other renewables" count as `biomassMw`, waste and unspecified sources as `otherMw`.
- **Renewable share**: solar, wind, hydro and biomass as a share of that total.
- **CO2 intensity**: the mix weighted with lifecycle emission factors (IPCC AR5 medians; oil 650 and other 350 g/kWh are working values without an IPCC median). It describes generation inside the zone, not imports.
- **Live vs. seed**: every answer says where it comes from. `isLive: true` is a measurement from Energy-Charts or SMARD with its `timestamp`. `source: "seed"` is the synthetic typical day; with `fallback: true` a live request failed and `liveError` says why.
- **Live prices** come as Energy-Charts delivers them: the latest points of the zone's current day, up to 96, hourly or quarter-hourly depending on the zone.

## Security

See [SECURITY.md](./SECURITY.md) for reporting, the design guarantees, and `TRUST_PROXY` when running the HTTP server behind a reverse proxy.

## Tests & SQLite Build

```bash
npm test
node tools/build-data.mjs   # data/energy.sqlite from the seed
node tools/gen-seed.mjs     # regenerates the seed and its copies in docs/ and python/
python -B -m unittest discover -s python/tests -t python
```

## Data Sources & Attribution

- **Fraunhofer ISE Energy-Charts** (`https://api.energy-charts.info`) — `CC BY 4.0` (live generation mix & `?bzn=` spot prices). Attribution: Fraunhofer ISE, energy-charts.info
- **SMARD — Bundesnetzagentur** (`https://www.smard.de`) — `CC BY 4.0` (live hourly fallback for DE and AT). Attribution: Bundesnetzagentur | SMARD.de
- **Our World in Data energy dataset** (`https://github.com/owid/energy-data`) — `CC BY 4.0`, bundled as `data/world-grids.json.gz` (annual profiles for 214 countries, snapshot of 2026-11-29). Attribution: Ember; Energy Institute – Statistical Review of World Energy; processed by Our World in Data
- **Bundled synthetic seed & sample EV fast-charging hubs** (`data/seed.json`) — `CC0-1.0`: typical-day profiles and 80 sample hubs (approximate locations, synthetic stall counts)
- **Offline parsers only, no data bundled**: BNetzA Ladesäulenregister CSV (`CC BY 4.0`) and OpenChargeMap JSON (`CC BY 4.0`)

The machine-readable list is `data/SOURCES.json` (`GET /v1/sources`).

## License

MIT — see [LICENSE](./LICENSE).
