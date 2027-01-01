"""shadojus-energy-grid — zero-dependency Python stdlib core."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple
import urllib.error
import urllib.parse
import urllib.request

__version__ = "0.2.0"

SOURCE_KEYS = (
    "solarMw",
    "windOnshoreMw",
    "windOffshoreMw",
    "hydroMw",
    "biomassMw",
    "nuclearMw",
    "gasMw",
    "coalMw",
    "oilMw",
    "otherMw",
)

RENEWABLE_KEYS = (
    "solarMw",
    "windOnshoreMw",
    "windOffshoreMw",
    "hydroMw",
    "biomassMw",
)

EMISSION_FACTORS: Dict[str, int] = {
    "solarMw": 41,
    "windOnshoreMw": 11,
    "windOffshoreMw": 12,
    "hydroMw": 24,
    "biomassMw": 230,
    "nuclearMw": 12,
    "gasMw": 490,
    "coalMw": 820,
    # No IPCC AR5 median for these two: common working values, see data/SOURCES.json.
    "oilMw": 650,
    "otherMw": 350,
}

MODES = ("greenest", "cheapest", "balanced")
ALLOWED_HOSTS = ("api.energy-charts.info", "www.smard.de")
LIVE_CACHE_TTL_SEC = 300.0
MAX_UPSTREAM_BYTES = 5 * 1024 * 1024

ZONE_ALIASES: Dict[str, str] = {
    "DE-LU": "DE",
    "AT": "AT",
    "CH": "CH",
    "FR": "FR",
    "NL": "NL",
    "ES": "ES",
    "PL": "PL",
    "NO1": "NO",
    "NO2": "NO",
    "NO3": "NO",
    "NO4": "NO",
    "NO5": "NO",
    "DK1": "DK",
    "DK2": "DK",
    "SE1": "SE",
    "SE2": "SE",
    "SE3": "SE",
    "SE4": "SE",
}

SMARD_FILTERS: Dict[int, str] = {
    1223: "coalMw",
    1225: "windOffshoreMw",
    4067: "windOnshoreMw",
    4068: "solarMw",
    4069: "coalMw",
    1226: "hydroMw",
    4066: "biomassMw",
    4071: "gasMw",
    1227: "otherMw",  # "Sonstige Konventionelle"
    1228: "biomassMw",  # "Sonstige Erneuerbare": mostly landfill, sewage and mine gas, geothermal
}
# Every SMARD region publishes solar: its index names the current weekly file.
_SMARD_INDEX_FILTER = 4068

_EC_PATTERNS = (
    (re.compile(r"^solar", re.I), "solarMw"),
    (re.compile(r"wind offshore", re.I), "windOffshoreMw"),
    (re.compile(r"wind onshore", re.I), "windOnshoreMw"),
    (re.compile(r"^hydro (run|water)|^hydro$", re.I), "hydroMw"),
    (re.compile(r"biomass|geothermal|other renewables", re.I), "biomassMw"),
    (re.compile(r"nuclear", re.I), "nuclearMw"),
    (re.compile(r"fossil gas|fossil coal-derived gas", re.I), "gasMw"),
    (re.compile(r"hard coal|brown coal|lignite|peat", re.I), "coalMw"),
    (re.compile(r"fossil oil|oil shale", re.I), "oilMw"),
    (re.compile(r"waste|others", re.I), "otherMw"),
)

_SEED_CACHE: Optional[Dict[str, Any]] = None
_LIVE_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def load_seed() -> Dict[str, Any]:
    """Load and cache the bundled seed.json dataset."""
    global _SEED_CACHE
    if _SEED_CACHE is None:
        seed_path = Path(__file__).resolve().parent / "seed.json"
        if seed_path.exists():
            with seed_path.open("r", encoding="utf-8") as fh:
                _SEED_CACHE = json.load(fh)
        else:
            import importlib.resources as resources

            _SEED_CACHE = json.loads(resources.read_text("shadojus_energy_grid", "seed.json"))
    return _SEED_CACHE


def _printable(value: Any, limit: int = 40) -> str:
    """Caller input echoed in messages: control characters stripped, length capped."""
    import unicodedata

    text = "" if value is None else str(value)
    return "".join(ch for ch in text if unicodedata.category(ch)[0] != "C" and unicodedata.category(ch) not in ("Zl", "Zp"))[:limit]


def _round_half_up(value: float, digits: int = 0) -> float:
    """Round like JavaScript's Math.round so that every surface reports the same number."""
    factor = 10 ** digits
    return math.floor(value * factor + 0.5) / factor


