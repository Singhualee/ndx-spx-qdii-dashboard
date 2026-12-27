# -*- coding: utf-8 -*-
"""抓取上交所 / 深交所 ETF 每日份额，生成 site/shares.js（B 源，单位：万份）。

用法：python tools/fetch_shares.py
依赖：仅 Python 3 标准库（深交所 xlsx 用 zipfile + 正则解析，无需 openpyxl）。
失败时：打印原因、退出码非 0；若目标文件不存在则写空对象 window.SHARES = {}；不写半截文件。
"""
import io
import json
import os
import re
import sys
import time
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone

BEIJING = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
LOOKBACK_DAYS = 25

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT_PATH = os.path.join(ROOT, "..", "site", "shares.js")


def http_get(url, headers=None, timeout=20):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "*/*",
        "Connection": "close",
    })
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_sse(day):
    """上交所 ETF 份额，返回 {code: 万份}。"""
    url = ("https://query.sse.com.cn/commonQuery.do?"
           "sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&STAT_DATE=" + day)
    raw = http_get(url, {"Referer": "https://www.sse.com.cn/"})
    text = raw.decode("utf-8", "replace").strip()
    if not text.startswith("{"):
        raise ValueError("SSE 非 JSON 响应: " + text[:80])
    j = json.loads(text)
    rows = j.get("result")
    if rows is None:
        rows = j.get("Result") or []
    out = {}
    for r in rows:
        if not isinstance(r, dict):
            continue
        code = str(r.get("SEC_CODE") or "").strip()
        vol = r.get("TOT_VOL")
        if not re.fullmatch(r"\d{6}", code) or vol in (None, ""):
            continue
        try:
            out[code] = round(float(vol), 2)
        except (TypeError, ValueError):
            continue
    return out


def _col_index(ref):
    m = re.match(r"([A-Z]+)", ref or "")
    if not m:
        return -1
    n = 0
    for ch in m.group(1):
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def _xml_unescape(s):
    return (s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
             .replace("&apos;", "'").replace("&amp;", "&"))


def parse_szse_xlsx(data, want_date=None):
    """解析深交所基金规模 xlsx 字节流，返回 {code: 万份}。"""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        sheet_name = "xl/worksheets/sheet1.xml"
        if sheet_name not in names:
            cands = sorted(n for n in names if n.startswith("xl/worksheets/") and n.endswith(".xml"))
            if not cands:
                raise ValueError("xlsx 内没有 worksheet")
            sheet_name = cands[0]
        sheet = z.read(sheet_name).decode("utf-8", "replace")
        shared = []
        if "xl/sharedStrings.xml" in names:
            sst = z.read("xl/sharedStrings.xml").decode("utf-8", "replace")
            for si in re.findall(r"<si[^>]*>(.*?)</si>", sst, re.S):
                shared.append(_xml_unescape("".join(re.findall(r"<t[^>]*>(.*?)</t>", si, re.S))))

    rows = []
    for rm in re.finditer(r"<row[^>]*>(.*?)</row>", sheet, re.S):
        cells = {}
        for cm in re.finditer(r"<c([^>]*?)(?:/>|>(.*?)</c>)", rm.group(1), re.S):
            attrs, body = cm.group(1), cm.group(2) or ""
            r = re.search(r'r="([A-Z]+\d+)"', attrs)
            if not r:
                continue
            idx = _col_index(r.group(1))
            t = re.search(r't="([^"]+)"', attrs)
            t = t.group(1) if t else ""
            if t == "inlineStr":
                val = _xml_unescape("".join(re.findall(r"<t[^>]*>(.*?)</t>", body, re.S)))
            elif t == "s":
                vm = re.search(r"<v>(.*?)</v>", body, re.S)
                try:
                    val = shared[int(vm.group(1))] if vm else ""
                except (ValueError, IndexError):
                    val = ""
            else:
                vm = re.search(r"<v>(.*?)</v>", body, re.S)
                val = _xml_unescape(vm.group(1)) if vm else ""
            if idx >= 0:
                cells[idx] = val.strip()
        if cells:
            rows.append(cells)

    hdr_i = -1
    col = {}
    for i, cells in enumerate(rows[:10]):
        for ci, v in cells.items():
            if v == "日期":
                col["date"] = ci
            elif v == "基金代码":
                col["code"] = ci
            elif v.startswith("基金规模"):
                col["size"] = ci
        if "code" in col and "size" in col:
            hdr_i = i
            break
    if hdr_i < 0:
        raise ValueError("xlsx 表头缺少 基金代码/基金规模 列")

    out = {}
    for cells in rows[hdr_i + 1:]:
        d = (cells.get(col.get("date", 0), "") or "")[:10]
        if want_date and d and d != want_date:
            continue
        code = (cells.get(col["code"], "") or "").strip()
        if not re.fullmatch(r"\d{6}", code):
            continue
        s = cells.get(col["size"], "")
        try:
            wan = float(str(s).replace(",", "")) / 10000.0
        except (TypeError, ValueError):
            continue
        if wan > 0:
            out[code] = round(wan, 2)
    return out


