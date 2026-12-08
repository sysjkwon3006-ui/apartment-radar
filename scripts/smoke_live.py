#!/usr/bin/env python3
"""Live Cloudflare Pages smoke test for Apartment Radar's public static site.

This verifies deployment + basic JSON validity; it does not assert a
transaction has undergone independent secondary-source verification.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://apartment-radar.pages.dev"
HOUSEHOLD_SOURCE = "https://www.data.go.kr/data/15106861/fileData.do"


def get(path):
    req = Request(BASE + path, headers={"User-Agent": "ApartmentRadar-CI-Smoke/1.1", "Cache-Control": "no-cache"})
    with urlopen(req, timeout=35) as res:
        if res.status != 200:
            raise RuntimeError(f"{path}: HTTP {res.status}")
        return res.read(25 * 1024 * 1024)


def check():
    index = get("/").decode("utf-8")
    assert 'id="price-min"' in index and 'id="price-max"' in index, "price range missing"
    assert '<form id="search-panel"' in index and 'id="search-submit" type="submit"' in index, "explicit search missing"
    assert 'id="price-min" type="number"' in index and 'id="price-max" type="number"' in index, "numeric budget inputs missing"
    assert 'id="area-min"' in index and 'id="area-max"' in index, "area range missing"
    assert 'id="province-filter"' in index and 'id="district-filter"' in index, "district filters missing"
    province_options = index.split('id="province-filter"', 1)[1].split("</select>", 1)[0]
    assert 'value="all"' in province_options, "combined regional scope missing"
    for control in ("discovery-results", "discovery-pagination", "discovery-prev", "discovery-next", "search-alternatives",
                    "primary-comparison", "primary-detail", "history-section", "history-results", "top-results"):
        assert f'id="{control}"' in index, f"{control} missing"
    assert 'src="./dashboard.js"' in index, "dashboard.js is not linked"

    js = get("/dashboard.js").decode("utf-8")
    assert "discovery/summary.json" in js, "lightweight discovery index not used"
    assert "discovery/households.json" in js, "official household catalog not used"
    assert "discovery/latest.json" in js, "transaction details not used"
    assert "S.history" in js, "history graph integration absent"
    assert js.splitlines() == (ROOT / "dashboard.js").read_text(encoding="utf-8").splitlines(), "deployed dashboard differs from checked commit"
    for filename in ("family-scores.js", "review.js", "asking-prices.js"):
        assert filename in index
        assert get("/" + filename).decode().splitlines() == (ROOT / filename).read_text(encoding="utf-8").splitlines()
    assert json.loads(get("/data/family-facts.json")) == json.loads((ROOT / "data/family-facts.json").read_text(encoding="utf-8"))
    assert index.count('data-preset="') == 4, "four budget/area presets missing"
    assert 'value="seoul-south"' in index, "south-of-Han filter missing"

    regions = json.loads(get("/data/regions.json"))
    codes = {row["code"] for row in regions["regions"]}
    assert len([x for x in codes if x.startswith("11")]) == 25, "not all 25 Seoul gu registered"
    assert len([x for x in codes if x.startswith("41")]) == 22, "Gyeonggi coverage differs"

    household_path = "data/discovery/households.json"
    households = json.loads(get("/" + household_path))
    expected_households = json.loads((ROOT / household_path).read_text(encoding="utf-8"))
    assert households == expected_households, "deployed household catalog differs from checked commit"
    assert households["source_url"] == HOUSEHOLD_SOURCE, "official household source identity differs"
    assert {row[0] for row in households["entries"]} == codes, "incomplete household catalog regional coverage"

    source = json.loads(get("/data/site-meta.json"))
    expected_meta = json.loads((ROOT / "data/site-meta.json").read_text(encoding="utf-8"))
    assert source["last_pipeline_run"] == expected_meta["last_pipeline_run"], "latest collected data not deployed"
    assert source["pipeline_state"] == "primary_collected_needs_independent_review", "verification label incorrect"

    discovery = json.loads(get("/data/discovery/summary.json"))
    assert discovery["underlying_molit_run"] == source["last_pipeline_run"], "discovery index is stale"
    assert discovery["coverage_district_count"] == len(codes), "incomplete discovery jurisdiction coverage"
    assert {row["region_code"] for row in discovery["entries"]} == codes, "search rows miss a jurisdiction"
    assert discovery["candidate_unit_count"] >= 1000, "extended discovery data missing"
    assert len(discovery["entries"]) >= 1000, "extended search rows missing"
    assert all(not e["verified"] and e["households"] is None for e in discovery["entries"]), "unsafe independent verification or households claim"
    historical = json.loads(get("/data/history/latest.json"))
    assert historical["verification_status"] == "primary_only"
    assert historical["matched_records"] > 0
    expected_history = json.loads((ROOT / "data/history/latest.json").read_text(encoding="utf-8"))
    assert historical["generated_at_utc"] == expected_history["generated_at_utc"], "latest history not deployed"
    assert len(historical["months"]) == 24, "24 calendar months missing"
    print("LIVE OK | Seoul gu:", 25,
          "| expanded jurisdictions:", len(codes),
          "| unverified search units:", len(discovery["entries"]),
          "| 24-month matched historical filings:", historical["matched_records"],
          "| pipeline timestamp:", source["last_pipeline_run"])


def main():
    errors = []
    for attempt in range(1, 16):
        try:
            check()
            return 0
        except (AssertionError, HTTPError, URLError, TimeoutError, ValueError, RuntimeError) as exc:
            errors.append(str(exc))
            print(f"Live check attempt {attempt}/15: {exc}", flush=True)
            if attempt < 15:
                time.sleep(12)
    print("Live deployment check FAILED. Last issue:", errors[-1], file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
