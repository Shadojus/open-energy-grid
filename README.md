# open-energy-grid (`@shadojus/open-energy-grid`)

Zero-dependency European Power Grid Generation Mix, CO2 Intensity (`gCO2/kWh`), Day-Ahead Spot Prices (`€/MWh`), Smart-Charging Window Optimizer, and Public EV Fast-Charging Hubs.

- **Zero runtime dependencies** (Node `>= 22.5`, Python `>= 3.9` stdlib, static zero-build `docs/` UI)
- **Live allowlisted HTTPS adapters** for [Fraunhofer ISE Energy-Charts](https://api.energy-charts.info) (`CC BY 4.0`) and [SMARD Bundesnetzagentur](https://www.smard.de) (`CC BY 4.0`), plus parsers for **BNetzA Ladesäulenregister** CSV and **OpenChargeMap** JSON
- **Offline seed fallback** with 10 European country profiles (`DE`, `AT`, `CH`, `FR`, `NO`, `SE`, `DK`, `NL`, `ES`, `PL`), 24h hourly mix & spot price curves, and 80 curated public fast-charging hubs
- **Multiple surfaces**: ESM Library + TypeScript types, HTTP REST API (OpenAPI 3.1.0, ETag `304`, IPv6 `/64` rate limiter), CLI (`oeg`), MCP (`2024-11-05` stdio), Python package (`shadojus-energy-grid`), SQLite builder (`node:sqlite`), and interactive dark-instrument dashboard (`docs/`)

## Quick Start (Node.js)

```js
import { getGridMix, getSpotPrices, optimalWindow, chargersNear } from '@shadojus/open-energy-grid';

const mix = await getGridMix('DE', { live: true });          // falls back to seed if offline
const prices = await getSpotPrices('DE-LU', { live: true }); // EUR/MWh
const win = optimalWindow('DE', { durationHours: 3, mode: 'balanced' }); // 'greenest' | 'cheapest' | 'balanced'
const hubs = chargersNear(52.52, 13.405, { radiusKm: 25, minKw: 150 });
```

## CLI

```bash
node src/cli.mjs grid DE
node src/cli.mjs prices DE-LU
node src/cli.mjs window DE --hours 3 --mode greenest
node src/cli.mjs chargers 52.52 13.405 --radius 30 --min-kw 150
node src/cli.mjs sources
node src/cli.mjs serve   # HTTP API on :8787
node src/cli.mjs mcp     # MCP 2024-11-05 stdio server
```

## HTTP API

| Endpoint | Description |
| --- | --- |
| `GET /health` | Liveness check |
| `GET /openapi.json` | OpenAPI 3.1.0 specification |
| `GET /v1/grid/:country` | Generation mix (MW), renewable share %, CO2 intensity (`?live=true` optional) |
| `GET /v1/prices/:zone` | Day-ahead spot prices in `€/MWh` (`?live=true` optional) |
| `GET /v1/optimal-window?country=DE&durationHours=3&mode=balanced` | Best contiguous smart-charging window |
| `GET /v1/chargers/near?lat=52.52&lng=13.405&radiusKm=25&minKw=50` | Nearby public fast-charging hubs |
| `GET /v1/sources` | Data sources, licenses, and IPCC emission factors |

Supports `ETag` / `If-None-Match` (`304 Not Modified`) and IPv6 `/64` rate limiting.

## Python (`shadojus-energy-grid`)

```python
from shadojus_energy_grid import get_grid_mix, get_spot_prices, optimal_window, chargers_near

print(get_grid_mix("DE"))
print(optimal_window("DE", duration_hours=3, mode="balanced"))
print(chargers_near(52.52, 13.405, radius_km=30, min_kw=150))
```

## Tests & SQLite Build

```bash
npm test
node tools/build-data.mjs
python -m unittest discover -s python/tests -t python
```

## Data Sources & Attribution

- **Fraunhofer ISE Energy-Charts** (`https://api.energy-charts.info`) — `CC BY 4.0`
- **SMARD — Bundesnetzagentur** (`https://www.smard.de`) — `CC BY 4.0`
- **BNetzA Ladesäulenregister** & **OpenChargeMap** — `CC BY 4.0`
- **Bundled `data/seed.json`** — `CC0-1.0` illustrative synthetic profiles (not live measurements)

## License

MIT — see [LICENSE](./LICENSE).
