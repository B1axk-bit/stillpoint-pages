"""Offline joint closing tape verifier. Identical in collector and release gate."""
import base64
import datetime as dt
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re

BJ = dt.timezone(dt.timedelta(hours=8))
KIND = "exchange_close_breadth"
LIMIT = 1024 * 1024
SOURCE = "沪深交易所 · 收盘逐股复算"
SSE = "https://yunhq.sse.com.cn:32042/v1/sh1/"
SZSE = "https://www.szse.cn/api/"
_spec = importlib.util.spec_from_file_location("szse_breadth", Path(__file__).with_name("szse_breadth.py"))
_szse = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_szse)


def urls(day):
    if dt.date.fromisoformat(day).isoformat() != day:
        raise ValueError("交易日无效")
    return (
        SSE + "list/exchange/equity?select=code,name,open,last,prev_close,volume,amount,chg_rate&begin=0&end=3000",
        SSE + "snap/000001?select=name,last,change,chg_rate,open,high,low,prev_close,volume,amount",
        SZSE + "report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1815_stock_snapshot&TABKEY=tab1"
        + f"&txtBeginDate={day}&txtEndDate={day}",
        SZSE + "report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&TABKEY=tab1&txtQueryDate=" + day,
        SZSE + "market/ssjjhq/getTimeData?marketId=1&code=399106",
        "https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C"
        + "&PRODUCT_CODE=01%2C02%2C03%2C11%2C17&type=inParams&SEARCH_DATE=" + day,
    )


def _unique(pairs):
    obj = dict(pairs)
    if len(pairs) != len(obj):
        raise ValueError("上交所原件字段重复")
    return obj


def _numeric(n):
    return type(n) in (int, float) and math.isfinite(n)


def _shanghai(tape, index, summary, close, at):
    sheet, quote = json.loads(tape, object_pairs_hook=_unique), json.loads(index, object_pairs_hook=_unique)
    for obj, read in zip((sheet, quote), at):
        stamp = obj["time"]
        if (obj["date"] != int(close.strftime("%Y%m%d")) or type(obj["date"]) is not int
                or type(stamp) is not int or not 150000 <= stamp <= 235959):
            raise ValueError("沪市日期或时段异常")
        reported = close.replace(hour=stamp//10000, minute=stamp//100%100, second=stamp%100)
        if reported > read:
            raise ValueError("沪市时间晚于原件")
    name, last, change, rate, opening, high, low, prev, lots, turnover = quote["snap"]
    if (sheet["time"] != quote["time"] or quote["code"] != "000001" or name != "上证指数"
            or not all(_numeric(x) and x > 0 for x in (last, opening, high, low, prev))
            or not low <= last <= high or not _numeric(change) or abs(last-prev-change) > 0.001
            or not _numeric(rate) or abs(change/prev*100-rate) > 0.011
            or type(lots) is not int or lots <= 0 or type(turnover) is not int):
        raise ValueError("上证指数与股票全表未配对")
    rows = sheet["list"]
    if (not isinstance(rows, list) or not 1000 < len(rows) < 3000
            or any(type(sheet[k]) is not int for k in ("total", "begin", "end"))
            or sheet["begin"] != 0 or sheet["end"] != len(rows) or sheet["total"] != len(rows)):
        raise ValueError("上交所股票列表截断")
    up = down = flat = excluded = volume = 0
    codes = set()
    for code, name, opening, last, prev, qty, amount, rate in rows:
        if (not re.fullmatch(r"(?:60[0135]|68[89]|900)[0-9]{3}", code) or code in codes
                or not isinstance(name, str) or not name.strip()
                or not all(_numeric(x) for x in (opening, last, prev, rate))
                or min(last, prev) <= 0 or type(qty) is not int or type(amount) is not int
                or min(qty, amount, opening) < 0 or bool(qty) != bool(amount) or bool(qty) != bool(opening)
                or abs((last-prev)/prev*100-rate) > 0.011):
            raise ValueError("沪市代码、价格或交易状态不符")
        codes.add(code)
        if qty == 0:
            if last != prev:
                raise ValueError("零成交股票出现价差")
            excluded += 1
            continue
        volume += qty
        up += last > prev
        down += last < prev
        flat += last == prev
    # The index counts lots, not shares. Do not sum CNY and USD turnover.
    if (volume // 100 != lots or not any(c.startswith("900") for c in codes)
            or not any(c.startswith("688") for c in codes)):
        raise ValueError("上交所全表与指数成交量或覆盖不符")
    boards = json.loads(summary, object_pairs_hook=_unique)["result"]
    expected = {"01": sum(c.startswith("60") for c in codes), "02": sum(c.startswith("900") for c in codes),
                "03": sum(c.startswith("68") for c in codes), "17": len(rows)}
    if (len(boards) != 5 or {r["PRODUCT_CODE"] for r in boards} != set(expected) | {"11"}
            or any(r["TRADE_DATE"] != close.strftime("%Y%m%d") or
                   (r["PRODUCT_CODE"] != "11" and r["LIST_NUM"] != str(expected[r["PRODUCT_CODE"]]))
                   for r in boards)):
        raise ValueError("沪市主板、B 股、科创板或总数与日报不符")
    return dict(listed=len(rows), excluded=excluded, up=up, down=down, flat=flat,
                amount_yi=round(turnover/1e8, 1), reported_at=reported.isoformat())


def rebuild(receipts, day, read):
    close = dt.datetime.combine(dt.date.fromisoformat(day), dt.time(15), BJ)
    if (close.weekday() >= 5 or read.utcoffset() != dt.timedelta(hours=8)
            or tuple(r["url"] for r in receipts) != urls(day)):
        raise ValueError("非沪深交易所成对收盘来源")
    bodies, times = [], []
    for r in receipts:
        at = dt.datetime.fromisoformat(r["at"])
        if (at.utcoffset() != dt.timedelta(hours=8) or not close <= at <= read
                or not isinstance(r["body"], str) or len(r["body"]) > 2*LIMIT):
            raise ValueError("交易所原件时点或大小不符")
        body = base64.b64decode(r["body"], validate=True)
        if base64.b64encode(body).decode("ascii") != r["body"]:
            raise ValueError("交易所原件编码不符")
        if not 0 < len(body) <= LIMIT or hashlib.sha256(body).hexdigest() != r["sha256"]:
            raise ValueError("交易所原件校验失败")
        bodies.append(body)
        times.append(at)
    if times != sorted(times) or (read-times[0]).total_seconds() > 120:
        raise ValueError("交易所原件读取不同步")
    sh = _shanghai(*bodies[:2], bodies[5], close, times[:2])
    sz = _szse.parse(*bodies[2:5], day)
    sz["reported_at"] = close.isoformat()
    rows = []
    for name, code, counts in (("上证指数", "000001", sh), ("深证综指", "399106", sz)):
        n = sum(counts[k] for k in ("up", "down", "flat"))
        if (not 1000 <= n < 10000 or n + counts["excluded"] != counts["listed"]
                or not counts["up"] + counts["down"] or not 0 < counts["amount_yi"] < 1e6):
            raise ValueError("逐股覆盖或成交额不符")
        rows.append(dict(name=name, code=code, observed_at=close.strftime("%Y-%m-%d %H:%M"),
                         quote_at=close.isoformat(), **counts))
    total = {k: sh[k]+sz[k] for k in ("up", "down", "flat")}
    return dict(source_kind=KIND, date=day, phase="close", route="exchanges", source=SOURCE,
                url=receipts[0]["url"], value=total["down"], unit="只下跌", rows=rows, **total)
