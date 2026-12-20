#!/usr/bin/env python3
"""Backfill 24 calendar months for identified complexes across the searchable area range.

This is a separate FIRST-SOURCE historical dataset, not a recommendation,
valuation, independent verification, or replacement for current staging.
New reported areas are kept distinct when region, lot and normalized name identify one complex.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys

import collect_molit as molit
import history_stage
import match_candidates as match

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data" / "history" / "latest.json"
REGISTRY = ROOT / "data" / "complexes.json"


def median(values: list[float]) -> float:
    items = sorted(values)
    if not items:
        raise ValueError("No values for median")
    middle = len(items) // 2
    return items[middle] if len(items) % 2 else round((items[middle-1] + items[middle]) / 2, 4)


def build_history(months=24, directory=None, resume=False) -> dict:
    key = molit.clean(os.environ.get("MOLIT_API_KEY"))
    if not key:
        raise ValueError("MOLIT_API_KEY must be set in GitHub Actions secrets")
    from urllib.parse import unquote
    if "%" in key:
        key = unquote(key)
    complexes = json.loads(REGISTRY.read_text(encoding="utf-8"))["complexes"]
    index = defaultdict(list)
    for c in complexes:
        k = match.registry_key(c)
        if k:
            index[k].append(c)
    region_codes = sorted({key[0] for key in index})
    counter = [0]
    periods = molit.month_list(months)
    stage = None
    if directory:
        if len(index) != len(complexes) or len(set(periods)) != months:
            raise molit.APIError("Missing or ambiguous history scope")
        required = {f"{c}/{m}/{k}" for c in region_codes for m in periods for k in ("sale", "rent")}
        scope = [os.getenv("GITHUB_RUN_ID"), complexes, periods, molit.ENDPOINTS,
                 [history_stage.digest(Path(src).read_text()) for src in
                  (__file__, molit.__file__, match.__file__, history_stage.__file__)]]
        stage = history_stage.Stage(directory, scope, required, resume)
        counter = stage.counter
    output = {}
    count = 0
    name_conflicts = 0
    for code in region_codes:
        region = {"code": code, "name": code}
        for month in periods:
            for kind in ("sale", "rent"):
                part = f"{code}/{month}/{kind}"
                if stage and part in stage.parts:
                    records = stage.parts[part]
                else:
                    if stage:
                        stage.check_age()
                        try:
                            rows = history_stage.pages(code, month, kind, key, counter)
                        except molit.APIError:
                            stage.save()
                            raise
                    else:
                        rows = molit.fetch_all(kind, code, month, key, counter)
                    records = []
                    for raw in rows:
                        r = molit.normalize(kind, region, month, raw)
                        if r and match.raw_key(r) in index:
                            records.append(r)
                    if stage:
                        stage.parts[part] = records
                for r in records:
                    if stage and (r["region_code"] != code or r["record_kind"] != kind
                                  or r["contract_date"][:7].replace("-", "") != month):
                        raise molit.APIError("Checkpoint record mismatch")
                    candidates = index.get(match.raw_key(r), [])
                    if len(candidates) != 1:
                        continue
                    c = candidates[0]
                    if not match.name_matches(c, r):
                        name_conflicts += 1
                        continue
                    registered = match.exact_area(c, r)
                    area = registered if registered is not None else r["area_m2"]
                    record = {
                        "date": r["contract_date"],
                        "month": r["contract_date"][:7],
                        "floor": r["floor"],
                        "area_m2": r["area_m2"],
                        "source": "MOLIT_OPEN_API_ONLY",
                        "verified_independently": False,
                    }
                    if kind == "sale":
                        record.update({
                            "price_100m": r["price_100m"],
                            "method": r["method"],
                            "cancelled": r["cancelled"],
                            "record_kind": "sale",
                        })
                    else:
                        record.update({
                            "deposit_100m": r["deposit_100m"],
                            "monthly_rent_10k_krw": r["monthly_rent_10k_krw"],
                            "lease_type": r["lease_type"],
                            "rent_category": r["rent_category"],
                            "record_kind": "rent",
                        })
                    identity = (c["id"], f"{area:.4f}")
                    group = output.setdefault(identity, {
                        "complex_id": c["id"],
                        "name": c["name"],
                        "region": c["region"],
                        "neighborhood": c.get("neighborhood"),
                        "registered_area_m2": registered,
                        "reported_area_m2": area,
                        "sales": [],
                        "new_jeonse": [],
                        "other_rent": [],
                    })
                    if kind == "sale":
                        group["sales"].append(record)
                    elif record["lease_type"] == "new" and record["rent_category"] == "jeonse":
                        group["new_jeonse"].append(record)
                    else:
                        group["other_rent"].append(record)
                    count += 1
            print(f"history {code} {month}: requests so far {counter[0]}",flush=True)
    units = []
    for x in output.values():
        for field in ("sales", "new_jeonse", "other_rent"):
            x[field].sort(key=lambda v: (v["date"], v["floor"] or 0), reverse=True)
        current = [s for s in x["sales"] if s["method"] == "brokered" and not s["cancelled"]]
        month_values = defaultdict(list)
        for s in current:
            month_values[s["month"]].append(s["price_100m"])
        x["trend"] = [
            {"month": month, "median_price_100m": median(prices), "count": len(prices)}
            for month, prices in sorted(month_values.items())
        ]
        x["counts"] = {"brokered_sales": len(current), "new_jeonse": len(x["new_jeonse"]),
                       "all_sales": len(x["sales"]), "other_rent": len(x["other_rent"])}
        units.append(x)
    units.sort(key=lambda x: (x["region"], x["name"], x["reported_area_m2"]))
    if stage and (periods != molit.month_list(months) or not count):
        raise molit.APIError("Invalid period or empty history")
    return {
        **({"coverage": stage.finish()} if stage else {}),
        "schema_version": "1.0",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "months": periods,
        "data_scope": "24-month MOLIT first-source historical filings for registered candidate complexes, grouped by matched subtype or exact reported area",
        "verification_status": "primary_only",
        "independent_source_verified": False,
        "api_calls": counter[0],
        "matched_records": count,
        "pending_name_conflicts_excluded": name_conflicts,
        "units": units,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--months", type=int, default=24)
    ap.add_argument("--stage")
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()
    if args.resume and not args.stage:
        ap.error("--resume requires --stage")
    if args.months < 1 or args.months > 24:
        ap.error("--months must be between 1 and 24")
    data = build_history(args.months, args.stage, args.resume)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    path = OUTPUT.with_suffix(".tmp")
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"))+"\n",encoding="utf-8")
    path.replace(OUTPUT)
    print(f"Backfill done: {data['api_calls']} API calls, {data['matched_records']} primary-only matched rows, {len(data['units'])} unit groups")
    print("No approved complex, TOP5 ranking or pricing fields were modified")


if __name__ == "__main__":
    try:
        main()
    except (molit.APIError, ValueError) as exc:
        print(f"History backfill failed: {exc}",file=sys.stderr)
        sys.exit(1)
