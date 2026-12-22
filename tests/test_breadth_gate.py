"""Synthetic two-index observations only. No network or real receipts."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    'breadth_gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

DAY = '2026-11-12'
EDITION = DAY + ' 周四 · 手动更新 17:00'
HOST = 'https://push2delay.eastmoney.com/api/qt/'
PRIMARY = HOST + 'ulist.np/get?secids=1.000001%2C0.399106&fields=f12%2Cf14%2Cf104%2Cf105%2Cf106%2Cf124%2Cf6&fltt=2'
MOBILE = ('https://emdatah5.eastmoney.com/dc/ZJLX/getZDYLBData?fields=f2%2Cf3%2Cf6%2Cf12%2Cf13%2Cf14%2Cf18'
          '%2Cf104%2Cf105%2Cf106%2Cf124&pn=1&pz=2&fid=f6&po=1&fs=i%3A1.000001%2Ci%3A0.399106&ut=')


def stamp(t):
    return DAY + 'T' + t + ':00+08:00'


def receipt(url, data, at):
    body = json.dumps(dict(rc=0, data=data))
    return dict(url=url, body=body, at=at, sha256=hashlib.sha256(body.encode()).hexdigest())


def fixture(route='mobile', observed='15:12', checked='17:01'):
    at = stamp(checked)
    quote = gate._bjt(stamp(observed))
    when = int(quote.timestamp())
    rows, native, packets = [], [], []
    for i, (code, name) in enumerate([('000001', '上证指数'), ('399106', '深证综指')]):
        rows.append(dict(name=name, code=code, up=800+i, down=950, flat=i, amount_yi=800.0,
                         quote_at=quote.isoformat(), observed_at=DAY+' '+observed))
        native.append(dict(f12=code, f14=name, f2=1050, f13=1-i, f104=800+i, f105=950,
                           f106=i, f6=80000000000, f124=when))
        url = HOST + f'stock/get?secid={1-i}.{code}&fields=f57%2Cf58%2Cf107%2Cf43%2Cf48%2Cf86%2Cf113%2Cf114%2Cf115&fltt=2'
        packets.append(receipt(url, dict(f57=code, f58=name, f107=1-i, f43=1050, f113=800+i,
                                         f114=950, f115=i, f86=when, f48=80000000000), at))
    if route != 'detail':
        packets = [receipt(PRIMARY if route == 'list' else MOBILE, dict(total=2, diff=native[::-1]), at)]
    failed = ('list', 'mobile', 'detail')
    return dict(ok=True, status='ok', source_kind=gate.BREADTH_KIND, route=route, url=packets[0]['url'],
                date=DAY, phase='intraday' if observed < '15:00' else 'close', value=1900, unit='只下跌',
                up=1601, down=1900, flat=1, rows=rows, receipts=packets, retrieved_at=at,
                failures=[dict(route=k, error='HTTP 502', at=at) for k in failed[:failed.index(route)]])


def publication(raw):
    fields = gate.project_breadth(raw, edition=EDITION)
    return dict(edition=dict(label=EDITION), dataHealth=dict(items=[fields['health']]),
                ashare=dict(breadth=fields['breadth']), mainline=dict(review=dict(asof=stamp('17:00'))),
                source_history=[dict(current_Asia_completed_date=DAY)])


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.raw = fixture()
        self.extra = dict(feeds=dict(ashare_breadth=self.raw))
        self.page = publication(self.raw)

    def test_routes_and_public_fields(self):
        for route in ('list', 'mobile', 'detail'):
            raw = fixture(route)
            page = publication(raw)
            self.assertEqual(gate.validate_watch_breadth(page, dict(feeds=dict(ashare_breadth=raw))), [])
            self.assertEqual(page['ashare']['breadth']['flat'], 1)
            self.assertEqual(page['dataHealth']['items'][0]['id'], 'source_20261112_1700_breadth')
            for word in ('body', 'receipts', 'sha256', 'f104', 'f113', 'stock/get'):
                self.assertNotIn(word, json.dumps(page))

    def test_edition_keys(self):
        for slot, tag in [('早轮', 'AM'), ('午轮', 'PM')]:
            self.assertEqual(gate._breadth_id(DAY+' '+slot), 'source_20261112_'+tag+'_breadth')

    def test_totals_and_identity(self):
        for field, v in [('up', 1600), ('value', 1900.0), ('flat', True), ('flat', None),
                         ('date', '2026-11-11'), ('phase', 'intraday'), ('unit', '元'), ('url', PRIMARY)]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                gate.project_breadth(dict(self.raw, **{field: v}))

    def test_bad_market_under_new_digest(self):
        meta = self.raw['receipts'][0]
        data = json.loads(meta['body'])['data']
        for key, value in [('f12', '399001'), ('f13', False), ('f106', None), ('f105', 950.0), ('f2', 0)]:
            bad = copy.deepcopy(data)
            bad['diff'][0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                gate.project_breadth(dict(self.raw, receipts=[receipt(MOBILE, bad, meta['at'])]))

    def test_incomplete_or_tampered(self):
        raw = fixture('detail')
        with self.assertRaises(ValueError):
            gate.project_breadth(dict(raw, receipts=raw['receipts'][:1]))
        self.raw['receipts'][0]['body'] += ' '
        self.assertTrue(gate.validate_watch_breadth(self.page, self.extra))

    def test_unapproved_reason_or_route_order(self):
        for failures in ([], [dict(route='list', at=stamp('17:01'), error='untrusted text')]):
            with self.assertRaises(ValueError):
                gate.project_breadth(dict(self.raw, failures=failures))

    def test_stale_or_after_review(self):
        gate.project_breadth(fixture(observed='11:30', checked='12:20'))
        for checked in ('14:10', '15:00'):
            with self.assertRaises(ValueError):
                gate.project_breadth(fixture(observed='14:00', checked=checked))
        self.page['mainline']['review']['asof'] = stamp('15:10')
        self.assertTrue(gate.validate_watch_breadth(self.page, self.extra))

    def test_edited_public_display(self):
        self.page['ashare']['breadth']['flat'] = 0
        self.assertTrue(gate.validate_watch_breadth(self.page, self.extra))
        self.page = publication(self.raw)
        self.page['dataHealth']['items'][0]['detail'] = '旧'
        self.assertTrue(gate.validate_watch_breadth(self.page, self.extra))

    def test_failed_pair_cannot_publish_old_counts_as_current(self):
        extra = dict(collection_scope='breadth-only', feeds=dict(ashare_breadth=dict(ok=False)))
        self.page['ashare']['breadth'] = dict(date=None, up=1601, down=1900)
        self.assertTrue(gate.validate_watch_breadth(self.page, extra))
        self.page['ashare']['breadth'] = dict(date=None, note='未核')
        self.assertFalse(gate.validate_watch_breadth(self.page, extra))

    def test_other_scoped_file_cannot_replace_original_archive(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)/'snapshots'
            directory.mkdir()
            snap = dict(self.extra, retrieved_at=DAY+' 17:01', collection_scope='news-only')
            (directory/'extra_20261112_1701.json').write_text(json.dumps(snap))
            with self.assertRaisesRegex(ValueError, '归档'):
                gate.project_breadth(self.raw, Path(temp))

    def test_archive_and_calendar(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path/'snapshots').mkdir()
            (path/'analysis').mkdir()
            with self.assertRaises(ValueError):
                gate.project_breadth(self.raw, path)
            snap = dict(self.extra, retrieved_at=DAY+' 17:01', collection_scope='breadth-only')
            (path/'snapshots/extra_20261112_1701.json').write_text(json.dumps(snap))
            for day in (DAY, '2026-11-11'):
                cal = dict(market='沪深 A 股', sessions=[day, '2026-11-13'], source='fixture')
                (path/'analysis/research-calendar.json').write_text(json.dumps(cal))
                self.assertEqual(bool(gate.validate_watch_breadth(self.page, self.extra, path)), day != DAY)


    def test_no_unverified_exchange_badge(self):
        self.page['ashare']['breadth']['exchangeCheck'] = dict(checkedAt=stamp('17:00'),excluded=[0,0])
        self.assertTrue(gate.validate_watch_breadth(self.page,self.extra))
        with tempfile.TemporaryDirectory() as td:
            self.assertTrue(gate.validate_watch_breadth(self.page,self.extra,Path(td)))

    def test_not_an_exchange_receipt(self):
        parser = gate.exchange_verifier()
        urls = parser.urls(DAY)
        self.assertEqual(len(set(urls)),6)
        self.assertFalse(any('eastmoney' in url for url in urls))
        raw = self.raw
        raw.update(route='exchanges',source_kind=parser.KIND,url=urls[0],phase='close')
        raw['receipts'] = [dict(raw['receipts'][0],url=url) for url in urls]
        for prior in [['list','mobile'], ['list','mobile','detail']]:
            raw['failures']=[dict(route=r,error='HTTP 502',at=raw['retrieved_at']) for r in prior]
            with self.assertRaises(ValueError):
                gate.project_breadth(raw,edition=EDITION)

    def test_exchange_projection_is_allowlisted(self):
        from unittest.mock import patch
        parser = gate.exchange_verifier()
        urls = parser.urls(DAY)
        raw = self.raw
        raw.update(route='exchanges',source_kind=parser.KIND,source=parser.SOURCE,url=urls[0],phase='close')
        raw['receipts']=[dict(raw['receipts'][0],url=url) for url in urls]
        raw['failures']=[dict(route=r,error='HTTP 502',at=raw['retrieved_at']) for r in ['list','mobile','detail']]
        fields={k:v for k,v in raw.items() if k not in ('receipts','failures','ok','status','retrieved_at')}
        with patch.object(gate,'exchange_verifier',return_value=parser),patch.object(parser,'rebuild',return_value=fields):
            result=gate.project_breadth(raw,edition=EDITION)
            self.assertEqual(result['breadth']['route'],'exchanges')
            self.assertIn('交易所',result['health']['label'])
            self.assertEqual(result['breadth']['failure'].count('502'),3)
            self.assertNotIn('eastmoney',json.dumps(result))
            self.assertNotIn('receipts',json.dumps(result))
            self.assertNotIn('sha256',json.dumps(result))
            raw['down']+=1
            with self.assertRaises(ValueError):
                gate.project_breadth(raw,edition=EDITION)


if __name__ == '__main__':
    unittest.main()
