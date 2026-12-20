import io
import json
import os
import tempfile
import unittest
from http.client import RemoteDisconnected
from pathlib import Path
from unittest.mock import patch

import backfill_history as history
import collect_molit as api
import history_stage as stage

KEY = "never-log-this-fixture"


def page(total=1, month=12):
    item = f"""<item><dealYear>2025</dealYear><dealMonth>{month}</dealMonth>
    <dealDay>5</dealDay><aptNm>A</aptNm><umdNm>갈현동</umdNm><jibun>1</jibun>
    <excluUseAr>84.91</excluUseAr><dealAmount>120000</dealAmount></item>"""
    return io.BytesIO(f"<response><body><totalCount>{total}</totalCount><items>{item if total else ''}</items></body></response>".encode())


class HistoryStageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        reg = self.path / "registry.json"
        reg.write_text(json.dumps({"complexes": [{"id":"a","name":"A","region":"과천",
            "lot_address":"갈현동 1","types":[{"area_m2":84.91}]}]}))
        for p in [patch.object(history, "REGISTRY", reg), patch.dict(os.environ, MOLIT_API_KEY=KEY),
                  patch.object(api, "month_list", return_value=["202512"]), patch("time.sleep")]:
            p.start()
            self.addCleanup(p.stop)

    def test_resume_only_missing_feed(self):
        with patch.object(api, "urlopen", side_effect=[page()] + [RemoteDisconnected(KEY)]*3):
            with self.assertRaisesRegex(api.APIError, "RemoteDisconnected region=41290 month=202512 feed=rent page=1"):
                history.build_history(1, self.path)
        self.assertNotIn(KEY, (self.path / "state.json").read_text())
        with patch.object(api, "urlopen", side_effect=[page(0)]) as request:
            result = history.build_history(1, self.path, True)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(result["api_calls"], 5)
        self.assertEqual(result["coverage"]["completed_feeds"], 2)
        self.assertEqual(result["matched_records"], 1)
        self.assertFalse(result["independent_source_verified"])

    def test_bad_state(self):
        def resume(scope="a"):
            return stage.Stage(self.path, scope, {"part"}, True)
        with self.assertRaises(api.APIError):
            resume()
        state = stage.Stage(self.path, "a", {"part"}, False)
        state.save()
        with self.assertRaises(api.APIError):
            state.finish()
        with self.assertRaises(api.APIError):
            resume("b")
        with patch("time.time", return_value=state.started + stage.MAX_AGE + 1):
            with self.assertRaises(api.APIError):
                resume()
        path = self.path / "state.json"
        path.write_text(path.read_text().replace('"calls": 0', '"calls": 1'))
        with self.assertRaises(api.APIError):
            resume()

    def test_bad_pages(self):
        for pages in ([page(2), page(2)], [page(2), page(0)], [page(1, 11)]):
            with patch.object(api, "urlopen", side_effect=pages), self.assertRaises(api.APIError):
                stage.pages("41290", "202512", "sale", KEY, [0])

    def test_limit(self):
        with patch.object(api, "urlopen") as request, self.assertRaises(api.APIError):
            stage.pages("41290", "202512", "rent", KEY, [api.MAX_CALLS])
        request.assert_not_called()

    def test_probe_bound_and_redaction(self):
        import probe_history
        output = io.StringIO()
        with patch.object(api, "urlopen", side_effect=RemoteDisconnected(KEY)) as request, patch("sys.stdout", output):
            self.assertEqual(probe_history.main(), 1)
        self.assertEqual(request.call_count, 2 * api.RETRY_COUNT)
        self.assertNotIn(KEY, output.getvalue())
        self.assertNotIn("http", output.getvalue())
        with patch.object(api, "urlopen", side_effect=[page(2), page(2)]) as request, patch("sys.stdout", output):
            self.assertEqual(probe_history.main(), 0)
        self.assertEqual(request.call_count, 2)

    def test_full_window_and_atomic_failure(self):
        periods = [f"{year}{month:02d}" for year in (2026, 2025) for month in range(12, 0, -1)]
        target = self.path / "public.json"
        target.write_text("old")
        def feed(code, month, kind, key, counter):
            counter[0] += 1
            if kind == "rent" and month == "202501":
                raise api.APIError("Interrupted")
            return [dict(dealYear=month[:4], dealMonth=month[4:], dealDay="5", aptNm="A",
                         umdNm="갈현동", jibun="1", excluUseAr="84.91", dealAmount="120000")] if kind == "sale" else []
        args = ["backfill_history.py", "--months", "24", "--stage", str(self.path)]
        with patch.object(api, "month_list", return_value=periods), patch.object(history, "OUTPUT", target), \
             patch("sys.argv", args), patch("sys.stdout", io.StringIO()):
            with patch.object(stage, "pages", side_effect=feed), self.assertRaises(api.APIError):
                history.main()
            self.assertEqual(target.read_text(), "old")
            args.append("--resume")
            with patch.object(api, "urlopen", side_effect=[page(0)]) as request:
                history.main()
            self.assertEqual(request.call_count, 1)
            result = json.loads(target.read_text())
            self.assertEqual(result["months"], periods)
            self.assertEqual(result["coverage"]["completed_feeds"], 48)
            self.assertEqual(result["matched_records"], 24)
            self.assertEqual(result["api_calls"], 49)
