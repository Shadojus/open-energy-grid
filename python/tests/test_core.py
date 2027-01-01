import datetime
import pathlib
import sys
import unittest

_PKG_ROOT = str(pathlib.Path(__file__).resolve().parents[1])
if _PKG_ROOT not in sys.path:
    sys.path.insert(0, _PKG_ROOT)

from shadojus_energy_grid import (
    SOURCE_KEYS,
    chargers_near,
    get_grid_mix,
    get_spot_prices,
    haversine_km,
    list_countries,
    load_seed,
    optimal_window,
    resolve_country,
)


class TestEnergyGridCore(unittest.TestCase):
    def test_seed_integrity(self) -> None:
        seed = load_seed()
        self.assertEqual(len(seed["countries"]), 10)
        self.assertEqual(len(seed["chargers"]), 80)
        for cc in seed["countries"]:
            self.assertEqual(len(seed["hourly"][cc]), 24)
        self.assertEqual(len(list_countries()), 10)

    def test_resolve_country_and_zone(self) -> None:
        self.assertEqual(resolve_country("de"), "DE")
        self.assertEqual(resolve_country("DE-LU"), "DE")
        self.assertEqual(resolve_country("no1"), "NO")
        self.assertEqual(resolve_country("no2"), "NO")
        self.assertEqual(resolve_country("dk1"), "DK")
        self.assertEqual(resolve_country("SE3"), "SE")
        with self.assertRaises(ValueError):
            resolve_country("ZZ")
        with self.assertRaises(ValueError):
            resolve_country("")

    def test_get_grid_mix_current_utc_hour(self) -> None:
        utc_hour = datetime.datetime.now(datetime.timezone.utc).hour
        res = get_grid_mix("DE")
        expected_fields = {
            "country",
            "zone",
            "renewableSharePct",
            "co2IntensityGPerKwh",
            "source",
            "hour",
            *SOURCE_KEYS,
        }
        self.assertTrue(expected_fields.issubset(res.keys()))
        self.assertEqual(res["country"], "DE")
        self.assertEqual(res["zone"], "DE-LU")
        self.assertEqual(res["source"], "seed")
        self.assertEqual(res["hour"], utc_hour)

        seed_entry = load_seed()["hourly"]["DE"][utc_hour]
        for k in SOURCE_KEYS:
            self.assertEqual(res[k], seed_entry[k])

    def test_get_grid_mix_explicit_hour_and_errors(self) -> None:
        res = get_grid_mix("fr", hour=12)
        self.assertEqual(res["country"], "FR")
        self.assertEqual(res["hour"], 12)
        self.assertEqual(res["source"], "seed")
        self.assertGreater(res["nuclearMw"], 0)

        with self.assertRaises(ValueError):
            get_grid_mix("XX")
        with self.assertRaises(ValueError):
            get_grid_mix("DE", hour=-1)
        with self.assertRaises(ValueError):
            get_grid_mix("DE", hour=24)
        with self.assertRaises(ValueError):
            get_grid_mix("DE", hour=True)  # type: ignore[arg-type]

    def test_get_spot_prices_by_country_and_zone(self) -> None:
        by_country = get_spot_prices("DE")
        by_zone = get_spot_prices("DE-LU")
        self.assertEqual(by_country, by_zone)
        self.assertEqual(by_country["zone"], "DE-LU")
        self.assertEqual(by_country["unit"], "EUR/MWh")
        self.assertEqual(len(by_country["hours"]), 24)
        self.assertEqual([h["hour"] for h in by_country["hours"]], list(range(24)))
        for h in by_country["hours"]:
            self.assertIn("priceEurMwh", h)
            self.assertIsInstance(h["priceEurMwh"], (int, float))

        no_prices = get_spot_prices("NO2")
        self.assertEqual(no_prices["zone"], "NO2")
        self.assertEqual(no_prices["country"], "NO")

        with self.assertRaises(ValueError):
            get_spot_prices("UNKNOWN-ZONE")

    def test_optimal_window_modes_on_seed(self) -> None:
        for mode in ("greenest", "cheapest", "balanced"):
            res = optimal_window("DE", duration_hours=3, mode=mode)
            self.assertEqual(res["country"], "DE")
            self.assertEqual(res["mode"], mode)
            self.assertEqual(res["durationHours"], 3)
            self.assertIn(res["startHour"], range(24))
            self.assertEqual(res["endHour"], (res["startHour"] + 3) % 24)
            self.assertEqual(len(res["hoursUtc"]), 3)
            self.assertGreaterEqual(res["avgCo2GPerKwh"], 0)
            self.assertIsInstance(res["avgPriceEurMwh"], float)

        # Edge durations 1 and 24
        one = optimal_window("NO", duration_hours=1, mode="cheapest")
        self.assertEqual(one["durationHours"], 1)
        self.assertEqual(len(one["hoursUtc"]), 1)

        full = optimal_window("NO", duration_hours=24, mode="balanced")
        self.assertEqual(full["durationHours"], 24)
        self.assertEqual(full["startHour"], 0)
        self.assertEqual(full["endHour"], 0)

    def test_optimal_window_midnight_wrap_and_tiebreak(self) -> None:
        # Lowest CO2 wraps across midnight: hours 22, 23, 0, 1
        wrap_curve = [
            {
                "hour": h,
                "co2IntensityGPerKwh": 50 if h in (22, 23, 0, 1) else 400,
                "priceEurMwh": 100.0,
            }
            for h in range(24)
        ]
        res = optimal_window("DE", duration_hours=4, mode="greenest", curve=wrap_curve)
        self.assertEqual(res["startHour"], 22)
        self.assertEqual(res["endHour"], 2)
        self.assertEqual(res["hoursUtc"], [22, 23, 0, 1])
        self.assertEqual(res["avgCo2GPerKwh"], 50)

        # Flat curve tie-break -> earliest startHour (0)
        flat_curve = [
            {"hour": h, "co2IntensityGPerKwh": 200, "priceEurMwh": 75.0}
            for h in range(24)
        ]
        for mode in ("greenest", "cheapest", "balanced"):
            tied = optimal_window("DE", duration_hours=3, mode=mode, curve=flat_curve)
            self.assertEqual(tied["startHour"], 0)

    def test_optimal_window_balanced_normalization(self) -> None:
        # Hour 2: very green (0 CO2) but very expensive (100 EUR) -> norm 0.5*0 + 0.5*1 = 0.5
        # Hour 5: very cheap (0 EUR) but very dirty (100 CO2) -> norm 0.5*1 + 0.5*0 = 0.5
        # Hour 10: moderate (20 CO2, 20 EUR) -> norm 0.5*0.2 + 0.5*0.2 = 0.2 (wins balanced!)
        curve = [
            {"hour": h, "co2IntensityGPerKwh": 100, "priceEurMwh": 100.0}
            for h in range(24)
        ]
        curve[2] = {"hour": 2, "co2IntensityGPerKwh": 0, "priceEurMwh": 100.0}
        curve[5] = {"hour": 5, "co2IntensityGPerKwh": 100, "priceEurMwh": 0.0}
        curve[10] = {"hour": 10, "co2IntensityGPerKwh": 20, "priceEurMwh": 20.0}

        self.assertEqual(optimal_window("DE", 1, "greenest", curve=curve)["startHour"], 2)
        self.assertEqual(optimal_window("DE", 1, "cheapest", curve=curve)["startHour"], 5)
        self.assertEqual(optimal_window("DE", 1, "balanced", curve=curve)["startHour"], 10)

    def test_optimal_window_validation(self) -> None:
        with self.assertRaises(ValueError):
            optimal_window("INVALID", 3, "greenest")
        with self.assertRaises(ValueError):
            optimal_window("DE", 3, "fastest")
        with self.assertRaises(ValueError):
            optimal_window("DE", 0, "greenest")
        with self.assertRaises(ValueError):
            optimal_window("DE", 25, "greenest")
        with self.assertRaises(ValueError):
            optimal_window("DE", True, "greenest")  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            optimal_window("DE", 2.5, "greenest")  # type: ignore[arg-type]

    def test_chargers_near(self) -> None:
        # Query at first seed charger coordinates (Wilnsdorf Ost, 350 kW)
        first = load_seed()["chargers"][0]
        hits = chargers_near(first["lat"], first["lng"], radius_km=100, min_kw=50)
        self.assertGreaterEqual(len(hits), 1)
        self.assertEqual(hits[0]["id"], first["id"])
        self.assertEqual(hits[0]["distanceKm"], 0.0)
        for field in ("id", "name", "operator", "country", "lat", "lng", "maxKw", "connectors", "stalls"):
            self.assertEqual(hits[0][field], first[field])

        # Sorted ascending by distanceKm and within radius/min_kw
        distances = [c["distanceKm"] for c in hits]
        self.assertEqual(distances, sorted(distances))
        for c in hits:
            self.assertLessEqual(c["distanceKm"], 100)
            self.assertGreaterEqual(c["maxKw"], 50)
            expected_d = round(haversine_km(first["lat"], first["lng"], c["lat"], c["lng"]), 2)
            self.assertEqual(c["distanceKm"], expected_d)

        # High min_kw filter excludes lower-power chargers
        ultra = chargers_near(first["lat"], first["lng"], radius_km=500, min_kw=350)
        self.assertTrue(all(c["maxKw"] >= 350 for c in ultra))

        # Validation errors
        with self.assertRaises(ValueError):
            chargers_near(95, 10)
        with self.assertRaises(ValueError):
            chargers_near(50, 200)
        with self.assertRaises(ValueError):
            chargers_near(50, 10, radius_km=0)
        with self.assertRaises(ValueError):
            chargers_near(50, 10, radius_km=-5)

    def test_cli_entry(self) -> None:
        from shadojus_energy_grid.cli import main as cli_main
        import io
        from contextlib import redirect_stdout

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["optimal-window", "DE", "--duration", "3", "--mode", "balanced"])
        self.assertEqual(rc, 0)
        self.assertIn('"durationHours": 3', buf.getvalue())

        buf2 = io.StringIO()
        with redirect_stdout(buf2):
            rc2 = cli_main(["chargers", "52.52,13.405", "--radius", "50", "--min-kw", "150"])
        self.assertEqual(rc2, 0)
        self.assertIn('"distanceKm"', buf2.getvalue())

    def test_fetch_stays_on_allowlist_and_is_bounded(self) -> None:
        import io
        import shadojus_energy_grid as pkg

        for url in (
            "http://api.energy-charts.info/x",
            "https://api.energy-charts.info:8443/x",
            "https://user:pw@api.energy-charts.info/x",
            "https://evil.example/x",
        ):
            with self.assertRaises(ValueError):
                pkg.assert_allowed_url(url)
        self.assertEqual(pkg.assert_allowed_url("https://www.smard.de/x"), "https://www.smard.de/x")
        self.assertIsNone(pkg._NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.example/"))
        self.assertTrue(any(isinstance(h, pkg._NoRedirect) for h in pkg._OPENER.handlers))

        class _Big:
            def open(self, req, timeout=None):  # type: ignore[no-untyped-def]
                return io.BytesIO(b" " * (pkg.MAX_UPSTREAM_BYTES + 1))

        original = pkg._OPENER
        pkg._OPENER = _Big()
        try:
            with self.assertRaisesRegex(ValueError, "too large"):
                pkg._fetch_json("https://www.smard.de/x")
        finally:
            pkg._OPENER = original

    def test_live_mix_skips_partial_newest_rows(self):
        import shadojus_energy_grid as pkg

        payload = {
            "unix_seconds": [1700000000, 1700000900, 1700001800],
            "production_types": [
                {"name": "Solar", "data": [100, 110, 120]},
                {"name": "Fossil gas", "data": [300, 310, None]},
                {"name": "Wind offshore", "data": [None, None, None]},
            ],
        }
        original = pkg._fetch_json
        pkg._fetch_json = lambda *_: payload
        pkg._LIVE_CACHE.clear()
        try:
            res = pkg.get_grid_mix("DE", live=True)
        finally:
            pkg._fetch_json = original
            pkg._LIVE_CACHE.clear()
        self.assertTrue(res["live"])
        self.assertEqual((res["solarMw"], res["gasMw"]), (110, 310))

    def test_mix_counts_oil_and_other_not_storage(self):
        import shadojus_energy_grid as pkg

        payload = {
            "unix_seconds": [1700000000],
            "production_types": [
                {"name": "Solar", "data": [100]},
                {"name": "Fossil oil", "data": [50]},
                {"name": "Fossil oil shale", "data": [25]},
                {"name": "Waste", "data": [15]},
                {"name": "Others", "data": [10]},
                {"name": "Hydro pumped storage", "data": [400]},
                {"name": "Cross border electricity trading", "data": [900]},
                {"name": "Load", "data": [5000]},
            ],
        }
        original = pkg._fetch_json
        pkg._fetch_json = lambda *_: payload
        pkg._LIVE_CACHE.clear()
        try:
            res = pkg.get_grid_mix("DE", live=True)
        finally:
            pkg._fetch_json = original
            pkg._LIVE_CACHE.clear()
        self.assertEqual((res["oilMw"], res["otherMw"], res["totalMw"]), (75, 25, 200))
        self.assertEqual(res["renewableSharePct"], 50.0)
        self.assertEqual(res["co2IntensityGPerKwh"], 308)

    def test_smard_mix_uses_one_common_hour(self):
        import shadojus_energy_grid as pkg

        hour, t0 = 3600000, 1700000000000

        def fake(url, *_):
            if url.endswith("index_hour.json"):
                return {"timestamps": [t0]}
            ahead = "/4068/" in url
            return {"series": [[t0, 100], [t0 + hour, 200], [t0 + 2 * hour, 999 if ahead else None]]}

        original = pkg._fetch_json
        pkg._fetch_json = fake
        try:
            mix, ts = pkg._fetch_smard_mix("DE")
        finally:
            pkg._fetch_json = original
        self.assertEqual(ts, (t0 + hour) // 1000)
        self.assertEqual((mix["solarMw"], mix["coalMw"]), (200, 400))

    def test_smard_region_without_lignite_and_offshore_still_answers(self):
        import urllib.error
        import shadojus_energy_grid as pkg

        t0 = 1700000000000

        def not_found(url):
            return urllib.error.HTTPError(url, 404, "Not Found", None, None)

        def fake(url, *_):
            if "/1223/" in url or "/1225/" in url:
                raise not_found(url)
            if url.endswith("index_hour.json"):
                return {"timestamps": [t0]}
            return {"series": [[t0, 100]]}

        def gap(url, *_):
            if url.endswith("index_hour.json"):
                return {"timestamps": [t0]}
            if "/4071/" in url:
                raise not_found(url)
            return {"series": [[t0, 100]]}

        original = pkg._fetch_json
        try:
            pkg._fetch_json = fake
            mix, _ts = pkg._fetch_smard_mix("AT")
            pkg._fetch_json = gap
            with self.assertRaises(urllib.error.HTTPError):
                pkg._fetch_smard_mix("DE")
        finally:
            pkg._fetch_json = original
        self.assertEqual(
            (mix["windOffshoreMw"], mix["coalMw"], mix["otherMw"], mix["biomassMw"]), (0, 100, 100, 200)
        )

    def test_rounding_and_messages_match_the_node_library(self):
        import shadojus_energy_grid as pkg

        self.assertEqual(pkg._round_half_up(2.5), 3)
        self.assertEqual(pkg._round_half_up(0.125, 2), 0.13)
        self.assertEqual(pkg.summarize({"solarMw": 1, "coalMw": 1})["co2IntensityGPerKwh"], 431)
        with self.assertRaises(ValueError) as ctx:
            pkg.resolve_zone("ZZ\x1b[31m" + "A" * 80)
        self.assertNotIn("\x1b", str(ctx.exception))
        self.assertIn("NO1..NO5", str(ctx.exception))
        with self.assertRaises(ValueError):
            pkg.get_grid_mix("DE", hour=24, live=True)
        self.assertEqual(len(pkg.SOURCE_KEYS), 10)

    def test_smard_falls_back_to_previous_week_when_newest_file_is_empty(self):
        import shadojus_energy_grid as pkg

        prev_ts = 1700000000000
        new_ts = prev_ts + 7 * 86400 * 1000

        def fake(url, *_):
            if url.endswith("index_hour.json"):
                return {"timestamps": [prev_ts, new_ts]}
            if f"_{new_ts}.json" in url:
                return {"series": [[new_ts, None]]}
            return {"series": [[prev_ts, 150]]}

        original = pkg._fetch_json
        pkg._fetch_json = fake
        try:
            mix, ts = pkg._fetch_smard_mix("DE")
        finally:
            pkg._fetch_json = original
        self.assertEqual(ts, prev_ts // 1000)
        self.assertEqual(mix["solarMw"], 150)

    def test_cli_southern_hemisphere_comma_coords(self):
        from shadojus_energy_grid.cli import main as cli_main
        import io
        from contextlib import redirect_stdout

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["chargers", "-33.86,151.21", "--radius", "50"])
        self.assertEqual(rc, 0)
        self.assertEqual(buf.getvalue().strip(), "[]")


if __name__ == "__main__":
    unittest.main()
