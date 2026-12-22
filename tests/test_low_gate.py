import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location('gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class LowPriceTests(unittest.TestCase):
    def setUp(self):
        end = '2026-11-27'
        self.closes = dict(asof=end, source='Yahoo Finance · Nasdaq · Cboe',
                           symbols=['^GSPC', 'SMH', 'CRWV', 'ORCL'], providers=['CNNN', 'YY-Y'],
                           rows=[['2026-11-25', 100, 8, 20, 42], [end, 101, 9, None, 44]])
        self.lows = dict(asof=end, symbols=['SMH', 'CRWV', 'ORCL'], providers=['NNN', 'Y-Y'],
                         rows=[['2026-11-25', 7, 20, 40], [end, 7.5, None, 43]])

    def test_regular_lows_include_equality_and_explicit_gaps(self):
        self.assertEqual(gate.validate_market_lows(self.lows, self.closes), [])
        self.lows['rows'][0][1] = None
        self.lows['providers'][0] = '-NN'
        self.assertEqual(gate.validate_market_lows(self.lows, self.closes), [])

    def test_must_align_every_day_with_a_qualified_close(self):
        for mutation in [dict(asof='2026-11-25'), dict(symbols=['SMH'] * 3), dict(providers=['NNN']),
                         dict(rows=list(reversed(self.lows['rows']))), dict(raw=True)]:
            self.assertTrue(gate.validate_market_lows({**self.lows, **mutation}, self.closes))
        for wrong in [None, {}, {**self.closes, 'asof': '2026-11-30'}, {**self.closes, 'source': 'extra'}]:
            self.assertTrue(gate.validate_market_lows(self.lows, wrong))

    def test_provider_and_close_must_match_by_symbol(self):
        for codes in [['YYY', 'Y-Y'], ['-NN', 'Y-Y'], ['CNN', 'Y-Y'], ['NNN', 'YYY'], ['NNN', 'NNN']]:
            self.assertTrue(gate.validate_market_lows({**self.lows, 'providers': codes}, self.closes))
        self.lows['rows'][1][2] = 8
        self.lows['providers'][1] = 'YYY'
        self.assertTrue(gate.validate_market_lows(self.lows, self.closes))

    def test_bad_or_impossible_prices_are_rejected(self):
        for value in [None, '', '7', True, 0, -1, 8.01, float('inf'), float('nan')]:
            self.lows['rows'][0][1] = value
            self.assertTrue(gate.validate_market_lows(self.lows, self.closes))
