"""shadojus-energy-grid — zero-dependency Python stdlib core."""

from datetime import datetime, timezone
import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

__version__ = "0.1.0"

SOURCE_KEYS = (
    "solarMw",
    "windOnshoreMw",
    "windOffshoreMw",
    "hydroMw",
    "biomassMw",
    "nuclearMw",
    "gasMw",
    "coalMw",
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
}

MODES = ("greenest", "cheapest", "balanced")

_SEED_CACHE: Optional[Dict[str, Any]] = None


def load_seed() -> Dict[str, Any]:
    """Load and cache the bundled seed.json dataset."""
    global _SEED_CACHE
    if _SEED_CACHE is None:
        seed_path = Path(__file__).resolve().parent / "seed.json"
        with seed_path.open("r", encoding="utf-8") as fh:
            _SEED_CACHE = json.load(fh)
    return _SEED_CACHE


def resolve_country(country_or_zone: str) -> str:
    """Resolve an ISO country code (e.g. 'DE') or bidding zone (e.g. 'DE-LU') to a country code."""
    if not isinstance(country_or_zone, str) or not country_or_zone.strip():
        raise ValueError("country/zone must be a non-empty string")
    seed = load_seed()
    key = country_or_zone.strip().upper()
    countries = seed["countries"]
    if key in countries:
        return key
    for cc, meta in countries.items():
        if str(meta.get("zone", "")).upper() == key:
            return cc
    supported = ", ".join(countries.keys())
    raise ValueError(f"unknown country/zone '{country_or_zone}'. Supported: {supported}")


def summarize(mix: Dict[str, Any]) -> Dict[str, Any]:
    """Compute totalMw, renewableSharePct, and co2IntensityGPerKwh from a generation mix dict."""
    total = sum(float(mix.get(k, 0) or 0) for k in SOURCE_KEYS)
    renewable = sum(float(mix.get(k, 0) or 0) for k in RENEWABLE_KEYS)
    co2 = sum(float(mix.get(k, 0) or 0) * EMISSION_FACTORS[k] for k in SOURCE_KEYS)
    return {
        "totalMw": int(round(total)),
        "renewableSharePct": round((renewable / total) * 100.0, 1) if total else 0.0,
        "co2IntensityGPerKwh": int(round(co2 / total)) if total else 0,
    }


def _price_stats(values: Sequence[float]) -> Dict[str, float]:
    total = sum(values)
    return {
        "minEurMwh": min(values),
        "maxEurMwh": max(values),
        "avgEurMwh": round(total / len(values), 2),
    }


def get_grid_mix(country: str, hour: Optional[int] = None) -> Dict[str, Any]:
    """Return the power grid generation mix for a country using the current UTC hour (or explicit hour 0..23)."""
    cc = resolve_country(country)
    seed = load_seed()
    meta = seed["countries"][cc]

    if hour is None:
        h = datetime.now(timezone.utc).hour
    else:
        if isinstance(hour, bool) or not isinstance(hour, int) or hour < 0 or hour > 23:
            raise ValueError("hour must be an integer in 0..23")
        h = hour

    entry = seed["hourly"][cc][h]
    mix = {k: entry[k] for k in SOURCE_KEYS}
    summary = summarize(mix)
    result: Dict[str, Any] = {
        "country": cc,
        "zone": meta["zone"],
        "source": "seed",
        "live": False,
        "hour": h,
        **summary,
        **mix,
        "license": "CC0-1.0 (synthetic)",
    }
    return result


def get_spot_prices(zone_or_country: str) -> Dict[str, Any]:
    """Return the 24h day-ahead spot prices (EUR/MWh) for a bidding zone or country code."""
    cc = resolve_country(zone_or_country)
    seed = load_seed()
    zone = seed["countries"][cc]["zone"]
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
    co2_saving_pct = round(((worst_co2 - avg_co2) / worst_co2) * 100.0, 1) if worst_co2 else 0.0

    return {
        "country": cc,
        "mode": mode,
        "durationHours": duration_hours,
        "startHour": best_start,
        "endHour": (best_start + duration_hours) % 24,
        "hoursUtc": [(best_start + i) % 24 for i in range(duration_hours)],
        "avgCo2GPerKwh": int(round(avg_co2)),
        "avgPriceEurMwh": round(avg_price, 2),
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
        dist = round(haversine_km(lat_f, lng_f, float(charger["lat"]), float(charger["lng"])), 2)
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
    "load_seed",
    "resolve_country",
    "summarize",
    "get_grid_mix",
    "get_spot_prices",
    "optimal_window",
    "haversine_km",
    "chargers_near",
    "list_countries",
]
