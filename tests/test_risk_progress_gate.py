import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ProgressGate(unittest.TestCase):
    def setUp(self):
        self.review = dict(asof='2026-02-05T08:00:00+08:00', review_complete=True)
        day = '2026-02-04'
        self.row = dict(id='theme_structure', tier=1, market_date=day, clear_dates=['2026-02-04'],
                        trigger_market_date='2026-01-14', lowered_market_date='2026-02-03',
                        trigger_reason='private', source_path='analysis/evidence/example')
        self.control = dict(market_date=day, evaluated_at='2026-02-05T08:01:00+08:00',
                            evidence_asof=self.review['asof'], review_valid=True,
                            downgrade=dict(required_periods=2), reasons=[self.row])
        self.theme = dict(research_review=self.review, derisk=dict(control=self.control))
        self.latest = dict(run_at='edition', lamps=[dict(n='①', valid=2)])
        self.signals = dict(tally=dict(asof='edition', lamps={'①': dict(valid=2)}),
                            riskProgress=gate.project_risk_progress(self.theme))
        self.mainline = dict(review=copy.deepcopy(self.review))

    def issues(self):
        return gate.validate_risk_progress(self.signals, self.mainline, self.theme, self.latest)

    def test_dated_fields_only_and_legacy_fallback(self):
        self.assertFalse(self.issues())
        progress = self.signals.pop('riskProgress')
        self.assertEqual(set(progress), {'marketDate', 'evaluatedAt', 'reviewedAt', 'dates'})
        self.assertEqual(progress['dates'], {'theme_structure': dict(triggeredOn='2026-01-14',
                         loweredOn='2026-02-03', confirmedOn=['2026-02-04'])})
        self.assertFalse(self.issues())
        self.signals['riskProgress'] = None
        self.assertTrue(self.issues())

    def test_no_undated_tampered_or_unapproved_values(self):
        dates = self.signals['riskProgress']['dates']['theme_structure']
        for key, val in [('triggeredOn', None), ('loweredOn', '2026-01-20'),
                         ('confirmedOn', []), ('private', 'raw')]:
            old = dates.copy()
            dates[key] = val
            self.assertTrue(self.issues(), key)
            dates.clear()
            dates.update(old)

    def test_invalid_inputs_are_not_silently_converted_to_zero(self):
        for bad in [None, True, '2026-02-04', ['2026-02-04']*2, ['2026-02-05'],
                    ['2026-02-03'], ['2026-01-15'], ['2026-02-32'], ['private']]:
            self.row['clear_dates'] = bad
            self.assertTrue(self.issues(), bad)
        self.row['clear_dates'] = ['2026-02-04']
        self.control['reasons'].append(self.row.copy())
        self.assertTrue(self.issues())

    def test_require_current_review_and_tally(self):
        for obj, key, val in [(self.review, 'has_new_ledger_evidence', True),
                              (self.mainline['review'], 'review_complete', False),
                              (self.control, 'review_valid', False),
                              (self.control, 'evaluated_at', '2026-02-05T10:00:00+08:00'),
                              (self.signals['tally'], 'asof', 'earlier'),
                              (self.latest['lamps'][0], 'valid', 0)]:
            old = obj.get(key)
            obj[key] = val
            self.assertTrue(self.issues(), key)
            obj[key] = old
