"""Offline publication checks for synthetic Cboe history and a private receipt."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    'gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

URL = 'https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv'
# 11/26 exists only on the synthetic volatility tape. 11/27 has no volatility close.
NATIVE = (b'\xef\xbb\xbfDATE,OPEN,HIGH,LOW,CLOSE\r\n'
          b'11/25/2026,15,21,14,16.25\r\n'
          b'11/26/2026,18,19,16,18.50\r\n'
          b'11/30/2026,17,18,14,15.75\r\n')
DIGEST = hashlib.sha256(NATIVE).hexdigest()


class ResearchVixGateTests(unittest.TestCase):
    def setUp(self):
        self.closes = dict(asof='2026-11-30', source='Yahoo Finance · Nasdaq · Cboe',
                           symbols=['^GSPC', 'SMH', 'CRWV', 'ORCL'],
                           providers=['CNNN', 'YYYY', 'CNNN'],
                           rows=[['2026-11-25', 100, 20, 10, 4],
                                 ['2026-11-27', 101, 21, 11, 5],
                                 ['2026-11-30', 102, 22, 12, 6]])
        self.vol = dict(url=URL, sha256=DIGEST, asof='2026-11-30',
                        rows=[['2026-11-25', 16.25], ['2026-11-27', None],
                              ['2026-11-30', 15.75]])
        self.page = dict(marketDivergence=self.closes, marketVix=self.vol)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        batch = self.root / 'analysis/evidence/fixture-batch'
        self.native = batch / 'native-public/cboe-vix-history.native'
        self.receipt = batch / 'vix-source-calendar-qualification.json'

    def test_watch_breadth_observation_date_and_counts_are_jointly_bound(self):
        raw = {'date': '2026-12-14', 'up': 1, 'down': 3}
        x = {'feeds': {'ashare_breadth': raw}}
        b = dict(raw)
        page = {'ashare': {'breadth': b}}
        self.assertEqual(gate.validate_watch_breadth(page, x), [])
        for change in [dict(up=8), dict(down=2), dict(date='2026-12-15')]:
            b.update(raw)
            b.update(change)
            self.assertTrue(gate.validate_watch_breadth(page, x))
        b.pop('date')
        self.assertEqual(gate.validate_watch_breadth(page, x), [])

    def qualify(self, **overrides):
        self.native.parent.mkdir(parents=True, exist_ok=True)
        self.native.write_bytes(NATIVE)
        metadata = dict(requested_url=URL, url=URL, http_status=200, sha256=DIGEST,
                        evidence_file=str(self.native.relative_to(self.root)))
        metadata.update(overrides)
        self.receipt.write_text(json.dumps({
            'official_Cboe_current_native_source_response': metadata
        }), encoding='utf-8')

    def test_exact_projection_bom_and_only_regular_sessions(self):
        before = copy.deepcopy(self.page)
        self.assertEqual(gate.project_vix(NATIVE, self.closes), self.vol)
        self.assertEqual(gate.validate_vix(self.page), [])
        self.qualify()
        self.assertEqual(gate.verify_vix_source(self.page, self.root), [])
        self.assertEqual(self.page, before)

    def test_missing_endpoint_is_null_and_never_carried_or_shifted(self):
        raw = NATIVE.split(b'11/30/2026')[0]
        actual = gate.project_vix(raw, self.closes)
        self.assertEqual(actual['asof'], '2026-11-30')
        self.assertEqual(actual['rows'], [['2026-11-25', 16.25], ['2026-11-27', None],
                                          ['2026-11-30', None]])
        self.assertEqual(gate.validate_vix(dict(self.page, marketVix=actual)), [])

    def test_native_duplicate_and_impossible_day_rejected(self):
        for data in [NATIVE + b'11/25/2026,10,14,7,12\r\n',
                     NATIVE.replace(b'11/30/2026', b'02/30/2026')]:
            with self.assertRaises(ValueError):
                gate.project_vix(data, self.closes)

    def test_no_private_payload_source_substitution_or_broken_fingerprint(self):
        for change in [dict(raw='private note'), dict(path='analysis/evidence/example'),
                       dict(url=URL + '?token=sample'), dict(url='file:///private/fixture'),
                       dict(url=URL.replace('cdn.cboe.com', 'cdn.cboe.com.invalid')),
                       dict(sha256='a' * 63), dict(sha256='x' * 64), dict(sha256=None)]:
            with self.subTest(change=change):
                changed = dict(self.page, marketVix=dict(self.vol, **change))
                self.assertTrue(gate.validate_vix(changed))
        self.vol['rows'][0].append('private source')
        self.assertTrue(gate.validate_vix(self.page))

    def test_missing_or_shifted_regular_sessions_and_wrong_asof_fail(self):
        self.assertTrue(gate.validate_vix({}))
        self.assertTrue(gate.validate_vix(dict(marketVix=self.vol)))
        rows = self.vol['rows']
        for change in [dict(asof='2026-11-27'), dict(rows=[]), dict(rows=rows[1:]),
                       dict(rows=list(reversed(rows))), dict(rows=[rows[0], rows[0], rows[-1]]),
                       dict(rows=[rows[0], ['2026-11-26', None], rows[-1]]),
                       dict(rows=[rows[0], ['2026-11-31', 13], rows[-1]])]:
            with self.subTest(change=change):
                self.assertTrue(gate.validate_vix(dict(self.page, marketVix=dict(self.vol, **change))))

    def test_null_only_for_missing_values(self):
        for invalid in [0, -1, True, '', '16.25', float('inf'), float('nan'), {}]:
            with self.subTest(value=invalid):
                page = copy.deepcopy(self.page)
                page['marketVix']['rows'][1][1] = invalid
                self.assertTrue(gate.validate_vix(page))

    def test_native_without_same_batch_official_receipt_is_not_evidence(self):
        self.assertTrue(gate.verify_vix_source(self.page, self.root))
        self.qualify()
        other = self.receipt.parent.parent / 'other-batch'
        other.mkdir()
        self.receipt.rename(other / self.receipt.name)
        self.assertTrue(gate.verify_vix_source(self.page, self.root))
        self.receipt.write_text('{"secondary_source": {}}', encoding='utf-8')
        self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_receipt_must_bind_official_url_success_digest_and_exact_file(self):
        for change in [dict(url='https://example.com/'), dict(url=None), dict(requested_url=URL + '?source=mirror'), dict(http_status=403),
                       dict(sha256='0' * 64), dict(evidence_file='native-public/other.native')]:
            with self.subTest(change=change):
                self.qualify(**change)
                self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_digest_covers_original_bytes_even_if_exported_values_match(self):
        self.qualify()
        self.native.write_bytes(NATIVE.replace(b'18.50', b'18.51'))
        self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_structurally_valid_but_unreproducible_quotes_fail_replay(self):
        self.qualify()
        for index, value in [(0, None), (0, 16.26), (1, 18.50), (1, 16.25)]:
            with self.subTest(index=index, value=value):
                page = copy.deepcopy(self.page)
                page['marketVix']['rows'][index][1] = value
                self.assertEqual(gate.validate_vix(page), [])
                self.assertTrue(gate.verify_vix_source(page, self.root))

    def dual_fixture(self, *, include_final=False, metadata=None, close=18.5):
        """Synthetic prices on the single approved supplementary session."""
        self.native.parent.mkdir(parents=True, exist_ok=True)
        raw = (b'DATE,OPEN,HIGH,LOW,CLOSE\n12/18/2026,17,19,16,17.75\n' +
               (b'12/21/2026,18,19,16,18.25\n' if include_final else b''))
        self.native.write_bytes(raw)
        stamp, opened = 1797887701, 1797840000
        meta = dict(symbol='^VIX', instrumentType='INDEX', dataGranularity='1d',
                    regularMarketTime=stamp, regularMarketPrice=18.5,
                    currentTradingPeriod={'regular': {'start': opened, 'end': stamp-1}})
        meta.update(metadata or {})
        yahoo = self.native.parent/'yahoo-US-VIX.native'
        series = dict(meta=meta, timestamp=[1797580800, opened],
                      indicators={'quote': [{'close': [17.75, close]}]})
        yahoo.write_text(json.dumps({'chart': {'error': None, 'result': [series]}}))

        def receipt(f, url):
            return dict(requested_url=url, url=url, bytes=len(f.read_bytes()), http_status=200,
                        sha256=hashlib.sha256(f.read_bytes()).hexdigest(), evidence_file=str(f.relative_to(self.root)))

        current = dict(value=18.5, prior=17.75, date_et='2026-12-21',
                       asof_et='2026-12-21T16:15:01-05:00',
                       source=receipt(yahoo, gate.VIX_SUPPLEMENT_URL),
                       official_Cboe_CSV_current=dict(available=include_final,
                           latest_official_date='12/21/2026' if include_final else '12/18/2026',
                           source=receipt(self.native, URL)))
        market = dict(market_date='2026-12-21', previous_market_date='2026-12-18', official_vix=current,
                      VIX_current_and_completed={'current_completed': current})
        self.markets = self.receipt.parent/'markets.json'
        self.markets.write_text(json.dumps(market))
        d = copy.deepcopy(self.closes)
        d['asof'] = '2026-12-21'
        for row, day in zip(d['rows'], ['2026-12-17', '2026-12-18', d['asof']]):
            row[0] = day
        self.page['marketDivergence'] = d
        self.page['marketVix'] = gate.project_vix(raw, d)
        if not include_final:
            self.page['marketVix']['rows'][-1][1] = current['value']
            self.page['marketVix']['supplemental'] = dict(date=d['asof'], url=gate.VIX_SUPPLEMENT_URL,
                                                          sha256=current['source']['sha256'])
        return market

    def test_only_final_day_is_supplemented_and_prior_missing_row_stays_null(self):
        self.dual_fixture()
        info = gate.project_vix_file(self.native, self.page['marketDivergence'], self.root)
        self.assertEqual(info, self.page['marketVix'])
        self.assertEqual(info['rows'], [['2026-12-17', None], ['2026-12-18', 17.75], ['2026-12-21', 18.5]])
        self.assertEqual(gate.validate_vix(self.page), [])
        self.assertEqual(gate.verify_vix_source(self.page, self.root), [])
        for change in [dict(date='2026-12-18'), dict(url=URL), dict(private=True), dict(sha256='')]:
            other = copy.deepcopy(self.page)
            other['marketVix']['supplemental'].update(change)
            self.assertTrue(gate.validate_vix(other))
        self.page['marketVix']['rows'][0][1] = 18.5
        self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_existing_cboe_close_always_wins_and_cannot_be_relabelled(self):
        self.dual_fixture(include_final=True)
        self.assertEqual(gate.verify_vix_source(self.page, self.root), [])
        self.assertEqual(self.page['marketVix']['rows'][-1][1], 18.25)
        self.page['marketVix']['supplemental'] = dict(date='2026-12-21', url=gate.VIX_SUPPLEMENT_URL,
                                                       sha256='a'*64)
        self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_supplement_requires_both_matching_receipts_and_market_clock(self):
        for change in [lambda m: m.update(market_date='2026-12-22'),
                       lambda m: m['VIX_current_and_completed'].update(current_completed={}),
                       lambda m: m['official_vix'].update(asof_et='2026-12-21T16:14:01-05:00'),
                       lambda m: m['official_vix'].update(prior=17.74),
                       lambda m: m['official_vix']['source'].update(requested_url=URL),
                       lambda m: m['official_vix']['source'].update(http_status=403),
                       lambda m: m['official_vix']['source'].update(bytes=1),
                       lambda m: m['official_vix']['source'].update(evidence_file='other'),
                       lambda m: m['official_vix']['official_Cboe_CSV_current']['source'].update(sha256='a'*64)]:
            markets = self.dual_fixture()
            change(markets)
            self.markets.write_text(json.dumps(markets))
            self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_wrong_symbol_period_or_quote_rejected_even_with_matching_hash(self):
        for meta in [dict(symbol='^OTHER'), dict(regularMarketTime=1797887699),
                     dict(regularMarketPrice=18.7), dict(dataGranularity='1m')]:
            self.dual_fixture(metadata=meta)
            self.assertTrue(gate.verify_vix_source(self.page, self.root))
        self.dual_fixture(close=18.49)
        self.assertTrue(gate.verify_vix_source(self.page, self.root))
        self.dual_fixture()
        (self.native.parent/'yahoo-US-VIX.native').write_text('{}')
        self.assertTrue(gate.verify_vix_source(self.page, self.root))

    def test_missing_or_unqualified_supplement_leaves_null_without_borrowing_another_day(self):
        self.dual_fixture()
        (self.native.parent/'yahoo-US-VIX.native').unlink()
        info = gate.project_vix_file(self.native, self.page['marketDivergence'], self.root)
        self.assertNotIn('supplemental', info)
        self.assertEqual(info['rows'][-1], ['2026-12-21', None])
        self.assertEqual(gate.verify_vix_source(dict(self.page, marketVix=info), self.root), [])
        next_day = copy.deepcopy(self.page['marketDivergence'])
        next_day['asof'] = '2026-12-22'
        next_day['rows'].append([next_day['asof'], 1, 2, 3, 4])
        self.dual_fixture()
        info = gate.project_vix_file(self.native, next_day, self.root)
        self.assertNotIn('supplemental', info)
        self.assertEqual(info['rows'][-2:], [['2026-12-21', None], ['2026-12-22', None]])

    def test_different_completed_day_observes_new_york_summer_time(self):
        import datetime as dt

        def stamp(text):
            return int(dt.datetime.fromisoformat(text).timestamp())

        markets = self.dual_fixture()
        self.native.write_bytes(b'DATE,OPEN,HIGH,LOW,CLOSE\n07/10/2026,17,19,16,17.75\n')
        markets.update(market_date='2026-07-13', previous_market_date='2026-07-10')
        quote = markets['official_vix']
        quote.update(date_et='2026-07-13', asof_et='2026-07-13T16:15:00-04:00')
        official = quote['official_Cboe_CSV_current']
        official['latest_official_date'] = '07/10/2026'
        yahoo = self.native.parent/'yahoo-US-VIX.native'
        chart = json.loads(yahoo.read_bytes())
        result = chart['chart']['result'][0]
        opened = stamp('2026-07-13T03:00:00-04:00')
        ended = stamp(quote['asof_et'])
        result['timestamp'] = [stamp('2026-07-10T03:00:00-04:00'), opened]
        result['meta']['regularMarketTime'] = ended
        result['meta']['currentTradingPeriod']['regular'] = {'start': opened, 'end': ended}
        yahoo.write_text(json.dumps(chart))
        for f, receipt in [(yahoo, quote['source']), (self.native, official['source'])]:
            raw = f.read_bytes()
            receipt.update(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        self.markets.write_text(json.dumps(markets))
        prices = self.page['marketDivergence']
        prices['asof'] = markets['market_date']
        for row, d in zip(prices['rows'], ['2026-07-09', '2026-07-10', '2026-07-13']):
            row[0] = d
        info = gate.project_vix_file(self.native, prices, self.root)
        self.assertEqual(info['supplemental']['date'], markets['market_date'])
        self.assertEqual(info['rows'][-1], ['2026-07-13', 18.5])
        self.assertEqual(gate.verify_vix_source(dict(self.page, marketVix=info), self.root), [])
        quote['asof_et'] = '2026-07-13T15:15:00-05:00'  # Same instant, wrong ET offset.
        self.markets.write_text(json.dumps(markets))
        self.assertNotIn('supplemental', gate.project_vix_file(self.native, prices, self.root))
