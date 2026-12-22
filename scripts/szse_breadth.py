"""Replay public SZSE daily stocks, board totals and the 399106 closing quote.

1815_stock_snapshot and 1803_sczm include all trading methods. Only the
getTimeData quote supplies the comparable index turnover (yuan).
"""
import datetime as dt
import io
import json
import re
import zipfile
from collections import Counter
from decimal import Decimal
from xml.etree import ElementTree as ET

_HEADER = ("交易日期", "证券代码", "证券简称", "前收", "开盘", "最高", "最低", "今收",
           "涨跌幅（%）", "成交量(万股)", "成交金额(万元)", "市盈率")
_BOARDS = {"00": "主板A股", "20": "主板B股", "30": "创业板A股"}
_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"
_SHEET = "xl/worksheets/sheet1.xml"
_PARTS = {"[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml",
          "xl/sharedStrings.xml", "xl/styles.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", _SHEET}


def _check(ok, label):
    if not ok:
        raise ValueError("深交所收盘家数校验失败：" + label)


def _object(items):
    obj = dict(items)
    _check(len(obj) == len(items), "JSON 重复字段")
    return obj


def _json(raw):
    _check(type(raw) is bytes and len(raw) <= 512_000, "JSON 大小")
    return json.loads(raw.decode("utf-8"), parse_float=Decimal, object_pairs_hook=_object,
                      parse_constant=lambda _: _check(False, "非有限值"))


def _number(text):
    _check(isinstance(text, str) and len(text) <= 24 and
           re.fullmatch(r"-?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)\.[0-9]{2}", text),
           "小数格式")
    return Decimal(text.replace(",", ""))


def _money(x):
    _check(type(x) in (int, Decimal) and 0 <= x < 10**14, "指数行情数值")
    return Decimal(x)


def _quote(raw, day):
    payload = _json(raw)
    q = payload["data"]
    stamp = day + " 15:00"
    _check(payload["code"] == "0" and payload["datetime"] == stamp
           and q["code"] == q["releInfo"]["zsdm"] == "399106" and q["name"] == "深证综指"
           and q["marketTime"] == stamp + ":00", "深证综指身份或收盘时点")
    price, prev = _number(q["now"]), _number(q["close"])
    low, high, opening = map(_number, (q["low"], q["high"], q["open"]))
    _check(0 < low <= min(price, opening) <= max(price, opening) <= high and prev > 0
           and price - prev == _number(q["delta"])
           and abs((price-prev)*100/prev - _number(q["deltaPercent"])) <= Decimal("0.01"),
           "指数前收或收盘")
    amount, volume = _money(q["amount"]), _money(q["volume"])
    ticks = q["picupdata"]
    # Opening auction, 120 morning minutes, 120 afternoon minutes.
    minutes = [*range(570, 691), *range(781, 901)]
    _check(isinstance(ticks, list) and len(ticks) == len(minutes), "指数分时完整性")
    for t, tick in zip(minutes, ticks):
        _check(isinstance(tick, list) and len(tick) == 6 and tick[0] == f"{t//60:02}:{t%60:02}",
               "指数分时时钟")
    # At most half a cent per minute plus half a cent on the published total.
    _check(_number(ticks[-1][1]) == price and volume > 0
           and sum(_money(t[4]) for t in ticks) == volume and amount >= 10**6
           and abs(sum(_money(t[5]) for t in ticks) - amount) <= Decimal("1.21"),
           "指数分时量额或末价")
    return amount


def _summary(raw, day):
    tabs = _json(raw)
    _check(isinstance(tabs, list) and tabs
           and sum(t["metadata"]["tabkey"] == "tab1" for t in tabs) == 1, "统计表")
    info = tabs[0]["metadata"]
    _check(info["catalogid"] == "1803_sczm" and info["tabkey"] == "tab1"
           and info["name"] == "证券类别统计" and info["subname"] == day
           and info["cols"]["zqsl"] == "数量<br>(只)"
           and info["cols"]["cjje"] == "成交金额<br>(亿元)", "统计口径或日期")
    expected = {"股票", *_BOARDS.values()}
    counts, totals = {}, {}
    for row in tabs[0]["data"]:
        name = row["lbmc"].replace("&nbsp;", "").strip()
        if name in expected:
            _check(name not in counts and re.fullmatch("[1-9][0-9]{0,3}", row["zqsl"]), "板块数量")
            counts[name], totals[name] = int(row["zqsl"]), _number(row["cjje"])
    _check(counts.keys() == expected and sum(counts.values()) == 2 * counts["股票"], "板块完整性")
    return counts, totals


def _xml(book, path):
    # No extraction, entity declarations, external resources or alternate encodings.
    data = book.read(path).decode("utf-8")
    _check("<!" not in data and "\0" not in data and data.count("<") <= 400_000, "XML 边界")
    return ET.fromstring(data)