def resolve_zone(country_or_zone: str) -> Tuple[str, str]:
    """Resolve an ISO country code or bidding zone (including NO1..NO5, DK1..DK2, SE1..SE4) to (country, zone)."""
    if not isinstance(country_or_zone, str) or not country_or_zone.strip():
        raise ValueError("country/zone must be a non-empty string")
    seed = load_seed()
    key = country_or_zone.strip().upper()
    countries = seed["countries"]
    if key in countries:
        return key, str(countries[key]["zone"])
    if key in ZONE_ALIASES:
        return ZONE_ALIASES[key], key
    for cc, meta in countries.items():
        if str(meta.get("zone", "")).upper() == key:
            return cc, str(meta["zone"])
    supported = ", ".join(countries.keys())
    raise ValueError(
        f"unknown country/zone '{_printable(country_or_zone)}'. Supported: {supported}, DE-LU, NO1..NO5, DK1..DK2, SE1..SE4"
    )


def resolve_country(country_or_zone: str) -> str:
    """Resolve an ISO country code (e.g. 'DE') or bidding zone (e.g. 'DE-LU', 'NO1') to a country code."""
    return resolve_zone(country_or_zone)[0]


def assert_allowed_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    # netloc must be the bare host: no credentials, no port
    if parsed.scheme != "https" or parsed.netloc.lower() not in ALLOWED_HOSTS:
        raise ValueError(f"host not allowlisted: {parsed.hostname}")
    return url


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects: they would leave the host allowlist."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _fetch_json(url: str, timeout_sec: float = 15.0) -> Any:
    safe = assert_allowed_url(url)
    req = urllib.request.Request(
        safe,
        headers={"Accept": "application/json", "User-Agent": f"shadojus-energy-grid/{__version__}"},
    )
    with _OPENER.open(req, timeout=timeout_sec) as resp:
        raw = resp.read(MAX_UPSTREAM_BYTES + 1)
    if len(raw) > MAX_UPSTREAM_BYTES:
        raise ValueError("upstream response too large")
    return json.loads(raw.decode("utf-8"))


def summarize(mix: Dict[str, Any]) -> Dict[str, Any]:
    """Compute totalMw, renewableSharePct, and co2IntensityGPerKwh from a generation mix dict."""
    total = sum(float(mix.get(k, 0) or 0) for k in SOURCE_KEYS)
    renewable = sum(float(mix.get(k, 0) or 0) for k in RENEWABLE_KEYS)
    co2 = sum(float(mix.get(k, 0) or 0) * EMISSION_FACTORS[k] for k in SOURCE_KEYS)
    return {
        "totalMw": int(_round_half_up(total)),
        "renewableSharePct": _round_half_up((renewable / total) * 100.0, 1) if total else 0.0,
        "co2IntensityGPerKwh": int(_round_half_up(co2 / total)) if total else 0,
    }


def _price_stats(values: Sequence[float]) -> Dict[str, float]:
    total = sum(values)
    return {
        "minEurMwh": min(values),
        "maxEurMwh": max(values),
        "avgEurMwh": _round_half_up(total / len(values), 2),
    }


