# -*- coding: utf-8 -*-
"""tools/fetch_shares.py 的测试（Python 标准库 unittest）。

运行：python tests/test_fetch_shares.py
默认包含联网用例（真实抓取沪深两所最近两个交易日）；无网络时设 NZ_SKIP_LIVE=1 跳过。
"""
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
import zipfile
from datetime import date, datetime
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import fetch_shares as fs  # noqa: E402


def make_xlsx(rows, shared=None):
    """rows: list[list[(kind, text)]]，kind = inline | num | shared"""
    shared = shared or []
    xml = ['<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
    for ri, row in enumerate(rows, 1):
        xml.append('<row r="%d">' % ri)
        for ci, (kind, text) in enumerate(row):
            ref = chr(65 + ci) + str(ri)
            if kind == "inline":
                xml.append('<c r="%s" t="inlineStr"><is><t>%s</t></is></c>' % (ref, text))
            elif kind == "shared":
                idx = shared.index(text)
                xml.append('<c r="%s" t="s"><v>%d</v></c>' % (ref, idx))
            else:
                xml.append('<c r="%s"><v>%s</v></c>' % (ref, text))
        xml.append("</row>")
    xml.append("</sheetData></worksheet>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/worksheets/sheet1.xml", "".join(xml))
        if shared:
            si = "".join("<si><t>%s</t></si>" % s for s in shared)
            z.writestr("xl/sharedStrings.xml",
                       '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' + si + "</sst>")
    return buf.getvalue()


class ParseSzseTests(unittest.TestCase):
    def test_inline_cells_and_date_filter(self):
        rows = [
            [("inline", "日期"), ("inline", "基金代码"), ("inline", "基金简称"), ("inline", "基金规模(份)")],
            [("inline", "2026-12-25"), ("inline", "159941"), ("inline", "纳指ETF广发"), ("inline", "23010310164.00")],
            [("inline", "2026-12-25"), ("inline", "159509"), ("inline", "纳指科技ETF"), ("inline", "123456789.00")],
            [("inline", "2026-12-24"), ("inline", "159941"), ("inline", "纳指ETF广发"), ("inline", "22500000000.00")],
            [("inline", "2026-12-25"), ("inline", "bad"), ("inline", "脏数据"), ("inline", "1")],
        ]
        data = make_xlsx(rows)
        got = fs.parse_szse_xlsx(data, "2026-12-25")
        self.assertEqual(got, {"159941": 2301031.02, "159509": 12345.68})
        got_all = fs.parse_szse_xlsx(data, None)
        self.assertEqual(got_all["159941"], 2250000.0)  # 不过滤日期时，同代码后行（12-24）覆盖前行
        self.assertEqual(len(got_all), 2)

    def test_shared_strings_and_numeric_cells(self):
        shared = ["日期", "基金代码", "基金简称", "基金规模(份)", "2026-12-25"]
        rows = [
            [("shared", "日期"), ("shared", "基金代码"), ("shared", "基金简称"), ("shared", "基金规模(份)")],
            [("shared", "2026-12-25"), ("num", "513100"), ("inline", "纳指ETF国泰"), ("num", "9684610600")],
        ]
        got = fs.parse_szse_xlsx(make_xlsx(rows, shared), "2026-12-25")
        self.assertEqual(got, {"513100": 968461.06})

    def test_missing_header_raises(self):
        rows = [[("inline", "日期"), ("inline", "代码")]]
        with self.assertRaises(ValueError):
            fs.parse_szse_xlsx(make_xlsx(rows), "2026-12-25")

    def test_not_zip_raises(self):
        with self.assertRaises(Exception):
            fs.parse_szse_xlsx(b"<html>oops</html>", "2026-12-25")


class BuildSharesTests(unittest.TestCase):
    def test_picks_latest_two_trading_days(self):
        calls = []

        def fake_fetch(day):
            calls.append(day)
            table = {
                "2026-12-25": {"513100": 968461.06, "159941": 2301031.02},
                "2026-12-24": {"513100": 968461.06, "159941": 2300000.0},
            }
            return table.get(day, {})

        now = datetime(2026, 12, 27, 9, 30, 0, tzinfo=fs.BEIJING)  # 周日
        with mock.patch.object(fs, "fetch_day", side_effect=fake_fetch):
            sh = fs.build_shares(now=now)
        self.assertEqual(sh["latestDate"], "2026-12-25")
        self.assertEqual(sh["prevDate"], "2026-12-24")
        self.assertEqual(sh["unit"], "万份")
        self.assertEqual(sh["generatedAt"], "2026-12-27T09:30:00+08:00")
        self.assertEqual(sh["latest"], {"513100": 968461.06, "159941": 2301031.02})
        self.assertEqual(sh["prev"], {"513100": 968461.06, "159941": 2300000.0})
        self.assertNotIn("2026-12-26", calls)  # 周六跳过
        self.assertNotIn("2026-12-27", calls)  # 周日跳过
        self.assertEqual(calls, ["2026-12-25", "2026-12-24"])

    def test_one_day_only_raises(self):
        with mock.patch.object(fs, "fetch_day", side_effect=lambda d: {"513100": 1.0} if d == "2026-12-25" else {}):
            with self.assertRaises(RuntimeError):
                fs.build_shares(today=date(2026, 12, 27), now=datetime(2026, 12, 27, 9, 0, tzinfo=fs.BEIJING))


class RunTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="nz_shares_")
        self.out = os.path.join(self.tmp, "shares.js")
        self.sh = {
            "generatedAt": "2026-12-27T09:30:00+08:00", "latestDate": "2026-12-25", "prevDate": "2026-12-24",
            "unit": "万份", "latest": {"513100": 968461.06, "159941": 2301031.02},
            "prev": {"513100": 968461.06, "159941": 2300000.0},
        }

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _parse(self, path):
        with open(path, encoding="utf-8") as f:
            raw = f.read().strip()
        self.assertTrue(raw.startswith("window.SHARES = "))
        self.assertTrue(raw.endswith(";"))
        obj = json.loads(raw[len("window.SHARES = "):-1])
        return obj

    def test_success_writes_valid_js_atomically(self):
        with mock.patch.object(fs, "build_shares", return_value=self.sh):
            rc = fs.run(out_path=self.out)
        self.assertEqual(rc, 0)
        self.assertEqual(self._parse(self.out), self.sh)
        self.assertFalse(os.path.exists(self.out + ".tmp"))
        self.assertEqual(sorted(os.listdir(self.tmp)), ["shares.js"])

    def test_failure_keeps_existing_file(self):
        with open(self.out, "w", encoding="utf-8") as f:
            f.write("window.SHARES = {\"keep\":1};\n")
        with mock.patch.object(fs, "build_shares", side_effect=RuntimeError("boom")):
            rc = fs.run(out_path=self.out)
        self.assertNotEqual(rc, 0)
        with open(self.out, encoding="utf-8") as f:
            self.assertEqual(f.read(), "window.SHARES = {\"keep\":1};\n")
        self.assertFalse(os.path.exists(self.out + ".tmp"))

    def test_failure_without_existing_writes_empty_object(self):
        with mock.patch.object(fs, "build_shares", side_effect=RuntimeError("boom")):
            rc = fs.run(out_path=self.out)
        self.assertNotEqual(rc, 0)
        self.assertEqual(self._parse(self.out), {})

    def test_write_atomic_replaces_old_content(self):
        fs.write_atomic(self.out, "new")
        with open(self.out, encoding="utf-8") as f:
            self.assertEqual(f.read(), "new")