def _rows(raw):
    _check(type(raw) is bytes and 22 <= len(raw) <= 1_000_000 and raw.startswith(b"PK\x03\x04")
           and raw[-22:-18] == b"PK\x05\x06" and raw[-2:] == b"\0\0", "XLSX 格式或大小")
    # Bound central-directory parsing before ZipFile creates entries in memory.
    central_bytes = int.from_bytes(raw[-10:-6], "little")
    central_at = int.from_bytes(raw[-6:-2], "little")
    _check(central_bytes <= 16_384 and central_bytes + central_at == len(raw) - 22
           and raw[-18:-14] == bytes(4), "XLSX 中央目录")
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        parts = book.infolist()
        _check(len(parts) == len(set(book.namelist())) <= len(_PARTS)
               and set(book.namelist()) <= _PARTS and sum(x.file_size for x in parts) <= 4_000_000
               and all(x.orig_filename == x.filename and x.compress_type in (0, 8) and not x.flag_bits & 1
                       and (x.filename == _SHEET or x.file_size <= 64_000) for x in parts), "XLSX 目录")
        workbook = _xml(book, "xl/workbook.xml")
        _check(workbook.tag == _NS+"workbook", "工作簿身份")
        sheets = workbook.findall(_NS+"sheets/"+_NS+"sheet")
        _check(len(sheets) == 1 and sheets[0].get("name") == "股票行情", "工作表身份")
        rels = _xml(book, "xl/_rels/workbook.xml.rels")
        _check(rels.tag == _PKG+"Relationships" and len({r.attrib["Id"] for r in rels}) == len(rels)
               and all(r.get("TargetMode", "Internal") == "Internal" for r in rels), "工作簿关联")
        links = [r for r in rels if r.tag == _PKG+"Relationship" and r.get("Type") == _REL+"/worksheet"]
        _check(len(links) == 1 and links[0].get("Target") == "worksheets/sheet1.xml"
               and links[0].attrib["Id"] == sheets[0].attrib["{"+_REL+"}id"], "工作表关联")
        worksheet = _xml(book, _SHEET)
    # The exchange sets dimension=A1 even for a full daily sheet.
    blocks = worksheet.findall(_NS+"sheetData")
    _check(worksheet.tag == _NS+"worksheet" and len(blocks) == 1 and 2 <= len(blocks[0]) <= 5000,
           "工作表数据区")
    for i, row in enumerate(blocks[0], 1):
        _check(row.tag == _NS+"row" and row.get("r") == str(i) and len(row) == len(_HEADER), "工作表行")
        values = []
        for col, cell in zip("ABCDEFGHIJKL", row):
            _check(cell.tag == _NS+"c" and cell.get("r") == col+str(i) and cell.get("t") == "inlineStr"
                   and len(cell) == 1 and cell[0].tag == _NS+"is" and len(cell[0]) == 1
                   and cell[0][0].tag == _NS+"t" and not len(cell[0][0]), "工作表单元格")
            values.append(cell[0][0].text)
        if i == 1:
            _check(tuple(values) == _HEADER, "工作表列名与单位")
        else:
            yield values


def _parse(stock_xlsx, summary_json, snap_json, day):
    _check(dt.date.fromisoformat(day).isoformat() == day, "交易日")
    counts, totals = _summary(summary_json, day)
    quote = _quote(snap_json, day)
    seen, boards, amounts = set(), Counter(), Counter()
    up = down = flat = excluded = 0
    for row in _rows(stock_xlsx):
        date, code, name = row[:3]
        _check(date == day and re.fullmatch(r"(?:00[0-3]|20[01]|30[0-2]|140)[0-9]{3}", code) and code not in seen and name.strip(),
               "股票日期、代码或名称")
        seen.add(code)
        if code.startswith("140"):  # Preferred stock is outside the composite universe.
            continue
        board = _BOARDS[code[:2]]
        boards[board] += 1
        prev, opening, high, low, close, pct, volume, amount = map(_number, row[3:11])
        _check(0 < low <= min(opening, close) <= max(opening, close) <= high and prev > 0
               and abs((close - prev)*100/prev - pct) <= Decimal("0.005"), "前收、今收、涨跌幅")
        _check(volume >= 0 and amount >= 0 and bool(volume) == bool(amount), "量额一致性")
        amounts[board] += amount
        if not volume:
            _check(low == high == prev, "零成交价格")
            excluded += 1
        elif close > prev:
            up += 1
        elif close < prev:
            down += 1
        else:
            flat += 1
    _check(all(boards[k] == counts[k] for k in _BOARDS.values()), "板块股票数")
    amounts["股票"] = sum(amounts.values())
    # All-method turnover in 万元 vs 亿元. Allow rounding and B-share currency conversion.
    _check(all(abs(amounts[k]/10000 - totals[k]) <= Decimal("0.02") for k in totals)
           and quote/10**8 <= totals["股票"] + Decimal("0.02"), "全方式成交金额")
    _check(up + down + flat + excluded == counts["股票"] and up + down, "涨跌平合计")
    return dict(up=up, down=down, flat=flat, amount_yi=round(float(quote)/1e8, 1),
                listed=counts["股票"], excluded=excluded)


def parse(stock_xlsx: bytes, summary_json: bytes, snap_json: bytes, day: str) -> dict:
    """Fail closed if any of the three same-session exchange documents is invalid."""
    try:
        return _parse(stock_xlsx, summary_json, snap_json, day)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("深交所收盘家数原件无效") from exc
