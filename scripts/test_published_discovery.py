"""Audit the discovery assets against the raw snapshot published with them."""
from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median
import unittest

from collect_molit import read_staging


ROOT = Path(__file__).resolve().parents[1]


def read_json(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def identity(row):
    return (
        row["region_code"], row["legal_dong"], row["jibun"],
        row["apartment_name"], round(row["area_m2"], 4),
    )


def eligible_sale(row):
    return (
        row.get("record_kind") == "sale"
        and row.get("method") == "brokered"
        and not row.get("cancelled")
        and all(row.get(key) for key in ("legal_dong", "jibun", "apartment_name"))
        and all(row.get(key) is not None for key in ("floor", "area_m2"))
        and type(row.get("price_100m")) in (float, int)
    )


class PublishedDiscoveryTests(unittest.TestCase):
    def test_regional_search_index_matches_raw_filings(self):
        regions = read_json("data/regions.json")["regions"]
        codes = {region["code"] for region in regions}
        self.assertEqual(Counter(code[:2] for code in codes), {"11": 25, "41": 22})
        self.assertEqual(len(codes), len(regions), "Duplicate jurisdiction codes")
        staging = read_staging(ROOT / "data/molit/latest.json")
        self.assertEqual(staging["region_count"], len(codes))
        self.assertCountEqual([r["region_code"] for r in staging["regions"]], codes)

        groups = defaultdict(list)
        raw_counts = Counter()
        for row in staging["records"]:
            self.assertIn(row["region_code"], codes)
            raw_counts[row["region_code"], row["record_kind"]] += 1
            if eligible_sale(row):
                groups[identity(row)].append(row)

        published = read_json("data/discovery/latest.json")
        summary = read_json("data/discovery/summary.json")
        self.assertEqual(published["periods"], staging["periods"])
        if "periods" in summary:
            self.assertEqual(summary["periods"], staging["periods"])
        self.assertEqual({key[0] for key in groups}, codes)
        for asset in (published, summary):
            self.assertEqual(asset["underlying_molit_run"], staging["generated_at_utc"])
            self.assertEqual(asset["coverage_district_count"], len(codes))
            self.assertEqual(asset["candidate_unit_count"], len(groups))
            self.assertCountEqual(
                (identity(row) for row in asset["entries"]), list(groups)
            )

        published_entries = {identity(row): row for row in published["entries"]}
        brief = {identity(row): row for row in summary["entries"]}
        regional_groups = defaultdict(list)
        for key, filings in groups.items():
            regional_groups[key[0]].append((key, filings))
        for region in staging["regions"]:
            code = region["region_code"]
            with self.subTest(region=region["region_name"]):
                for kind in ("sale", "rent"):
                    self.assertEqual(raw_counts[code, kind], region[kind])
                for key, filings in regional_groups[code]:
                    recent = sorted(filings, key=lambda row: row["contract_date"], reverse=True)[:5]
                    prices = [row["price_100m"] for row in recent]
                    compact = brief[key]
                    full = published_entries[key]
                    metrics = {
                        "sale_count_all_in_period": len(filings),
                        "sale_median": round(median(prices), 4),
                        "sale_max": max(prices),
                        "latest_sale_date": recent[0]["contract_date"],
                        "verified": False,
                        "households": None,
                    }
                    self.assertEqual({name: compact[name] for name in metrics}, metrics, key)
                    self.assertEqual({name: full[name] for name in metrics}, metrics, key)
                    self.assertIs(full["households_confirmed_500_plus"], False, key)
                    self.assertEqual(
                        [(row["date"], row["floor"], row["area_m2"], row["price_100m"])
                         for row in full["sale_sample"]],
                        [(row["contract_date"], row["floor"], row["area_m2"], row["price_100m"])
                         for row in recent],
                        key,
                    )

    def test_household_index_contains_only_source_attributed_size_evidence(self):
        codes = {region["code"] for region in read_json("data/regions.json")["regions"]}
        index = read_json("data/discovery/households.json")
        self.assertRegex(index["source_url"], r"^https://")
        self.assertRegex(index["as_of"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertTrue(index["entries"])
        self.assertEqual({entry[0] for entry in index["entries"]}, codes)
        identities = set()
        for code, dong, lot, name, count in index["entries"]:
            self.assertIn(code, codes)
            self.assertTrue(all(isinstance(value, str) and value.strip() for value in (dong, lot, name)))
            self.assertIs(type(count), int)
            self.assertGreater(count, 0)
            key = (code, dong, lot, name)
            self.assertNotIn(key, identities, "Duplicate identity in the household index")
            identities.add(key)