def fetch_szse(day):
    """深交所 ETF 份额，返回 {code: 万份}。"""
    url = ("https://fund.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=scsj_fund_jjgm"
           "&TABKEY=tab1&jjlb=ETF&txtStart=" + day + "&txtEnd=" + day)
    raw = http_get(url, {"Referer": "https://fund.szse.cn/"})
    if not raw.startswith(b"PK"):
        raise ValueError("SZSE 非 xlsx 响应: " + raw[:60].decode("utf-8", "replace"))
    return parse_szse_xlsx(raw, day)


def fetch_day(day):
    """抓取某一交易日沪深两所份额；任一交易所失败只打印警告，另一所仍保留。"""
    merged, errors = {}, []
    for name, fn in (("SSE", fetch_sse), ("SZSE", fetch_szse)):
        try:
            got = fn(day)
            merged.update(got)
        except Exception as e:  # noqa: BLE001 - 单所失败不中断
            errors.append("%s: %s" % (name, e))
    for e in errors:
        print("[warn] %s %s" % (day, e), file=sys.stderr)
    return merged


def build_shares(today=None, now=None):
    """往前找最近两个有数据的交易日。返回 shares 对象；找不到则抛 RuntimeError。"""
    now = now or datetime.now(BEIJING)
    today = today or now.date()
    found = []
    d = today
    scanned = 0
    while scanned < LOOKBACK_DAYS and len(found) < 2:
        if d.weekday() < 5:  # 周末交易所无数据，跳过
            data = fetch_day(d.isoformat())
            if data:
                found.append((d.isoformat(), data))
        d -= timedelta(days=1)
        scanned += 1
    if len(found) < 2:
        raise RuntimeError("最近 %d 天内未找到两个有份额数据的交易日" % LOOKBACK_DAYS)
    (latest_date, latest), (prev_date, prev) = found[0], found[1]
    return {
        "generatedAt": now.replace(microsecond=0).isoformat(),
        "latestDate": latest_date,
        "prevDate": prev_date,
        "unit": "万份",
        "latest": latest,
        "prev": prev,
    }


def write_atomic(path, content):
    path = os.path.abspath(path)
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    os.replace(tmp, path)


def run(out_path=OUT_PATH):
    now = datetime.now(BEIJING)
    try:
        sh = build_shares(now=now)
    except Exception as e:  # noqa: BLE001
        print("[错误] 生成 shares.js 失败：%s" % e, file=sys.stderr)
        if not os.path.exists(out_path):
            write_atomic(out_path, "window.SHARES = {};\n")
            print("[提示] 已写入空对象 %s" % os.path.abspath(out_path))
        else:
            print("[提示] 保留原有 %s 未改动" % os.path.abspath(out_path))
        return 1
    body = json.dumps(sh, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    write_atomic(out_path, "window.SHARES = " + body + ";\n")
    print("[完成] %s" % os.path.abspath(out_path))
    print("  生成时间 %s" % sh["generatedAt"])
    print("  数据期   %s -> %s" % (sh["prevDate"], sh["latestDate"]))
    print("  份额条数 最新 %d / 上一期 %d" % (len(sh["latest"]), len(sh["prev"])))
    for c in ("513100", "159941"):
        lv, pv = sh["latest"].get(c), sh["prev"].get(c)
        print("  %s 最新=%s 上一期=%s 新增=%s 万份" % (
            c, lv, pv, ("%.2f" % (lv - pv)) if (lv is not None and pv is not None) else "-"))
    return 0


if __name__ == "__main__":
    sys.exit(run())
