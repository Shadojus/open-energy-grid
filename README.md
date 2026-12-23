# open-energy-grid (`@shadojus/open-energy-grid`)

Zero-dependency European Power Grid Generation Mix, CO2 Intensity (`gCO2/kWh`), Day-Ahead Spot Prices (`€/MWh`), Smart-Charging Window Optimizer, and Public EV Fast-Charging Hubs.

**Live Tool:** <https://open-energy-grid.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)).

- **Zero runtime dependencies** (Node `>= 22.5`, Python `>= 3.9` stdlib, static self-contained `docs/` UI)
- **Live allowlisted HTTPS adapters** for [Fraunhofer ISE Energy-Charts](https://api.energy-charts.info) (`CC BY 4.0`, `/public_power?country={cc}` and `/price?bzn={bzn}`) and [SMARD Bundesnetzagentur](https://www.smard.de) (`CC BY 4.0`, parallel hourly fallback), with 15s timeout, 5-minute TTL cache, and explicit `{ isLive, fallback, liveError }` metadata
- **Offline seed & curated EV hubs** with 10 European country profiles (`DE`, `AT`, `CH`, `FR`, `NO`, `SE`, `DK`, `NL`, `ES`, `PL` plus bidding-zone aliases `DE-LU`, `NO1`–`NO5`, `DK1`–`DK2`, `SE1`–`SE4`), 24h hourly mix & spot price curves, 80 curated offline public fast-charging hubs, and offline import parsers for **BNetzA Ladesäulenregister** CSV and **OpenChargeMap** JSON
- **Multiple surfaces**: ESM Library + TypeScript types, HTTP REST API (OpenAPI 3.1.0, ETag `304`, `HEAD`, IPv6 `/64` rate limiter), CLI (`oeg` / `open-energy-grid`), MCP (`2024-11-05` stdio), Python package + CLI (`shadojus-energy-grid`), SQLite builder (`node:sqlite`), and interactive dark-instrument dashboard (`docs/`)

## Install

This project is **not published on npm or PyPI**. Install only from this repository; a registry package with the same name is not ours.

```bash
npm install github:Shadojus/open-energy-grid
pip install "git+https://github.com/Shadojus/open-energy-grid.git#subdirectory=python"
```

## Quick Start (Node.js)

```js
import { getGridMix, getSpotPrices, optimalWindow, chargersNear } from '@shadojus/open-energy-grid';

const mix = await getGridMix('DE', { live: true });          // falls back to seed with { isLive, fallback, liveError }
const prices = await getSpotPrices('FR', { live: true });    // EUR/MWh via ?bzn=FR
const win = optimalWindow('DE', { durationHours: 3, mode: 'balanced' }); // 'greenest' | 'cheapest' | 'balanced'
const hubs = chargersNear(52.52, 13.405, { radiusKm: 25, minKw: 150 });  // curated offline dataset
```

## CLI

```bash
node src/cli.mjs grid DE --live
node src/cli.mjs prices FR --live
node src/cli.mjs optimal-window DE --hours 3 --mode greenest
node src/cli.mjs chargers 52.52,13.405 --radius 30 --min-kw 150
node src/cli.mjs sources
node src/cli.mjs serve --port 8787
node src/cli.mjs mcp
```

## HTTP API

| Endpoint | Description |
| --- | --- |
| `GET /health` | Liveness check |
| `GET /openapi.json` | OpenAPI 3.1.0 specification |
| `GET /v1/grid/:country` | Generation mix (MW), renewable share %, CO2 intensity (`?live=true` optional) |
| `GET /v1/prices/:zone` | Day-ahead spot prices in `€/MWh` (`?live=true` optional, e.g. `DE-LU`, `AT`, `FR`, `NO1`, `NO2`, `DK1`, `NL`, `PL`) |
| `GET /v1/optimal-window?country=DE&durationHours=3&mode=balanced` | Best contiguous smart-charging window |
| `GET /v1/chargers/near?lat=52.52&lng=13.405&radiusKm=25&minKw=50` | Nearby public fast-charging hubs (curated offline dataset) |
| `GET /v1/sources` | Data sources, licenses, and IPCC emission factors |

Supports `GET`, `HEAD` (empty body), `ETag` / `If-None-Match` (`304 Not Modified`), and IPv6 `/64` rate limiting.

## Python (`shadojus-energy-grid`)

```python
from shadojus_energy_grid import get_grid_mix, get_spot_prices, optimal_window, chargers_near

print(get_grid_mix("DE", live=True))
print(get_spot_prices("NO1", live=True))
print(optimal_window("DE", duration_hours=3, mode="balanced"))
print(chargers_near(52.52, 13.405, radius_km=30, min_kw=150))
```

## Security

See [SECURITY.md](./SECURITY.md) for reporting, the design guarantees, and `TRUST_PROXY` when running the HTTP server behind a reverse proxy.

## Tests & SQLite Build

```bash
npm test
node tools/build-data.mjs
python -B -m unittest discover -s python/tests -t python
```

## Data Sources & Attribution

- **Fraunhofer ISE Energy-Charts** (`https://api.energy-charts.info`) — `CC BY 4.0` (live generation mix & `?bzn=` spot prices)
- **SMARD — Bundesnetzagentur** (`https://www.smard.de`) — `CC BY 4.0` (live parallel hourly fallback)
- **Bundled `data/seed.json`** — `CC0-1.0` illustrative 24h profiles + 80 curated offline European EV fast-charging hubs (offline schema parsers included for BNetzA Ladesäulenregister CSV & OpenChargeMap JSON)

## License

MIT — see [LICENSE](./LICENSE).
