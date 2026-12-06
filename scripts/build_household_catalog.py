#!/usr/bin/env python3
"""Extract unambiguous apartment household counts from the Korea Real Estate Board CSV."""
from __future__ import annotations

import argparse
from collections import defaultdict
import csv
from datetime import date
import json
from pathlib import Path
import re
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
SOURCE_URL = "https://www.data.go.kr/data/15106861/fileData.do"
CATALOG = ROOT / "data" / "discovery" / "households.json"
REGIONS = ROOT / "data" / "regions.json"
NAME_COLUMNS = ("단지명_공시가격", "단지명_건축물대장", "단지명_도로명주소")
REQUIRED_COLUMNS = {"단지고유번호", "필지고유번호", "주소", "단지종류", "세대수", *NAME_COLUMNS}

# The CSV still uses 41590 for Hwaseong. Dongtan-gu's legal dongs are listed by the city:
# https://www.hscity.go.kr/dongtan/intro/dtItAdministzone.jsp
# Osan-dong was renamed Yeoul-dong on 2026-03-01:
# https://www.mois.go.kr/frt/bbs/type001/commonSelectBoardArticle.do?bbsId=BBSMSTR_000000000052&nttId=124059
DONGTAN_DONGS = {
    "금곡동", "능동", "목동", "반송동", "방교동", "산척동", "석우동", "송동",
    "신동", "여울동", "영천동", "오산동", "장지동", "중동", "청계동",
}
ADDRESS = re.compile(r" ([^ ]+[읍면] [^ ]+리|[^ ]+[동가읍면]) ((?:산 *)?[0-9]+(?:-[0-9]+)?)$")
JIBUN = re.compile(r"(산?)([0-9]+)(?:-([0-9]+))?")


def compact_text(value):
    return "".join(unicodedata.normalize("NFKC", str(value or "")).split())


def household_key(code, dong, lot, name):
    code = str(code or "").strip()
    dong = compact_text(dong)
    lot = JIBUN.fullmatch(compact_text(lot))
    name = compact_text(name).lower().removesuffix("아파트")
    if not (code and dong and lot and name):
        return None
    mountain, main, sub = lot.groups()
    main, sub = int(main), int(sub or 0)
    if not main:
        return None
    lot = f"{mountain}{main}" + (f"-{sub}" if sub else "")
    return code, dong, lot, name


def catalog_region_and_dongs(code, dong):
    if code == "41590" and dong in DONGTAN_DONGS:
        code = "41597"
    if code == "41597" and dong in {"오산동", "여울동"}:
        return code, ("오산동", "여울동")
    return code, (dong,)


def extract_catalog(rows, region_codes, as_of):
    """Group aliases by normalized key, then discard keys shared by different complexes."""
    candidates = defaultdict(set)
    for row in rows:
        if row["단지종류"].strip() != "1":
            continue
        complex_id = row["단지고유번호"].strip()
        parcel_id = row["필지고유번호"].strip()
        code = parcel_id[:5]
        if (not re.fullmatch(r"[0-9]{19}", parcel_id) or not complex_id.startswith(code)
                or (code not in region_codes and code != "41590")):
            continue
        address = ADDRESS.search(" ".join(row["주소"].split()))
        if not address:
            continue
        dong, lot = address.groups()
        mountain, main, sub = JIBUN.fullmatch(compact_text(lot)).groups()
        # The parcel ID can omit the sub-lot. Where present, require it to agree.
        if (parcel_id[10] != ("2" if mountain else "1") or int(parcel_id[11:15]) != int(main)
                or (parcel_id[15:] != "0000" and int(parcel_id[15:]) != int(sub or 0))):
            continue
        code, dongs = catalog_region_and_dongs(code, dong)
        if code not in region_codes:
            continue
        count = row["세대수"].strip()
        count = int(count) if count.isdecimal() else 0
        for dong in dongs:
            for column in NAME_COLUMNS:
                key = household_key(code, dong, lot, row[column])
                if key:
                    candidates[key].add((complex_id, count))

    entries = []
    for key, matches in sorted(candidates.items()):
        if len(matches) == 1:
            _, count = next(iter(matches))
            if count:
                entries.append([*key, count])
    return {"source_url": SOURCE_URL, "as_of": as_of, "entries": entries}


def household_lookup(catalog):
    """Load already-normalized, unique build keys for use with household_key()."""
    return {tuple(row[:4]): row[4] for row in catalog["entries"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_path", type=Path)
    parser.add_argument("--as-of", required=True, type=date.fromisoformat)
    parser.add_argument("--regions", type=Path, default=REGIONS)
    parser.add_argument("--output", type=Path, default=CATALOG)
    args = parser.parse_args()
    regions = json.loads(args.regions.read_text(encoding="utf-8"))
    region_codes = {region["code"] for region in regions["regions"]}
    with args.csv_path.open(encoding="cp949", newline="") as csv_file:
        rows = csv.DictReader(csv_file)
        if not REQUIRED_COLUMNS.issubset(rows.fieldnames or []):
            parser.error("Input is missing required Korea Real Estate Board CSV columns")
        catalog = extract_catalog(rows, region_codes, args.as_of.isoformat())
    if not catalog["entries"]:
        parser.error("No apartment data matched the configured regions")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temp = args.output.with_suffix(".tmp")
    temp.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(args.output)
    print(f"Published {len(catalog['entries']):,} apartment household lookup entries")


if __name__ == "__main__":
    main()
