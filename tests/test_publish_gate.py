import copy
import datetime as dt
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('gate', Path(__file__).resolve().parents[1] / 'scripts/check_publish_data.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class PublishGate(unittest.TestCase):
    def setUp(self):
        self.page = {'brand': {'meta': '正式更新'}, 'edition': {'label': '研究'},
                     'mainline': {'theme': '美股 AI', 'score': 75, 'cell': 'H1'},
                     'signals': {'derisk': {'tier': 2}, 'tally': {'lamps': {}}},
                     'kpis': [{'value': '+1'}, {'value': '+2'}, {'value': '18'}, {'value': '100'},
                              {'value': '80'}, {'value': '1,234', 'colorBy': 'netFlow'}]}
        self.latest = {'themes': [{'theme': '美股 AI', 'score': 75, 'cell': 'H1', 'derisk': {'tier': 2}}], 'lamps': []}
        self.snapshot = {'prices': [{'name': '纳斯达克综合', 'pct': 1}, {'name': 'VIX 波动率', 'price': 18}, {'name': '布伦特原油', 'price': 100}]}
        self.extra = {'feeds': {'crwv': {'pct': 2}, 'cme': {'year_end': {'probability': 80}}, 'kr': {'value': 1234}}}

    def errors(self):
        return gate.validate(self.page, self.latest, self.snapshot, self.extra)

    def test_consistent_sources(self):
        self.assertEqual(self.errors(), [])

    def test_reject_only_timestamp_update_with_stale_number(self):
        self.snapshot['prices'][0]['pct'] = 3
        self.assertTrue(any('关键数字1' in e for e in self.errors()))

    def test_reject_changed_score_or_action(self):
        self.page['mainline']['score'] = 85
        self.page['signals']['derisk']['tier'] = 1
        self.assertEqual(len(self.errors()), 2)

    def test_private_evidence_and_preview_cannot_be_published(self):
        self.page['mainline']['items'] = [{'buy_anchor': 123}]
        self.page['brand']['meta'] = '更新预览'
        self.assertEqual(len(self.errors()), 3)

    def test_missing_values_are_not_zero(self):
        self.page['kpis'][0]['value'] = '—'
        self.assertTrue(self.errors())
        self.assertIsNone(gate.number('—'))

    def test_header_chip_cannot_keep_an_old_preview_label(self):
        self.page['header'] = {'edition': '更新预览'}
        self.assertTrue(any('预览' in e for e in self.errors()))

    def test_public_net_flow_direction_contract(self):
        self.page['kpis'][5].pop('colorBy')
        self.assertTrue(any('净流量' in e for e in self.errors()))

    def test_separately_dated_company_quote_is_not_mixed_with_standalone(self):
        self.extra['feeds']['names'] = {'names': {'CRWV': {'pct': 3}}}
        self.assertTrue(any('关键数字2' in e for e in self.errors()))
        self.page['kpis'][1]['value'] = '+3'
        self.assertEqual(self.errors(), [])

    def continuous_quote(self):
        now = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).replace(microsecond=0)
        quote_at, retrieved = now - dt.timedelta(minutes=5), now - dt.timedelta(minutes=3)
        self.snapshot['retrieved_at'] = (now - dt.timedelta(hours=1)).strftime('%Y-%m-%d %H:%M')
        self.extra['feeds']['brent'] = dict(
            ok=True, source_kind='eastmoney_continuous_quote', feed_kind='eastmoney_continuous_quote',
            secid='112.B00Y', quote_kind='continuous_level', contract_month=None,
            value=97.62, unit='美元/桶', date=quote_at.date().isoformat(),
            quote_time=quote_at.isoformat(), retrieved_at=retrieved.isoformat(), pct=None, prev=None,
            source_response=dict(url='https://push2.eastmoney.com/api/qt/ulist.np/get?secids=112.B00Y', http_status=200,
                                 quote=dict(f12='B00Y', f13=112, f14='布伦特原油当月连续', f2=97.62, f124=int(quote_at.timestamp()))))
        self.page['kpis'][3]['value'] = '97.62'
        return self.extra['feeds']['brent']

    def test_later_verified_continuous_quote_supersedes_snapshot_without_mutating_it(self):
        self.continuous_quote()
        original = copy.deepcopy(self.snapshot)
        self.assertEqual(self.errors(), [])
        self.assertEqual(self.snapshot, original)

    def test_settlement_from_another_series_does_not_override_continuous_snapshot(self):
        self.extra['feeds']['brent'] = dict(ok=True, value=98.32, source='Yahoo BZ=F settlement')
        self.assertEqual(self.errors(), [])

    def test_continuous_override_rejects_wrong_instrument_or_request(self):
        for mutation in ('secid', 'raw', 'host'):
            with self.subTest(mutation=mutation):
                feed = self.continuous_quote()
                if mutation == 'secid': feed['secid'] = '102.CL00Y'
                if mutation == 'raw': feed['source_response']['quote']['f12'] = 'CL00Y'
                if mutation == 'host': feed['source_response']['url'] = 'https://example.com/api/qt/stock/get?secid=112.B00Y'
                self.assertTrue(any('布伦特补充报价' in x for x in self.errors()))

    def test_continuous_override_rejects_missing_or_changed_raw_quote(self):
        for mutation in ('missing', 'price', 'epoch', 'http'):
            with self.subTest(mutation=mutation):
                feed = self.continuous_quote()
                if mutation == 'missing': feed.pop('source_response')
                if mutation == 'price': feed['source_response']['quote']['f2'] = 99
                if mutation == 'epoch': feed['source_response']['quote']['f124'] += 1
                if mutation == 'http': feed['source_response']['http_status'] = 403
                self.assertTrue(any('布伦特补充报价' in x for x in self.errors()))

    def test_continuous_override_rejects_future_stale_or_unzoned_time(self):
        for mutation in ('future', 'stale', 'unzoned'):
            with self.subTest(mutation=mutation):
                feed = self.continuous_quote()
                if mutation == 'future': feed['quote_time'] = '2999-01-01T00:00:00+08:00'
                if mutation == 'stale': self.snapshot['retrieved_at'] = feed['retrieved_at']
                if mutation == 'unzoned': feed['quote_time'] = feed['quote_time'][:-6]
                self.assertTrue(any('布伦特补充报价' in x for x in self.errors()))

    def test_continuous_override_malformed_metadata_fails_without_crashing(self):
        for kind in ('response', 'quote', 'url'):
            with self.subTest(kind=kind):
                feed = self.continuous_quote()
                if kind == 'response': feed['source_response'] = 'invalid'
                if kind == 'quote': feed['source_response']['quote'] = []
                if kind == 'url': feed['source_response']['url'] = 123
                self.assertTrue(any('布伦特补充报价' in x for x in self.errors()))

    def test_continuous_override_rejects_joined_return_and_bad_price(self):
        for mutation in ('return', 'month', 'nan'):
            with self.subTest(mutation=mutation):
                feed = self.continuous_quote()
                if mutation == 'return': feed['pct'] = -1
                if mutation == 'month': feed['contract_month'] = '2026-12'
                if mutation == 'nan': feed['value'] = float('nan')
                self.assertTrue(any('布伦特补充报价' in x for x in self.errors()))

    def test_null_year_end_is_missing_and_does_not_crash(self):
        self.extra['feeds']['cme']['year_end'] = None
        self.assertTrue(any('缺合格读数' in e for e in self.errors()))
        self.page['kpis'][4]['value'] = '—'
        self.assertEqual(self.errors(), [])

    def test_nearest_meeting_requires_its_own_value_and_date(self):
        self.extra['feeds']['cme'].update(value=72, next_meeting='2026-12-09', year_end=None)
        self.page['kpis'][4].update(value='72', probabilityScope='nearest_meeting', meeting='2026-12-09')
        self.assertEqual(self.errors(), [])
        self.page['kpis'][4]['meeting'] = '2026-10-28'
        self.assertTrue(any('会议日期' in e for e in self.errors()))

    def test_nearest_probability_cannot_silently_fill_year_end(self):
        self.extra['feeds']['cme'].update(value=72, next_meeting='2026-12-09', year_end=None)
        self.page['kpis'][4]['value'] = '72'
        self.assertTrue(any('缺合格读数' in e for e in self.errors()))

    def test_new_public_review_cannot_leave_backend_on_previous_run(self):
        self.page['mainline']['review'] = dict(asof='2026-11-02', status='completed_conditional_H1', review_complete=True, summary='当前复检')
        self.latest['themes'][0]['research_review'] = dict(asof='2026-10-30', status='completed_conditional_H1', review_complete=True, summary='此前复检')
        self.assertTrue(any('复检日期或结论' in e for e in self.errors()))
        self.latest['themes'][0]['research_review'] = copy.deepcopy(self.page['mainline']['review'])
        self.assertEqual(self.errors(), [])

    def install_risk_control(self):
        control = dict(version='v1.4.0', evaluated_at='2026-11-06T14:30:00+08:00',
                       market_date='2026-11-05', status='active', minimum_tier=2,
                       next_review_at='2026-11-07T06:00:00+08:00',
                       reasons=[dict(id='theme', label='主题承接受损', tier=2, status='active',
                                     reason='融资约束与本主题价格承接受损并存',
                                     release_condition='取得对应缓解证据',
                                     next_review_at='2026-11-07T06:00:00+08:00')],
                       downgrade=dict(allowed=False, clear_periods=0, required_periods=2,
                                      blockers=['本主题承接受损尚未解除']))
        for dr in (self.page['signals']['derisk'], self.latest['themes'][0]['derisk']):
            dr.update(legacy=dict(tier=1, raw=1), control=copy.deepcopy(control))
        return self.page['signals']['derisk'], self.latest['themes'][0]['derisk']

    def test_risk_control_allows_public_summary_and_keeps_score_version_separate(self):
        self.install_risk_control()
        self.latest['version'] = 'v1.3.2'
        self.assertEqual(self.errors(), [])

    def test_risk_control_cannot_be_omitted_after_private_activation(self):
        public, private = self.install_risk_control()
        public.pop('control')
        self.assertTrue(any('风险衔接' in e for e in self.errors()))

    def test_risk_control_compares_version_dates_and_legacy_tier(self):
        for key, value in [('version', 'v1.3.2'), ('market_date', '2026-11-04'),
                           ('evaluated_at', '2026-11-06T09:23:00+08:00'),
                           ('next_review_at', '2026-11-09T06:00:00+08:00')]:
            with self.subTest(field=key):
                public, private = self.install_risk_control()
                public['control'][key] = value
                self.assertTrue(any('风险衔接' in e for e in self.errors()))
        public, private = self.install_risk_control()
        public['legacy']['tier'] = 0
        self.assertTrue(any('旧规则对照' in e for e in self.errors()))

    def test_risk_control_cannot_hide_unresolved_reasons_or_clear_periods(self):
        public, private = self.install_risk_control()
        public['control']['reasons'] = []
        public['control']['downgrade'].update(blockers=[], clear_periods=2, allowed=True)
        errors = self.errors()
        self.assertTrue(any('阻止降档' in e for e in errors))
        self.assertTrue(any('降档解除' in e for e in errors))
        self.assertTrue(any('风险约束' in e for e in errors))

    def test_risk_control_rejects_private_material_and_tier_below_floor(self):
        public, private = self.install_risk_control()
        public['control']['reasons'][0]['source_path'] = 'analysis/evidence/private.json'
        self.assertTrue(any('白名单' in e or '私有路径' in e for e in self.errors()))
        public, private = self.install_risk_control()
        public['control']['minimum_tier'] = private['control']['minimum_tier'] = 3
        self.assertTrue(any('最低风险约束' in e for e in self.errors()))

    def test_risk_control_malformed_rows_do_not_crash_gate(self):
        for rows in (1, {}, ['broken']):
            public, private = self.install_risk_control()
            public['control']['reasons'] = rows
            self.assertTrue(self.errors())

    def flow(self, count=20):
        dates, day = [], dt.date(2026, 9, 14)
        while len(dates) < count:
            if day.weekday() < 5:
                dates.append(day.isoformat())
            day += dt.timedelta(days=1)
        history = [dict(date=day, main_net_yi=i - 10,
                        super_large_net_yi=(i - 10) / 2, large_net_yi=(i - 10) / 2,
                        medium_net_yi=-(i - 10) / 2, small_net_yi=-(i - 10) / 2,
                        main_net_pct=(i - 10) / 100) for i, day in enumerate(dates)]
        last = history[-1]
        return dict(value=last['main_net_yi'], date=last['date'], unit='亿元',
                    scope_id='eastmoney_sh_sz', source_kind=gate.FLOW_KIND, feed_kind=gate.FLOW_KIND,
                    status='ok', source='东方财富沪深市场资金流',
                    source_url='https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get',
                    retrieved_at='2026-10-12T16:12:00+08:00', history=history,
                    sum5_yi=sum(x['main_net_yi'] for x in history[-5:]) if count >= 5 else None,
                    sum20_yi=sum(x['main_net_yi'] for x in history[-20:]) if count >= 20 else None,
                    sum5_count=min(5, count), sum20_count=min(20, count),
                    current=dict(date=last['date'], unit='亿元', inflow_yi=20 + last['main_net_yi'],
                                 outflow_yi=20, net_yi=last['main_net_yi'],
                                 observed_at=last['date'] + 'T16:00:00+08:00'))

    def install_flow(self, count=20):
        flow = self.flow(count)
        self.extra['feeds']['ashare_capital_flow'] = flow
        self.page['ashare'] = {'capitalFlow': copy.deepcopy(flow)}
        return flow, self.page['ashare']['capitalFlow']

    def test_capital_flow_full_public_projection_passes(self):
        self.install_flow()
        self.assertEqual(self.errors(), [])

    def install_daily_gross(self):
        source, public = self.install_flow()
        source.update(ok=True, source_url=gate.FLOW_URL)
        quote = source['current']
        quote.update(turnover_yi=80, post_close=True, identities=[
            dict(code='000001', name='上证指数', observed_at=source['date'] + 'T15:59:57+08:00'),
            dict(code='399001', name='深证成指', observed_at=quote['observed_at'])])
        public.update(copy.deepcopy(source), completedGross=copy.deepcopy(quote))
        return source, public

    def test_daily_gross_keeps_both_exchange_clocks_and_source_values(self):
        source, public = self.install_daily_gross()
        self.assertEqual(self.errors(), [])
        for changes in (dict(inflow_yi=30, outflow_yi=21), dict(unit='元'), dict(post_close=False),
                        dict(date='2026-10-08'), dict(identities=None), dict(turnover_yi=79)):
            with self.subTest(changes=changes):
                public['completedGross'] = dict(source['current'], **changes)
                self.assertTrue(self.errors())
        public['completedGross'] = None
        self.assertTrue(self.errors())

    def test_daily_gross_rejects_bad_exchange_identity_and_intraday_even_if_feed_matches(self):
        for changes in (dict(code='399001', name='深证成指'), dict(name='其他指数'),
                        dict(observed_at='2026-10-09T14:59:59+08:00'),
                        dict(observed_at='2026-10-09T16:00:01+08:00'),
                        dict(observed_at='2026-10-09T15:59:57')):
            with self.subTest(changes=changes):
                source, public = self.install_daily_gross()
                source['current']['identities'][0].update(changes)
                public['current'] = public['completedGross'] = copy.deepcopy(source['current'])
                self.assertTrue(self.errors())

    def test_daily_gross_cannot_be_self_certified_by_an_old_page(self):
        source, public = self.install_daily_gross()
        archive = copy.deepcopy(source)
        for item in (source, public):
            item.update(status='partial', current=None)
        public['last_qualified_current'] = copy.deepcopy(public['completedGross'])
        self.assertTrue(self.errors())
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp, 'snapshots')
            folder.mkdir()
            path = folder / 'extra_20261009_1601.json'
            row = dict(retrieved_at='2026-10-09 16:01', feeds=dict(ashare_capital_flow=archive))
            path.write_text(json.dumps(row))
            self.assertEqual(gate.validate_capital_flow(public, source, data_root=tmp), [])
            archive['current']['turnover_yi'] += 1
            path.write_text(json.dumps(row))
            self.assertTrue(gate.validate_capital_flow(public, source, data_root=tmp))
        public['completedGross'] = None
        self.assertEqual(self.errors(), [])

    def test_daily_gross_replay_must_match_the_signed_off_feed_and_source_checks(self):
        source, public = self.install_daily_gross()
        feed = copy.deepcopy(source)
        for item in (source, public):
            item.update(status='partial', current=None)
        public['last_qualified_current'] = copy.deepcopy(public['completedGross'])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp, 'analysis/evidence', feed['date'] + '-afternoon-review')
            folder.mkdir(parents=True)

            def save(name, data):
                raw = json.dumps(data).encode()
                (folder / name).write_bytes(raw)
                return hashlib.sha256(raw).hexdigest()

            feed['source_responses'] = {k: dict(url=gate.FLOW_URL, http_status=200,
                                               retrieved_at=feed['retrieved_at'], sha256='a' * 64)
                                        for k in ('current', 'history')}
            native = dict(current_gross=feed['current'], history=feed['history'], current_gross_native_qualified=True,
                          history_current_native_qualified=True,
                          actual_native_reads={'flow-' + k: v for k, v in feed['source_responses'].items()})
            proof = dict(selected_feed_only='ashare_capital_flow', original_gate_issues=[],
                         proposal_sha256=save('flow-current-proposed-feed.json', feed),
                         native_proof_sha256=save('public-native-flow-breadth-qualification.json', native))
            receipt = dict(selected_field='ashare_capital_flow', replay_qualification=proof,
                           replay_proof_sha256=save('flow-current-proposed-qualification.json', proof))
            provenance = dict(supplement_receipt=receipt, qualified_supplement_gross_current=feed['current'],
                              last_qualified_gross_actual_clock=feed['current']['observed_at'])
            save('public-flow-provenance-qualification.json', provenance)
            self.assertEqual(gate.validate_capital_flow(public, source, data_root=tmp), [])
            save('public-flow-provenance-qualification.json', dict(provenance, last_qualified_gross_actual_clock=None))
            self.assertTrue(gate.validate_capital_flow(public, source, data_root=tmp))
            save('public-flow-provenance-qualification.json', provenance)
            save('flow-current-proposed-feed.json', dict(feed, source='substituted'))
            self.assertTrue(gate.validate_capital_flow(public, source, data_root=tmp))

    def install_inventory(self, carried=False):
        observed = '2026-10-09T16:00:00+08:00'
        checked = '2026-10-12T13:00:00+08:00' if carried else observed
        status = 'carried' if carried else 'available'
        source = dict(ok=True, status='ok', partial=False, value=110005, unit='套',
                      feed_kind='beijing_lianjia_live_inventory', source_kind='platform_live_inventory',
                      source='北京链家当前二手房在售总数', source_url=gate.LIANJIA, provenance='platform_live_inventory',
                      scope='北京链家站当前在售二手房', date_basis='retrieval_time_live_inventory',
                      date=observed[:10], snapshot_date=observed[:10], observation_date=None,
                      observed_at=observed, retrieved_at=observed,
                      source_response=dict(url=gate.LIANJIA, final_url=gate.LIANJIA, http_status=200,
                                           retrieved_at=observed, server_date='Fri, 09 Oct 2026 07:59:59 GMT',
                                           sha256='a' * 64))
        feed = dict(ok=False, status='failed', error_code='captcha_required', retrieved_at=checked,
                    source_url=gate.LIANJIA, last_verified=source) if carried else source
        self.extra['feeds']['beijing_listings'] = feed
        check = dict(checkedAt=checked, observedAt=observed, status=status, value=110005,
                     unit='套', sourceUrl=gate.LIANJIA, errorCode=feed.get('error_code'))
        gauge = dict(name='北京二手房挂牌量', cur=11.0005, curLabel='11.0005', unit='万套',
                     asof=observed, sourceCheck=check)
        self.page['china'] = dict(gauges=[{}, {}, gauge])
        self.page['fresh'] = dict(items=[dict(n=gauge['name'], q='#cn-gauges > .gg', i=2, d=observed,
                                             k='day', old=carried, age=int(carried))])
        self.page['dataHealth'] = dict(items=[dict(id='beijing_listings', status=status,
                                                  date=observed, source_url=gate.LIANJIA)])
        return feed, gauge

    def test_targeted_collection_cannot_drop_new_receipts_or_change_source_status(self):
        for case in ('inventory', 'gross', 'status', 'attempt', 'provisional'):
            with self.subTest(case=case):
                self.extra['collection_scope'] = 'market-pair-only'
                _, gauge = self.install_inventory(True)
                source, flow = self.install_daily_gross()
                item = dict(id='ashare_capital_flow', date=source['date'], status=source['status'],
                            source_url=source['source_url'])
                self.page['dataHealth']['items'].append(item)
                self.assertEqual(self.errors(), [])
                if case == 'inventory':
                    del gauge['sourceCheck']
                elif case == 'gross':
                    del flow['completedGross']
                elif case == 'status':
                    item['status'] = 'failed'
                elif case == 'attempt':
                    flow['attempted_at'] = '2026-10-12T16:12:00+08:00'
                else:
                    flow['provisional'] = [dict(date='2026-10-12')]
                self.assertTrue(self.errors())

    def test_inventory_success_and_captcha_keep_their_respective_clocks(self):
        self.install_inventory()
        self.assertEqual(self.errors(), [])
        feed, gauge = self.install_inventory(True)
        self.assertEqual(self.errors(), [])
        gauge['asof'] = feed['retrieved_at']
        self.assertTrue(self.errors())
        del gauge['sourceCheck']  # The pre-receipt format stays readable.
        self.assertEqual(self.errors(), [])

    def test_inventory_failed_attempt_must_not_become_a_new_observation(self):
        for key, value in (('observedAt', '2026-10-12T13:00:00+08:00'), ('checkedAt', None),
                           ('status', 'available'), ('errorCode', 'transport_error'), ('unit', '万套')):
            with self.subTest(field=key):
                feed, gauge = self.install_inventory(True)
                gauge['sourceCheck'][key] = value
                self.assertTrue(self.errors())
        feed, gauge = self.install_inventory(True)
        del feed['last_verified']
        self.assertTrue(self.errors())

    def test_inventory_rejects_modified_values_identity_and_stale_http_receipts(self):
        for level, changes in (('gauge', dict(cur=110005)), ('gauge', dict(curLabel='11.0006')),
                               ('source', dict(value=110005.0)), ('source', dict(scope='其他地区')),
                               ('source', dict(observation_date='2026-10-09')), ('source', dict(status='failed')),
                               ('response', dict(final_url='https://example.org/')),
                               ('response', dict(server_date='Fri, 09 Oct 2026 07:59:00 GMT')),
                               ('response', dict(http_status=403)), ('response', dict(sha256='invalid'))):
            with self.subTest(level=level, changes=changes):
                feed, gauge = self.install_inventory()
                dict(gauge=gauge, source=feed, response=feed['source_response'])[level].update(changes)
                self.assertTrue(self.errors())

    def test_inventory_freshness_and_health_use_original_observation(self):
        for key, changes in (('fresh', dict(old=False)), ('fresh', dict(d='2026-10-12')),
                             ('dataHealth', dict(date='2026-10-12')), ('dataHealth', dict(status='available'))):
            with self.subTest(changes=changes):
                self.install_inventory(True)
                self.page[key]['items'][0].update(changes)
                self.assertTrue(self.errors())

    def test_inventory_original_must_match_immutable_archive_when_publishing(self):
        feed, gauge = self.install_inventory(True)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp, 'snapshots')
            folder.mkdir()
            row = dict(retrieved_at='2026-10-09 15:56', feeds=dict(beijing_listings=feed['last_verified']))
            (folder / 'extra_20261009_1556.json').write_text(json.dumps(row))
            self.assertEqual(gate.validate_inventory(self.page, feed, data_root=tmp), [])
            feed['last_verified']['source_response']['sha256'] = '0' * 64
            self.assertTrue(gate.validate_inventory(self.page, feed, data_root=tmp))

    def test_capital_flow_available_source_cannot_be_omitted(self):
        self.extra['feeds']['ashare_capital_flow'] = self.flow()
        self.assertTrue(any('页面未展示' in e for e in self.errors()))

    def test_independent_listing_must_match_the_receipt_and_the_final_review(self):
        feed, _ = self.install_inventory(True)
        row = feed['last_verified']
        with tempfile.TemporaryDirectory() as directory:
            d = Path(directory,'analysis/evidence/2026-10-09-afternoon-review/source-recovery')
            d.mkdir(parents=True)
            raw=json.dumps(dict(kind="beijing",ok=True,started_at="2026-10-09T15:59:57+08:00",
                                retrieved_at=row["observed_at"],value=row)).encode()
            (d/"public-beijing.json").write_bytes(raw)
            review = dict(phase="final_explicit_HTTP_recheck", verified_at="2026-10-09T16:10:00+08:00",
                          inventory_current=dict(row,recovery=dict(kind="late_independent_public_inventory_increment",
                              independent_receipt_sha256=hashlib.sha256(raw).hexdigest(),applied_at="2026-10-09T16:05:00+08:00")))
            self.assertTrue(gate.validate_inventory(self.page,feed,data_root=directory))
            final=d/"final-recovery.json"
            final.write_text(json.dumps(review))
            self.assertEqual(gate.validate_inventory(self.page,feed,data_root=directory),[])
            (d/"public-beijing.json").write_bytes(raw+b" ")
            self.assertTrue(gate.validate_inventory(self.page,feed,data_root=directory))
            (d/"public-beijing.json").write_bytes(raw)
            review["verified_at"]="2026-10-13T10:00:00+08:00"
            final.write_text(json.dumps(review))
            self.assertTrue(gate.validate_inventory(self.page,feed,data_root=directory))

    def test_private_receipts_and_unsubstantiated_backup_not_exposed(self):
        for key in ('backup','fallback_route','quote_attempt','fallback_net','fallback_attempt','source_responses'):
            source, public = self.install_daily_gross()
            public[key] = {}
            self.assertTrue(gate.validate_capital_flow(public,source))

    def mobile(self):
        import base64
        from urllib.parse import urlencode
        source, public = self.install_daily_gross()
        stamp=source["retrieved_at"]
        legs={}
        for k,secid,name,amount,idx in [('sh','1.000001','上证指数',3,0), ('sz','0.399001','深证成指',6,1)]:
            fields='f57,f58,f135,f136,f137,f138,f139,f140,f141,f142,f143,f144,f145,f146,f147,f148,f149,f86,f48,f43'
            url="https://emdatah5.eastmoney.com/dc/ZJLX/getZJLXData?"+urlencode(dict(secid=secid,fields=fields,ut=""))
            observed=source["current"]["identities"][idx]["observed_at"]
            body=json.dumps(dict(rc=0,data=dict(f43=3500+idx,f57=secid[2:],f58=name,
                f86=int(dt.datetime.fromisoformat(observed).timestamp()),f137=amount*10**8))).encode()
            legs[k]=dict(url=url,http_status=200,retrieved_at=stamp,body_b64=base64.b64encode(body).decode(),
                         sha256=hashlib.sha256(body).hexdigest(),bytes=len(body))
            for feed in [source,public]:
                feed["history"][-1][k+"_close"]=3500+idx
                feed["carried"]=False
        source["quote_attempt"]=dict(status="ok",attempted_at=stamp,retrieved_at=stamp,quotes=legs)
        source["fallback_route"]=dict(date=source["date"],checkedAt=stamp,quoteUrl=gate.H5_QUOTES,
                                    dailyUrl=gate.FLOW_URL,overlap=None,shNetYi=3,szNetYi=6)
        public["backup"]=copy.deepcopy(source["fallback_route"])
        return source,public

    def test_match_both_quote_snapshots_without_publishing_them(self):
        source,public=self.mobile()
        self.assertEqual(gate.validate_capital_flow(public,source),[])
        for key,value in (('url','https://example.org/'),('http_status',302),('sha256','0'*64),('bytes',1)):
            altered=copy.deepcopy(source)
            altered["quote_attempt"]["quotes"]["sz"][key]=value
            self.assertTrue(gate.validate_capital_flow(public,altered))

    def test_unqualified_mobile_receipts_or_markets_cannot_pass(self):
        for key,value in (("shNetYi",4),("quoteUrl","https://example.org/"),("date","2026-10-11"),("overlap",5)):
            source,public=self.mobile()
            public["backup"][key]=source["fallback_route"][key]=value
            self.assertTrue(gate.validate_capital_flow(public,source))
        source,public=self.mobile()
        source["quote_attempt"]["quotes"].pop("sh")
        self.assertTrue(gate.validate_capital_flow(public,source))

    def test_capital_flow_page_without_formal_source_rejected(self):
        self.page['ashare'] = {'capitalFlow': self.flow()}
        self.assertTrue(any('正式采集来源' in e for e in self.errors()))

    def test_capital_flow_missing_current_gross_is_legal_partial(self):
        source, public = self.install_flow()
        for data in (source, public):
            data.update(status='partial', current=None)
        self.assertEqual(self.errors(), [])
        public['current'] = dict(date=public['date'], unit='亿元', inflow_yi=0, outflow_yi=0, net_yi=0)
        self.assertTrue(any('补造毛额' in e for e in self.errors()))

    def installed_carry(self):
        source, public = self.install_flow()
        for data in (source, public):
            data.update(status='carried', carried=True, source_url=gate.FLOW_URL, history_complete=True,
                        last_successful_retrieved_at=data['retrieved_at'],
                        retrieved_at='2026-11-02T16:00:00+08:00', attempted_at='2026-11-02T16:00:00+08:00')
            q = data['current']
            q.update(turnover_yi=500, post_close=True, identities=[
                dict(code='000001', name='上证指数', observed_at=q['observed_at']),
                dict(code='399001', name='深证成指', observed_at=q['observed_at'])])
        return source, public

    def test_capital_flow_carried_old_day_is_not_relabelled_as_retrieval_day(self):
        source, public = self.installed_carry()
        self.assertEqual(self.errors(), [])
        public['date'] = '2026-11-02'
        self.assertTrue(any('日期' in e or 'date' in e for e in self.errors()))

    def test_carried_flow_requires_original_clock_and_close_pair(self):
        for mutation in ('old_clock', 'missing', 'code', 'early', 'provider'):
            source, public = self.installed_carry()
            for data in (source, public):
                if mutation == 'old_clock':
                    data['last_successful_retrieved_at'] = data['date'] + 'T15:05:00+08:00'
                elif mutation == 'missing':
                    del data['last_successful_retrieved_at']
                elif mutation == 'code':
                    data['current']['identities'][1]['code'] = '399106'
                elif mutation == 'early':
                    data['current']['identities'][1]['observed_at'] = data['date'] + 'T14:59:59+08:00'
                else:
                    data['source_url'] = 'https://example.invalid/'
            self.assertTrue(any('沿用数据' in e for e in self.errors()), mutation)

    def test_carried_flow_binds_dated_archive_not_another_retry(self):
        source, public = self.installed_carry()
        original = dict(source, ok=True, status='ok', carried=False,
                        retrieved_at=source['last_successful_retrieved_at'])
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root, 'snapshots', 'extra_20261012_1611.json')
            archive.parent.mkdir()
            def issues():
                return gate.validate_capital_flow(public, source, data_root=root)
            self.assertTrue(issues())
            for snap, accepted in ((original, True), (dict(original, status='carried'), False),
                                   (dict(original, value=999), False), (dict(original, current=None), False)):
                archive.write_text(json.dumps(dict(retrieved_at='2026-10-12 16:11',
                                                   feeds=dict(ashare_capital_flow=snap))))
                self.assertEqual(issues() == [], accepted)

    def test_capital_flow_unit_scope_and_provenance_are_not_interchangeable(self):
        for key, value in [('unit', '元'), ('scope_id', 'wind_all_a'),
                           ('source_kind', 'wind'), ('feed_kind', 'wind'),
                           ('source_url', 'https://t.wind.com.cn/api/quote'),
                           ('source_url', 'https://eastmoney.com.example.com/flow')]:
            with self.subTest(field=key, value=value):
                self.install_flow()
                self.page['ashare']['capitalFlow'][key] = value
                self.assertTrue(self.errors())

    def test_capital_flow_gross_is_same_day_and_reconciles_to_net(self):
        for field, value in [('date', '2026-10-08'), ('net_yi', 200),
                             ('inflow_yi', -1), ('outflow_yi', float('inf')),
                             ('unit', '元'), ('observed_at', '2026-10-08T16:00:00+08:00')]:
            with self.subTest(field=field):
                source, public = self.install_flow()
                public['current'][field] = value
                self.assertTrue(self.errors())

    def test_capital_flow_five_and_twenty_day_sums_are_recomputed(self):
        for key in ('sum5_yi', 'sum20_yi'):
            with self.subTest(key=key):
                source, public = self.install_flow()
                source[key] += 1
                public[key] += 1
                self.assertTrue(any('累计' in e for e in self.errors()))

    def test_capital_flow_short_windows_do_not_become_zero(self):
        source, public = self.install_flow(count=3)
        self.assertEqual(self.errors(), [])
        public['sum5_yi'] = 0
        self.assertTrue(any('缺值' in e for e in self.errors()))

    def test_capital_flow_known_history_gap_does_not_fill_window_with_surviving_rows(self):
        source, public = self.install_flow()
        for data in (source, public):
            data.update(status='partial', history_complete=False, history_errors=['历史第8行数据无效已隔离'],
                        sum5_yi=None, sum20_yi=None, sum5_count=0, sum20_count=0,
                        sum5_reason='历史有缺口，不拼接剩余行', sum20_reason='历史有缺口，不拼接剩余行')
        self.assertEqual(self.errors(), [])
        for data in (source, public):
            data['sum5_yi'] = sum(r['main_net_yi'] for r in data['history'][-5:])
            data['sum5_count'] = 5
        self.assertTrue(any('累计' in e or '缺值' in e for e in self.errors()))

    def test_capital_flow_history_errors_cannot_claim_complete_window(self):
        source, public = self.install_flow()
        for data in (source, public):
            data.update(history_complete=True, history_errors=['一行无效'])
        self.assertTrue(any('已知历史缺口' in e for e in self.errors()))

    def test_capital_flow_current_error_does_not_remove_valid_historical_sums(self):
        source, public = self.install_flow()
        for data in (source, public):
            data.update(status='partial', current=None, history_complete=True,
                        history_errors=[], errors=['当前毛额读取失败'])
        self.assertEqual(self.errors(), [])

    def test_capital_flow_real_zero_is_valid_and_still_requires_projection(self):
        source, public = self.install_flow(count=11)
        self.assertEqual(source['value'], 0)
        self.assertEqual(self.errors(), [])
        self.page.pop('ashare')
        self.assertTrue(any('页面未展示' in e for e in self.errors()))

    def test_capital_flow_nonfinite_source_and_public_values_are_rejected(self):
        for value in (float('nan'), float('inf'), '—', True, '10%'):
            with self.subTest(value=value):
                source, public = self.install_flow()
                source['value'] = public['value'] = value
                self.assertTrue(self.errors())

    def test_capital_flow_future_or_duplicate_history_days_are_rejected(self):
        source, public = self.install_flow()
        public['history'][-1]['date'] = '2099-01-02'
        self.assertTrue(any('未来' in e for e in self.errors()))
        source, public = self.install_flow()
        public['history'][1]['date'] = public['history'][0]['date']
        self.assertTrue(any('重复' in e for e in self.errors()))

    def test_capital_flow_same_day_future_quote_time_is_rejected(self):
        source = self.flow()
        source['retrieved_at'] = '2026-10-09T15:00:00+08:00'
        clock = dt.datetime(2026, 10, 9, 15, 30, tzinfo=dt.timezone(dt.timedelta(hours=8)))
        issues = gate.validate_capital_flow(source, copy.deepcopy(source), now=clock)
        self.assertTrue(any('来源时间在未来' in e for e in issues))

    def test_capital_flow_history_is_not_replaced_by_a_different_window(self):
        source, public = self.install_flow()
        public['history'][0]['main_net_yi'] += 1
        self.assertTrue(self.errors())
        source, public = self.install_flow()
        public['history'] = public['history'][1:]
        self.assertTrue(any('窗口' in e for e in self.errors()))

    def test_capital_flow_null_category_is_not_filled_with_zero(self):
        source, public = self.install_flow()
        source['history'][0]['medium_net_yi'] = None
        public['history'][0]['medium_net_yi'] = None
        self.assertEqual(self.errors(), [])
        public['history'][0]['medium_net_yi'] = 0
        self.assertTrue(any('缺值' in e for e in self.errors()))

    def test_capital_flow_malformed_history_does_not_crash_gate(self):
        for malformed in ({}, ['bad row'], [dict(date=['bad'], main_net_yi=0)]):
            with self.subTest(history=malformed):
                source, public = self.install_flow()
                public['history'] = malformed
                self.assertTrue(self.errors())

    def test_capital_flow_failed_empty_source_is_legal_without_display(self):
        source = self.flow()
        source.update(status='failed', value=None, date=None, history=[], current=None,
                      sum5_yi=None, sum20_yi=None, sum5_count=0, sum20_count=0)
        self.extra['feeds']['ashare_capital_flow'] = source
        self.assertEqual(self.errors(), [])
        source['value'], source['date'] = 0, '2026-10-09'
        self.assertTrue(self.errors())


if __name__ == '__main__':
    unittest.main()
