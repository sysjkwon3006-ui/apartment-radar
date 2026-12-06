import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import collect_molit as collect
import backfill_history as history


class CoverageTests(unittest.TestCase):
    def test_shards_keep_all_contracts(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "latest.json"
            data = {"records": [{"area_m2": 59.96, "floor": i} for i in range(10001)]}
            with patch.object(collect, "STAGING_PATH", path), patch.object(collect, "MAX_INLINE_BYTES", 20):
                collect.atomic_json(path, data)
            self.assertEqual(len(json.loads(path.read_text())["record_parts"]), 2)
            self.assertEqual(collect.read_staging(path)["records"], data["records"])

    def test_history_keeps_new_area_separate_and_ignores_neighbour(self):
        with tempfile.TemporaryDirectory() as directory:
            reg = Path(directory) / "registry.json"
            reg.write_text(json.dumps({"complexes": [{"id":"a","name":"A","region":"과천",
                "lot_address":"갈현동 1","types":[{"area_m2":84.91}]}]}), encoding="utf-8")
            def rows(kind, code, month, key, counter):
                if kind != "sale": return []
                common = dict(contract_date="2026-12-01", region_code=code, legal_dong="갈현동",
                    jibun="1", apartment_name="A", floor=2, method="brokered", cancelled=False, price_100m=12)
                return [dict(common, area_m2=59.97), dict(common, area_m2=59.98),
                        dict(common, area_m2=84.91), dict(common, area_m2=75.5, apartment_name="B")]
            with patch.object(history,"REGISTRY",reg), patch.dict("os.environ",MOLIT_API_KEY="fixture"), \
                 patch.object(collect,"fetch_all",side_effect=rows), \
                 patch.object(collect,"normalize",side_effect=lambda k,r,m,row:row):
                units=history.build_history(1)["units"]
            self.assertEqual([x["reported_area_m2"] for x in units], [59.97,59.98,84.91])
            self.assertEqual([x["registered_area_m2"] for x in units], [None,None,84.91])
