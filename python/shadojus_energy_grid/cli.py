"""Command-line interface for shadojus-energy-grid (stdlib only)."""

import argparse
import json
import re
import sys
from typing import List, Optional, Tuple

from . import (
    MODES,
    __version__,
    chargers_near,
    get_grid_mix,
    get_spot_prices,
    list_countries,
    optimal_window,
)


def _parse_coords(coords: List[str], lat_opt: Optional[float], lng_opt: Optional[float]) -> Tuple[float, float]:
    if lat_opt is not None or lng_opt is not None:
        if lat_opt is None or lng_opt is None:
            raise ValueError("both --lat and --lng are required")
        return float(lat_opt), float(lng_opt)
    if len(coords) >= 1 and "," in coords[0]:
        parts = [p.strip() for p in coords[0].split(",")]
        if len(parts) != 2 or not parts[0] or not parts[1]:
            raise ValueError("coordinates must be <lat>,<lng>")
        return float(parts[0]), float(parts[1])
    if len(coords) >= 2:
        return float(coords[0]), float(coords[1])
    raise ValueError("chargers requires <lat>,<lng> or <lat> <lng>")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="open-energy-grid",
        description=f"open-energy-grid {__version__}: European grid mix, CO2, spot prices, smart charging & EV hubs",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")

    sub = parser.add_subparsers(dest="command")

    p_grid = sub.add_parser("grid", help="generation mix and CO2 intensity")
    p_grid.add_argument("country", help="country code or bidding zone (e.g. DE, NO1, DK1)")
    p_grid.add_argument("--hour", type=int, default=None, help="UTC hour 0..23 (seed mode)")
    p_grid.add_argument("--live", action="store_true", help="fetch live Fraunhofer Energy-Charts / SMARD")

    p_prices = sub.add_parser("prices", help="day-ahead spot prices in EUR/MWh")
    p_prices.add_argument("zone", help="bidding zone or country code (e.g. DE-LU, FR, NO1, DK1)")
    p_prices.add_argument("--live", action="store_true", help="fetch live Fraunhofer Energy-Charts prices")

    for alias in ("window", "optimal-window"):
        p_win = sub.add_parser(alias, help="best contiguous 24h smart-charging window")
        p_win.add_argument("country", help="country code or bidding zone")
        p_win.add_argument("--hours", "--duration", type=int, default=3, dest="hours", help="window duration hours (1..24)")
        p_win.add_argument("--mode", choices=MODES, default="greenest", help="optimization objective")

    p_chg = sub.add_parser("chargers", help="public EV fast-charging hubs near coordinates")
    p_chg.add_argument("coords", nargs="*", help="<lat>,<lng> or <lat> <lng>")
    p_chg.add_argument("--lat", type=float, default=None)
    p_chg.add_argument("--lng", type=float, default=None)
    p_chg.add_argument("--radius", type=float, default=25.0, help="search radius km")
    p_chg.add_argument("--min-kw", type=float, default=50.0, dest="min_kw", help="minimum charger kW")

    sub.add_parser("countries", help="list supported countries and zones")
    return parser


_NEG_COORD_PAIR_RE = re.compile(r"^(-(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$")


def main(argv: Optional[List[str]] = None) -> int:
    raw = list(sys.argv[1:] if argv is None else argv)
    cleaned: List[str] = []
    for tok in raw:
        if tok == "--json":
            continue
        m = _NEG_COORD_PAIR_RE.match(tok.strip())
        if m:
            cleaned.extend((m.group(1), m.group(2)))
        else:
            cleaned.append(tok)
    parser = build_parser()
    args = parser.parse_args(cleaned)

    if not args.command:
        parser.print_help()
        return 0

    try:
        if args.command == "grid":
            out = get_grid_mix(args.country, hour=args.hour, live=args.live)
        elif args.command == "prices":
            out = get_spot_prices(args.zone, live=args.live)
        elif args.command in ("window", "optimal-window"):
            out = optimal_window(args.country, duration_hours=args.hours, mode=args.mode)
        elif args.command == "chargers":
            lat, lng = _parse_coords(args.coords, args.lat, args.lng)
            out = chargers_near(lat, lng, radius_km=args.radius, min_kw=args.min_kw)
        elif args.command == "countries":
            out = list_countries()
        else:
            parser.print_help()
            return 2

        print(json.dumps(out, indent=2))
        return 0
    except Exception as exc:
        sys.stderr.write(f"error: {exc}\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