def _fetch_smard_mix(region: str, timeout_sec: float = 8.0) -> Tuple[Dict[str, int], int]:
    idx = _fetch_json(f"https://www.smard.de/app/chart_data/{_SMARD_INDEX_FILTER}/{region}/index_hour.json", timeout_sec)
    stamps = idx.get("timestamps") or []
    if not stamps:
        raise ValueError("SMARD index empty")

    def _publishes(flt: int) -> bool:
        try:
            own = _fetch_json(f"https://www.smard.de/app/chart_data/{flt}/{region}/index_hour.json", timeout_sec)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return False
            raise
        return bool(own.get("timestamps"))

    def _load(stamp: Any) -> Tuple[Dict[str, int], int]:
        # The stamp comes from upstream and becomes part of the next URL.
        if type(stamp) is not int or stamp < 0:
            raise ValueError("SMARD index malformed")

        def _one(item: Tuple[int, str]) -> Optional[Dict[int, float]]:
            flt, _key = item
            try:
                data = _fetch_json(
                    f"https://www.smard.de/app/chart_data/{flt}/{region}/{flt}_{region}_hour_{stamp}.json",
                    timeout_sec,
                )
            except urllib.error.HTTPError as exc:
                # A region does not publish every source (AT has no lignite and no offshore wind). Only a
                # source without any index counts as absent; a missing weekly file stays an error.
                if exc.code == 404 and not _publishes(flt):
                    return None
                raise
            pts = {
                int(p[0] // 1000): float(p[1])
                for p in (data.get("series") or [])
                if isinstance(p, list) and len(p) >= 2 and isinstance(p[1], (int, float)) and not isinstance(p[1], bool)
            }
            if not pts:
                raise ValueError(f"SMARD series empty for {flt}")
            return pts

        with ThreadPoolExecutor(max_workers=8) as pool:
            loaded = list(pool.map(_one, list(SMARD_FILTERS.items())))
        present = [(key, pts) for key, pts in zip(SMARD_FILTERS.values(), loaded) if pts is not None]
        if not present:
            raise ValueError(f"SMARD publishes no series for {_printable(region)}")
        series = [pts for _key, pts in present]
        # Sources report at different times: take the newest hour that every series has.
        common = set(series[0]).intersection(*series[1:])
        if not common:
            raise ValueError("SMARD series share no common hour")
        ts = max(common)
        mix: Dict[str, int] = {k: 0 for k in SOURCE_KEYS}
        for key, pts in present:
            mix[key] += max(0, int(_round_half_up(pts[ts])))
        return mix, ts

    # Right after a week starts the newest file can still be empty for some sources: then the week before counts.
    last_err: Optional[Exception] = None
    for stamp in reversed(stamps[-2:]):
        try:
            return _load(stamp)
        except Exception as exc:
            last_err = exc
            if "malformed" in str(exc):
                break
    assert last_err is not None
    raise last_err


def _latest_complete_row(ptypes: List[Dict[str, Any]], rows: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Latest row in which every source that normally reports has a value (newest rows are often partial)."""
    expected = []
    for pt in ptypes:
        data = pt.get("data") or []
        if not any(rx.search(str(pt.get("name", ""))) for rx, _ in _EC_PATTERNS):
            continue
        filled = [v for v in data if isinstance(v, (int, float))]
        if len(filled) > len(rows) / 2 and any(v > 0 for v in filled):
            expected.append(data)
    for idx in range(len(rows) - 1, -1, -1):
        if any(rows[idx][k] > 0 for k in SOURCE_KEYS) and all(
            idx < len(d) and isinstance(d[idx], (int, float)) for d in expected
        ):
            return rows[idx]
    return None


def get_grid_mix(
    country: str,
    hour: Optional[int] = None,
    *,
    live: bool = False,
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    """Return the power grid generation mix for a country using live telemetry or the offline seed."""
    cc, zone = resolve_zone(country)
    seed = load_seed()
    live_error: Optional[str] = None
    # Validate before any network call. Omitted means the current UTC hour.
    if hour is None:
        h = datetime.now(timezone.utc).hour
    else:
        if isinstance(hour, bool) or not isinstance(hour, int) or hour < 0 or hour > 23:
            raise ValueError("hour must be an integer in 0..23")
        h = hour

    if live:
        cache_key = f"grid:{cc}:{zone}"
        cached = _LIVE_CACHE.get(cache_key)
        if cached and time.time() - cached[0] < LIVE_CACHE_TTL_SEC:
            return dict(cached[1])
        errors: List[str] = []
        try:
            payload = _fetch_json(f"https://api.energy-charts.info/public_power?country={cc.lower()}", timeout_sec)
            times = payload.get("unix_seconds") or []
            ptypes = payload.get("production_types") or []
            rows = []
            for idx, ts in enumerate(times):
                row: Dict[str, Any] = {"ts": ts, **{k: 0.0 for k in SOURCE_KEYS}}
                for pt in ptypes:
                    name = str(pt.get("name", ""))
                    data = pt.get("data") or []
                    val = data[idx] if idx < len(data) else None
                    if isinstance(val, (int, float)) and val > 0:
                        for rx, target_key in _EC_PATTERNS:
                            if rx.search(name):
                                row[target_key] += float(val)
                                break
                rows.append(row)
            chosen = _latest_complete_row(ptypes, rows)
            if chosen:
                mix_live = {k: int(_round_half_up(chosen[k])) for k in SOURCE_KEYS}
                out_live = {
                    "country": cc,
                    "zone": zone,
                    "source": "energy-charts",
                    "live": True,
                    "isLive": True,
                    "fallback": False,
                    "timestamp": datetime.fromtimestamp(chosen["ts"], tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                    **summarize(mix_live),
                    **mix_live,
                    "license": "CC BY 4.0",
                    "attribution": "Fraunhofer ISE, energy-charts.info",
                }
                _LIVE_CACHE[cache_key] = (time.time(), out_live)
                return out_live
            errors.append(f"energy-charts returned no complete rows for {cc}")
        except Exception as exc:
            errors.append(f"energy-charts ({cc}): {exc}")

        if cc in ("DE", "AT"):
            try:
                mix_smard, ts_smard = _fetch_smard_mix(cc, min(timeout_sec, 8.0))
                out_smard = {
                    "country": cc,
                    "zone": zone,
                    "source": "smard",
                    "live": True,
                    "isLive": True,
                    "fallback": False,
                    "timestamp": datetime.fromtimestamp(ts_smard, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                    **summarize(mix_smard),
                    **mix_smard,
                    "license": "CC BY 4.0",
                    "attribution": "Bundesnetzagentur | SMARD.de",
                }
                _LIVE_CACHE[cache_key] = (time.time(), out_smard)
                return out_smard
            except Exception as exc:
                errors.append(f"smard ({cc}): {exc}")

        live_error = "; ".join(errors) or f"live public_power unavailable for {cc}"

    entry = seed["hourly"][cc][h]
    mix = {k: entry.get(k, 0) for k in SOURCE_KEYS}
    summary = summarize(mix)
    result: Dict[str, Any] = {
        "country": cc,
        "zone": zone,
        "source": "seed",
        "live": False,
        "isLive": False,
        "fallback": bool(live),
        **({"liveError": live_error} if live and live_error else {}),
        "hour": h,
        **summary,
        **mix,
        "license": "CC0-1.0 (synthetic)",
    }
    return result


def get_spot_prices(
    zone_or_country: str,
    *,
    live: bool = False,
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    """Return day-ahead spot prices (EUR/MWh) for a bidding zone or country code."""
    cc, zone = resolve_zone(zone_or_country)
    seed = load_seed()
    live_error: Optional[str] = None

    if live:
        cache_key = f"price:{zone}"
        cached = _LIVE_CACHE.get(cache_key)
        if cached and time.time() - cached[0] < LIVE_CACHE_TTL_SEC:
            return dict(cached[1])
        try:
            payload = _fetch_json(
                f"https://api.energy-charts.info/price?bzn={urllib.parse.quote(zone)}",
                timeout_sec,
            )
            times = payload.get("unix_seconds") or []
            prices_raw = payload.get("price") or []
            pts = [
                (ts, float(p))
                for ts, p in zip(times, prices_raw)
                if isinstance(p, (int, float)) and not isinstance(p, bool)
            ]
            if pts:
                last = pts[-96:]
                out_live = {
                    "zone": zone,
                    "country": cc,
                    "unit": "EUR/MWh",
                    "source": "energy-charts",
                    "live": True,
                    "isLive": True,
                    "fallback": False,
                    "license": "CC BY 4.0",
                    "attribution": "Fraunhofer ISE, energy-charts.info",
                    "hours": [
                        {
                            "timestamp": datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                            "priceEurMwh": p,
                        }
                        for ts, p in last
                    ],
                    **_price_stats([p for _, p in last]),
                }
                _LIVE_CACHE[cache_key] = (time.time(), out_live)
                return out_live
            live_error = f"energy-charts returned empty price series for bzn={zone}"
        except Exception as exc:
            live_error = f"energy-charts price (bzn={zone}): {exc}"

    hours = [
        {"hour": e["hour"], "priceEurMwh": e["priceEurMwh"]}
        for e in seed["hourly"][cc]
    ]
    stats = _price_stats([h["priceEurMwh"] for h in hours])
    return {
        "zone": zone,
        "country": cc,
        "unit": "EUR/MWh",
        "source": "seed",
        "live": False,
        "isLive": False,
        "fallback": bool(live),
        **({"liveError": live_error} if live and live_error else {}),
        "license": "CC0-1.0 (synthetic)",
        "hours": hours,
        **stats,
    }


def _minmax_normalize(values: Sequence[float]) -> List[float]:
    lo = min(values)
    hi = max(values)
    if hi == lo:
        return [0.0 for _ in values]
    span = hi - lo
    return [(x - lo) / span for x in values]


def optimal_window(
    country: str,
    duration_hours: int = 3,
    mode: str = "greenest",
    curve: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Find the best contiguous charging window (wrapping midnight) over a 24h curve."""
    cc = resolve_country(country)
    if mode not in MODES:
        raise ValueError(f"mode must be one of {'|'.join(MODES)}")
    if isinstance(duration_hours, bool) or not isinstance(duration_hours, int) or duration_hours < 1 or duration_hours > 24:
        raise ValueError("duration_hours must be an integer in 1..24")

    data_curve = load_seed()["hourly"][cc] if curve is None else curve
    if len(data_curve) != 24:
        raise ValueError("curve must have 24 entries")

    co2 = [float(e["co2IntensityGPerKwh"]) for e in data_curve]
    prices = [float(e["priceEurMwh"]) for e in data_curve]
    norm_co2 = _minmax_normalize(co2)
    norm_prices = _minmax_normalize(prices)

    def window_mean(arr: Sequence[float], start: int) -> float:
        return sum(arr[(start + i) % 24] for i in range(duration_hours)) / duration_hours

    best_start = 0
    best_score = math.inf
    for start in range(24):
        if mode == "greenest":
            score = window_mean(co2, start)
        elif mode == "cheapest":
            score = window_mean(prices, start)
        else:
            score = 0.5 * window_mean(norm_co2, start) + 0.5 * window_mean(norm_prices, start)
        if score < best_score - 1e-9:
            best_score = score
            best_start = start

    avg_co2 = window_mean(co2, best_start)
    avg_price = window_mean(prices, best_start)
    worst_co2 = max(window_mean(co2, s) for s in range(24))
    co2_saving_pct = _round_half_up(((worst_co2 - avg_co2) / worst_co2) * 100.0, 1) if worst_co2 else 0.0

    return {
        "country": cc,
        "mode": mode,
        "durationHours": duration_hours,
        "startHour": best_start,
        "endHour": (best_start + duration_hours) % 24,
        "hoursUtc": [(best_start + i) % 24 for i in range(duration_hours)],
        "avgCo2GPerKwh": int(_round_half_up(avg_co2)),
        "avgPriceEurMwh": _round_half_up(avg_price, 2),
        "co2SavingVsWorstPct": co2_saving_pct,
        "source": "custom" if curve is not None else "seed",
    }


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in kilometers using mean Earth radius 6371.0088 km."""
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = (
        math.sin(d_lat / 2.0) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(d_lng / 2.0) ** 2
    )
    return 2.0 * 6371.0088 * math.asin(math.sqrt(min(1.0, a)))


def chargers_near(
    lat: float,
    lng: float,
    radius_km: float = 25,
    min_kw: float = 50,
    chargers: Optional[Sequence[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Return EV fast-charging hubs within radius_km with maxKw >= min_kw, sorted by distanceKm."""
    if isinstance(lat, bool) or isinstance(lng, bool):
        raise ValueError("lat/lng must be numeric")
    lat_f = float(lat)
    lng_f = float(lng)
    if not (-90.0 <= lat_f <= 90.0) or not (-180.0 <= lng_f <= 180.0) or math.isnan(lat_f) or math.isnan(lng_f):
        raise ValueError("lat/lng out of range")
    if isinstance(radius_km, bool) or float(radius_km) <= 0 or math.isnan(float(radius_km)):
        raise ValueError("radius_km must be > 0")
    if isinstance(min_kw, bool) or math.isnan(float(min_kw)):
        raise ValueError("min_kw must be numeric")

    radius_f = float(radius_km)
    min_kw_f = float(min_kw)
    pool = load_seed()["chargers"] if chargers is None else chargers

    results: List[Dict[str, Any]] = []
    for charger in pool:
        dist = _round_half_up(haversine_km(lat_f, lng_f, float(charger["lat"]), float(charger["lng"])), 2)
        if dist <= radius_f and float(charger["maxKw"]) >= min_kw_f:
            item = dict(charger)
            item["distanceKm"] = dist
            results.append(item)

    results.sort(key=lambda c: c["distanceKm"])
    return results


def list_countries() -> List[Dict[str, str]]:
    """Return supported countries with their name and bidding zone."""
    seed = load_seed()
    return [
        {"country": cc, "name": meta["name"], "zone": meta["zone"]}
        for cc, meta in seed["countries"].items()
    ]


__all__ = [
    "__version__",
    "SOURCE_KEYS",
    "EMISSION_FACTORS",
    "MODES",
    "ALLOWED_HOSTS",
    "ZONE_ALIASES",
    "load_seed",
    "resolve_zone",
    "resolve_country",
    "summarize",
    "get_grid_mix",
    "get_spot_prices",
    "optimal_window",
    "haversine_km",
    "chargers_near",
    "list_countries",
]
