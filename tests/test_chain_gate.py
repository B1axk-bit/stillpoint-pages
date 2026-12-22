import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('gate', Path(__file__).resolve().parents[1]/'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ChainTest(unittest.TestCase):
    def setUp(self):
        stamp = '2026-09-09T16:01:02+08:00'
        previous = '2026-09-09T06:02:03+08:00'
        self.page = dict(mainline=dict(theme='美股 AI',review=dict(asof=stamp,review_complete=True)),
                         timeline=dict(entries=[dict(batch_slot='20260909-16',snap=stamp)]),
                         source_history=[dict(batch_slot='20260909-16',prior_verdict=dict(brief=dict(asof=previous)))])
        codes = [('orders','订单'),('deployment','部署'),('collections','回款'),('financing','融资')]
        url = 'https://www.sec.gov/Archives/edgar/data/123/xyz.htm'
        self.chain = dict(asof=stamp,previousAsOf=previous,items=[
            dict(id=k,label=v,subject='Company',title='概述',date='2026-08-14',updated=False,
                 evidence='依据',counter='反方',question='待核',
                 sources=[dict(label='原件',date='2026-08-14',url=url)]) for k,v in codes])

    def test_four_prior_and_updated_stages_do_not_modify_review(self):
        before = copy.deepcopy(self.page)
        self.chain['items'][1]['updated'] = True
        self.assertEqual(gate.validate_supply_chain(self.chain, self.page), [])
        self.assertEqual(before, self.page)

    def test_mixed_unreviewed_and_shifted_batches_fail(self):
        for field, value in [('review_complete',False), ('has_new_ledger_evidence', True), ('asof',self.chain['previousAsOf'])]:
            page = copy.deepcopy(self.page)
            page['mainline']['review'][field] = value
            self.assertTrue(gate.validate_supply_chain(self.chain, page))
        self.page['source_history'][0]['batch_slot'] = 'stale'
        self.assertTrue(gate.validate_supply_chain(self.chain, self.page))

    def test_missing_stage_and_private_or_incomplete_items_fail(self):
        for change in [dict(question=''),dict(counter=''),dict(sources=[]),dict(body='not for publication'),
                       dict(id='deployment'),dict(updated=1),dict(date='2027-01-01')]:
            item = copy.deepcopy(self.chain)
            item['items'][0].update(change)
            self.assertTrue(gate.validate_supply_chain(item, self.page))
        self.chain['items'].pop()
        self.assertTrue(gate.validate_supply_chain(self.chain, self.page))

    def test_invalid_dates_spoofed_urls_and_queries_fail(self):
        for url in ['https://www.sec.gov.malicious.invalid/Archives/edgar/data/a',
                    'https://www.sec.gov/Archives/edgar/data/abc?secret=abc',
                    'https://www.sec.gov@invalid.example/Archives/edgar/data/abc',
                    'javascript:alert(1)','file:///private/test','http://www.sec.gov/Archives/edgar/data/abc']:
            case = copy.deepcopy(self.chain)
            case['items'][1]['sources'][0]['url'] = url
            self.assertTrue(gate.validate_supply_chain(case, self.page))
        for day in ['2026-02-30','2026-09-10',None]:
            item = self.chain['items'][0]
            item['date'] = item['sources'][0]['date'] = day
            self.assertTrue(gate.validate_supply_chain(self.chain, self.page))