@unittest.skipIf(os.environ.get("NZ_SKIP_LIVE") == "1", "NZ_SKIP_LIVE=1")
class LiveTests(unittest.TestCase):
    """真实接口：生成结构 + 513100 与上交所一致。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="nz_live_")
        cls.out = os.path.join(cls.tmp, "shares.js")
        cls.rc = fs.run(out_path=cls.out)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_live_generates_valid_shares(self):
        self.assertEqual(self.rc, 0)
        with open(self.out, encoding="utf-8") as f:
            raw = f.read().strip()
        self.assertTrue(raw.startswith("window.SHARES = ") and raw.endswith(";"))
        sh = json.loads(raw[len("window.SHARES = "):-1])
        self.assertEqual(sh["unit"], "万份")
        self.assertRegex(sh["latestDate"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertRegex(sh["prevDate"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertLess(sh["prevDate"], sh["latestDate"])
        self.assertRegex(sh["generatedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$")
        self.assertGreater(len(sh["latest"]), 1000)
        self.assertGreater(len(sh["prev"]), 1000)
        for c in ("513100", "159941"):
            self.assertIn(c, sh["latest"])
            self.assertIn(c, sh["prev"])
            self.assertGreater(sh["latest"][c], 0)
            self.assertLessEqual(abs(sh["latest"][c] - sh["prev"][c]), 1e8)

    def test_live_513100_matches_sse_api(self):
        with open(self.out, encoding="utf-8") as f:
            raw = f.read().strip()
        sh = json.loads(raw[len("window.SHARES = "):-1])
        sse_latest = fs.fetch_sse(sh["latestDate"])
        sse_prev = fs.fetch_sse(sh["prevDate"])
        self.assertEqual(sh["latest"]["513100"], sse_latest.get("513100"))
        self.assertEqual(sh["prev"]["513100"], sse_prev.get("513100"))

    def test_live_site_shares_js_valid(self):
        path = os.path.join(ROOT, "site", "shares.js")
        if not os.path.exists(path):
            self.skipTest("site/shares.js 尚未生成")
        with open(path, encoding="utf-8") as f:
            raw = f.read().strip()
        self.assertTrue(raw.startswith("window.SHARES = ") and raw.endswith(";"))
        sh = json.loads(raw[len("window.SHARES = "):-1])
        self.assertEqual(set(sh.keys()), {"generatedAt", "latestDate", "prevDate", "unit", "latest", "prev"})
        self.assertEqual(sh["unit"], "万份")
        self.assertIn("513100", sh["latest"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
