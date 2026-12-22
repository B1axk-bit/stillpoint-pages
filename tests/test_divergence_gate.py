import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ClosingPrices(unittest.TestCase):
    def setUp(self):
        self.day = '2026-11-27'
        self.m = dict(asof=self.day, source='Yahoo Finance · Nasdaq · Cboe',
                      symbols=['^GSPC', 'SMH', 'CRWV', 'ORCL'], providers=['CNNN', 'YY-Y'],
                      rows=[['2026-11-25', 100, 8, 20, 42], [self.day, 101, 9, None, 44]])

    def test_holiday_and_explicit_missing_are_allowed(self):
        self.assertEqual(gate.validate_divergence(self.m, self.day), [])

    def test_wrong_window_or_provider(self):
        for values in [dict(asof='2026-11-28'), dict(symbols=['SMH'] * 4),
                       dict(providers=['YYY-', 'YYYY']), dict(providers=['CC', 'YY-Y']),
                       dict(source='other'), dict(raw=True)]:
            self.assertTrue(gate.validate_divergence({**self.m, **values}, self.day))

    def test_order_and_gaps(self):
        for date in [self.day, '2026-11-31', '2026-11-21', '2026-11-30']:
            self.m['rows'][0][0] = date
            self.assertTrue(gate.validate_divergence(self.m, self.day))

    def test_invalid_quotes(self):
        for value in [None, '', False, float('nan'), 0, -1]:
            self.m['rows'][0][1] = value
            self.assertTrue(gate.validate_divergence(self.m, self.day))
