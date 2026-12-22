#!/usr/bin/env python3
"""Read-only consistency gate before publishing public Stillpoint data."""
import argparse
import importlib.util
import base64
import gzip
import io
import zlib
import datetime as dt
from email.utils import parsedate_to_datetime
import hashlib
import json
import math
from pathlib import Path
import re
import urllib.parse


def number(value):
    try:
        value = float(str(value).replace(',', '').replace('−', '-').replace('%', ''))
        return value if math.isfinite(value) else None
    except (TypeError, ValueError):
        return None


FLOW_KIND = 'eastmoney_market_capital_flow'
FLOW_SCOPE = 'eastmoney_sh_sz'
FLOW_HISTORY_FIELDS = ('main_net_yi', 'super_large_net_yi', 'large_net_yi',
                       'medium_net_yi', 'small_net_yi', 'main_net_pct')


def flow_number(value):
    """Money fields are normalized values, never percentages or display dashes."""
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(str(value).replace(',', '').replace('−', '-'))
        return result if math.isfinite(result) else None
    except (TypeError, ValueError):
        return None


BJ = dt.timezone(dt.timedelta(hours=8))
LIANJIA = 'https://bj.lianjia.com/ershoufang/'
FLOW_URL = 'https://data.eastmoney.com/zjlx/dpzjlx.html'


def _bjt(stamp):
    value = dt.datetime.fromisoformat(stamp.replace('Z', '+00:00'))
    if value.utcoffset() is None:
        raise ValueError('时点缺少时区')
    return value.astimezone(BJ)


def _snapshot_rows(root, stamp, key, cutoff):
    """Read immutable rows from the source day, including checks crossing midnight."""
    for day in (stamp.date(), stamp.date() - dt.timedelta(days=1)):
        for path in Path(root, 'snapshots').glob(f'extra_{day:%Y%m%d}_????.json'):
            try:
                start = dt.datetime.strptime(path.stem, 'extra_%Y%m%d_%H%M').replace(tzinfo=BJ)
                snap = json.loads(path.read_bytes())
                if start <= cutoff and snap['retrieved_at'] == start.strftime('%Y-%m-%d %H:%M'):
                    yield snap['feeds'][key]
            except (OSError, ValueError, TypeError, KeyError):
                continue


H5_DAILY = "https://emdatah5.eastmoney.com/dc/zjlx/history"
H5_QUOTES = "https://emdatah5.eastmoney.com/dc/zjlx/"


def _recovery_inventory(root, success, checked):
    """A separately reviewed public observation requires both the receipt and its signed-off digest."""
    for folder in Path(root, 'analysis', 'evidence').glob(success['date'] + '-*-review/source-recovery'):
        try:
            receipt = folder / 'public-beijing.json'
            final = folder / 'final-recovery.json'
            if any(p.is_symlink() for p in (folder.parent, folder, receipt, final)):
                continue
            raw = receipt.read_bytes()
            probe = json.loads(raw)
            review = json.loads(final.read_bytes())
            approved = review['inventory_current']
            proof = approved['recovery']
            started, read, applied, verified = map(_bjt, (
                probe['started_at'], probe['retrieved_at'], proof['applied_at'], review['verified_at']))
            if (probe['kind'] == 'beijing' and probe['ok'] is True
                    and review['phase'] == 'final_explicit_HTTP_recheck'
                    and proof['kind'] == 'late_independent_public_inventory_increment'
                    and proof['independent_receipt_sha256'] == hashlib.sha256(raw).hexdigest()
                    and probe['value'] == success == {k:v for k,v in approved.items() if k not in ('name', 'recovery')}
                    and probe['retrieved_at'] == success['observed_at']
                    and started <= read <= applied <= verified <= checked and (read-started).total_seconds() <= 12):
                return True
        except (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError):
            continue
    return False


def _backup_fields(public, source, clock, root):
    """Check the public allowlist and bind the selection to a dated private observation.

    The collector independently replays both daily and both quote responses.
    Private HTTP receipts and the evidence chain never belong on the site.
    """
    selected = source.get('fallback_route')
    if any(k in public for k in ('quote_attempt', 'fallback_attempt', 'fallback_net', 'fallback_route',
                                  'source_responses', 'attempt_source_responses')):
        return False
    if selected is None:
        return 'backup' not in public and (source.get('quote_attempt') or {}).get('status') != 'ok'
    try:
        if not isinstance(selected, dict) or set(selected) != {
                'quoteUrl','dailyUrl','overlap','date','checkedAt','shNetYi','szNetYi'}:
            return False
        if public.get('backup') != selected or source['status'] != 'ok' or source.get('carried') is not False:
            return False
        if public['current'] != source['current'] or public.get('completedGross') != source['current']:
            return False
        if not _complete_quote(public['current'], public, clock):
            return False
        if not (selected['date'] == source['date'] == public['history'][-1]['date']
                and selected['checkedAt'] == source['retrieved_at'] == public['retrieved_at']
                and selected['quoteUrl'] == H5_QUOTES and selected['dailyUrl'] in (FLOW_URL, H5_DAILY)
                and all(type(selected[k]) in (float,int) and math.isfinite(selected[k]) for k in ('shNetYi','szNetYi'))
                and math.isclose(selected['shNetYi'] + selected['szNetYi'], source['value'], rel_tol=1e-6, abs_tol=.0001)):
            return False
        # Keep the two percentage conventions apart, including zero vs missing.
        if selected['dailyUrl'] == H5_DAILY:
            if type(selected['overlap']) is not int or selected['overlap'] != 20:
                return False
        elif selected['overlap'] is not None:
            return False
        if public['history'][-1] != source['history'][-1] or public['current']['date'] != selected['date']:
            return False
        attempt = source['quote_attempt']
        at = _bjt(selected['checkedAt'])
        if (attempt['status'] != 'ok' or _bjt(attempt['retrieved_at']) != at
                or not _bjt(attempt['attempted_at']) <= at <= clock):
            return False
        if root is not None and source not in _snapshot_rows(root, at,'ashare_capital_flow',at):
            return False
        for key, secid, name in [('sh','1.000001','上证指数'),('sz','0.399001','深证成指')]:
            item = attempt['quotes'][key]
            query = urllib.parse.urlencode(dict(secid=secid,
                fields='f57,f58,f135,f136,f137,f138,f139,f140,f141,f142,f143,f144,f145,f146,f147,f148,f149,f86,f48,f43',ut=''))
            if (item['url'] != 'https://emdatah5.eastmoney.com/dc/ZJLX/getZJLXData?' + query
                    or item['http_status'] != 200 or not _bjt(attempt['attempted_at']) <= _bjt(item['retrieved_at']) <= at
                    or len(item['body_b64']) > 10924):
                return False
            raw = base64.b64decode(item['body_b64'], validate=True)
            if item['bytes'] != len(raw) or item['sha256'] != hashlib.sha256(raw).hexdigest():
                return False
            if raw.startswith(b'\x1f\x8b'):
                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as z:
                    raw = z.read(8193)
            if len(raw) > 8192:
                return False
            quote = json.loads(raw)['data']
            actual = dt.datetime.fromtimestamp(quote['f86'], BJ)
            if (quote['f57'] != secid[2:] or quote['f58'] != name
                    or not any(i['code'] == quote['f57'] and _bjt(i['observed_at']) == actual for i in public['current']['identities'])
                    or quote['f137']/1e8 != selected[key+'NetYi'] or quote['f43'] != public['history'][-1][key+'_close']):
                return False
        return True
    except (KeyError, TypeError, AttributeError, IndexError, ValueError, OverflowError, OSError, EOFError, zlib.error):
        return False


def validate_inventory(page, feed, now=None, *, data_root=None):
    """Inventory is a live count. An unsuccessful check has its own, later clock."""
    china = page.get('china') or {}
    gauges = china.get('gauges', []) if isinstance(china, dict) else []
    if not isinstance(gauges, list):
        return ['北京挂牌量：仪表结构错误']
    marked = [g for g in gauges if isinstance(g, dict) and 'sourceCheck' in g]
    if not marked:
        return []  # Historical editions predate the explicit inventory receipt.
    try:
        gauge, = marked
        check = gauge['sourceCheck']
        clock = now or dt.datetime.now(BJ)
        carried = feed['ok'] is False
        success = feed['last_verified'] if carried else feed
        response = success['source_response']
        value, observed = success['value'], success['observed_at']
        read, checked = _bjt(observed), _bjt(feed['retrieved_at'])
        served = parsedate_to_datetime(response['server_date'])
        if not (success['ok'] is True and success['status'] == 'ok' and success['partial'] is False
                and not any(success.get(k) for k in ('carried', 'stale', 'error'))
                and success['feed_kind'] == 'beijing_lianjia_live_inventory'
                and success['source_kind'] == success['provenance'] == 'platform_live_inventory'
                and success['source'] == '北京链家当前二手房在售总数'
                and success['scope'] == '北京链家站当前在售二手房' and success['unit'] == '套'
                and type(value) is int and 1000 <= value <= 1_000_000
                and success['date_basis'] == 'retrieval_time_live_inventory'
                and success['observation_date'] is None
                and success['date'] == success['snapshot_date'] == read.date().isoformat()
                and feed['source_url'] == success['source_url'] == response['url'] == response['final_url'] == LIANJIA
                and response['http_status'] == 200 and re.fullmatch('[0-9a-f]{64}', response['sha256'])
                and observed == success['retrieved_at'] == response['retrieved_at']
                and served.utcoffset() is not None and served.astimezone(BJ).date() == read.date()
                and 0 <= (read - served).total_seconds() <= 12 and read <= checked <= clock):
            return ['北京挂牌量：原件身份、平台库存口径、单位或实际读取时点不合格']
        error = feed.get('error_code')
        if carried and not (feed['status'] == 'failed' and read < checked
                            and feed.get('value') is None and feed.get('date') is None
                            and error in ('captcha_required', 'login_required', 'unexpected_redirect',
                                          'http_error', 'transport_error', 'invalid_response', 'inventory_unverified')):
            return ['北京挂牌量：失败原因或上次有效库存的时点不符']
        if (carried and data_root is not None and success not in _snapshot_rows(data_root, read, 'beijing_listings', read)
                and not _recovery_inventory(data_root, success, checked)):
            return ['北京挂牌量：上次有效值未匹配带日期的原快照']
        status = 'carried' if carried else 'available'
        if not (check == dict(checkedAt=feed['retrieved_at'], observedAt=observed, status=status,
                              value=value, unit='套', sourceUrl=LIANJIA, errorCode=error if carried else None)
                and type(check['value']) is int and gauges[2] is gauge and '北京二手房挂牌量' in gauge['name']
                and gauge['asof'] == observed and gauge['unit'] == '万套'
                and type(gauge['cur']) in (float, int) and gauge['cur'] == value / 10000
                and gauge['curLabel'] == f'{value / 10000:.4f}'):
            return ['北京挂牌量：页面读数、检查时间、套数换算或来源状态不符']
        health, = (r for r in page['dataHealth']['items'] if r.get('id') == 'beijing_listings')
        fresh, = (r for r in page['fresh']['items'] if r.get('n') == '北京二手房挂牌量')
        if not (health['date'] == fresh['d'] == observed and health['status'] == status
                and health['source_url'] == LIANJIA and fresh['old'] is carried
                and fresh['q'] == '#cn-gauges > .gg' and fresh['i'] == 2
                and fresh['k'] == 'day' and type(fresh['age']) is int
                and 0 <= fresh['age'] <= (checked.date() - read.date()).days):
            return ['北京挂牌量：来源明细或时效标记与实际库存日期不一致']
    except (KeyError, AttributeError, IndexError, TypeError, ValueError, OverflowError):
        return ['北京挂牌量：缺少唯一、完整的合格读数与检查回执']
    return []


def _complete_quote(quote, feed, clock):
    """Only the two named exchange quotes after their close can back a daily gross."""
    try:
        def money(k):
            v = quote[k]
            if type(v) not in (float, int) or not math.isfinite(v):
                raise ValueError('金额无效')
            return v

        incoming, outgoing, net = money('inflow_yi'), money('outflow_yi'), money('net_yi')
        markets = quote['identities']
        stamps = [_bjt(m['observed_at']) for m in markets]
        return (feed['source_url'] == FLOW_URL and feed['scope_id'] == FLOW_SCOPE
                and feed['source_kind'] == feed['feed_kind'] == FLOW_KIND
                and quote['unit'] == feed['unit'] == '亿元' and quote['date'] == feed['date']
                and quote['post_close'] is True and len(markets) == 2
                and {(m['code'], m['name']) for m in markets} == {('000001', '上证指数'), ('399001', '深证成指')}
                and all(t.date().isoformat() == feed['date'] and t.time() >= dt.time(15) for t in stamps)
                and max(stamps) == _bjt(quote['observed_at']) <= _bjt(feed['retrieved_at']) <= clock
                and 0 <= min(incoming, outgoing) <= max(incoming, outgoing) <= money('turnover_yi')
                and math.isclose(incoming - outgoing, net, rel_tol=1e-6, abs_tol=0.0001)
                and math.isclose(net, feed['value'], rel_tol=1e-6, abs_tol=0.0001))
    except (KeyError, TypeError, ValueError, OverflowError, AttributeError):
        return False


def _supplement_flow(path):
    """Bind a maintained replay to the approved projection and its native-source checks."""
    raw = path.read_bytes()
    feed = json.loads(raw)
    provenance = json.loads((path.parent / 'public-flow-provenance-qualification.json').read_bytes())
    receipt = provenance['supplement_receipt']
    replay = (path.parent / 'flow-current-proposed-qualification.json').read_bytes()
    proof = json.loads(replay)
    evidence = (path.parent / 'public-native-flow-breadth-qualification.json').read_bytes()
    native = json.loads(evidence)
    if (receipt['selected_field'] == proof['selected_feed_only'] == 'ashare_capital_flow'
            and receipt['replay_qualification'] == proof and proof['original_gate_issues'] == []
            and receipt['replay_proof_sha256'] == hashlib.sha256(replay).hexdigest()
            and proof['proposal_sha256'] == hashlib.sha256(raw).hexdigest()
            and proof['native_proof_sha256'] == hashlib.sha256(evidence).hexdigest()
            and provenance['qualified_supplement_gross_current'] == native['current_gross'] == feed['current']
            and provenance['last_qualified_gross_actual_clock'] == feed['current']['observed_at']
            and native['current_gross_native_qualified'] is True and native['history_current_native_qualified'] is True
            and native['history'] == feed['history']
            and all(feed['source_responses'][key][k] == native['actual_native_reads']['flow-' + key][k]
                    for key in ('history', 'current') for k in ('sha256', 'url', 'http_status', 'retrieved_at'))):
        return feed
    raise ValueError('补充毛额与核验原件不匹配')


def _archived_gross(root, quote, clock):
    """Do not accept the page's own last_qualified_current as independent evidence."""
    if root is None:
        return False
    def candidates():
        stamp = _bjt(quote['observed_at'])
        yield from _snapshot_rows(root, stamp, 'ashare_capital_flow', clock)
        for path in Path(root, 'analysis/evidence').glob(f'{stamp.date()}-*/flow-current-proposed-feed.json'):
            try:
                yield _supplement_flow(path)
            except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
                continue

    for feed in candidates():
        try:
            if (feed['current'] == quote and feed['ok'] is True and feed['status'] in ('ok', 'partial')
                    and feed['history'][-1]['date'] == feed['date']
                    and feed['history'][-1]['main_net_yi'] == feed['value']
                    and _complete_quote(quote, feed, clock)):
                return True
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
            continue
    return False


def _verified_carry(public, source, clock, root):
    """Only a direct, dated success can back a carried Shanghai/Shenzhen series."""
    try:
        read = _bjt(source['last_successful_retrieved_at'])
        checked = _bjt(source['retrieved_at'])
        if not (source['source_url'] == FLOW_URL and source['carried'] is True
                and read <= checked <= clock and source['attempted_at'] == source['retrieved_at']
                and read >= _bjt(source['date'] + 'T15:00:00+08:00')):
            return False
        if any(public.get(k) != source[k] for k in
               ('last_successful_retrieved_at', 'retrieved_at', 'attempted_at', 'carried', 'current')):
            return False
        current = source['current']
        if current is not None and (not _complete_quote(current, source, clock)
                                    or _bjt(current['observed_at']) > read):
            return False
        if root is None:
            return True
        keys = ('source_url', 'source_kind', 'feed_kind', 'scope_id', 'unit', 'date',
                'value', 'history', 'current', 'history_complete', 'sum5_yi', 'sum20_yi')
        return any(isinstance(original, dict) and original.get('ok') is True
                   and original.get('status') in ('ok', 'partial') and original.get('carried') is False
                   and original.get('retrieved_at') == source['last_successful_retrieved_at']
                   and all(original.get(k) == source[k] for k in keys)
                   for original in _snapshot_rows(root, read, 'ashare_capital_flow', read))
    except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
        return False


def validate_capital_flow(public, source, now=None, *, data_root=None):
    """Check the optional public flow projection without changing investment rules."""
    issues = []
    zone = dt.timezone(dt.timedelta(hours=8))
    clock = now or dt.datetime.now(zone)
    if clock.tzinfo is None:
        clock = clock.replace(tzinfo=zone)
    clock, today = clock.astimezone(zone), clock.astimezone(zone).date()

    def fail(message):
        issues.append('沪深资金流：' + message)

    def day(value):
        if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            return None
        try:
            result = dt.date.fromisoformat(value)
        except ValueError:
            return None
        return result if result <= today else None

    def timestamp(value):
        if not isinstance(value, str):
            return None
        try:
            result = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        except ValueError:
            return None
        return (result if result.tzinfo else result.replace(tzinfo=zone)).astimezone(zone)

    def same_amount(actual, expected, label):
        a, b = flow_number(actual), flow_number(expected)
        if expected is None:
            if actual is not None:
                fail(label + '缺值被填成数值或占位字符串')
        elif b is None or a is None or abs(a - b) > 0.011:
            fail(label + '与正式来源不一致或不是有限值')

    def usable(data):
        if not isinstance(data, dict):
            return False
        history = data.get('history')
        return flow_number(data.get('value')) is not None or (
            isinstance(history, list) and any(isinstance(r, dict) and
            flow_number(r.get('main_net_yi')) is not None for r in history))

    if source is None and public is None:
        return issues  # Existing fixtures and pre-feature archives stay compatible.
    if not isinstance(source, dict):
        if public is not None:
            fail('页面没有对应的正式采集来源')
        return issues

    def check_contract(data, label):
        if data.get('unit') != '亿元':
            fail(label + '单位必须为亿元')
        if data.get('scope_id') != FLOW_SCOPE:
            fail(label + '范围必须为东财沪深口径，不能冒充全A')
        if data.get('source_kind') != FLOW_KIND or data.get('feed_kind') != FLOW_KIND:
            fail(label + '来源身份不是独立公开东财资金流')
        url = data.get('source_url')
        try:
            parsed = urllib.parse.urlsplit(url) if isinstance(url, str) else None
            host = parsed.hostname if parsed else None
        except ValueError:
            host, parsed = None, None
        if not host or parsed.scheme not in ('https', 'http') or not (
                host == 'eastmoney.com' or host.endswith('.eastmoney.com')):
            fail(label + '缺公开东财来源地址或误用了私有来源')
        if data.get('status') not in ('ok', 'partial', 'carried', 'failed'):
            fail(label + '来源状态不明')
        if data.get('status') == 'failed' and usable(data):
            fail(label + '失败状态仍含读数，应隔离或保留旧日并标carried')
        if data.get('retrieved_at') is not None:
            retrieved = timestamp(data['retrieved_at'])
            if retrieved is None or retrieved > clock:
                fail(label + '读取时间非法或在未来')
        for key in ('value', 'sum5_yi', 'sum20_yi'):
            if data.get(key) is not None and flow_number(data[key]) is None:
                fail(label + key + '不是有限金额')
        if usable(data) and day(data.get('date')) is None:
            fail(label + '实际观测日期缺失、非法或在未来')
        history = data.get('history')
        if history is None:
            history = []
        if not isinstance(history, list):
            fail(label + '历史必须为数组')
            return []
        if usable(data) and not history:
            fail(label + '已有净额但缺对应历史交易日')
        complete = data.get('history_complete', True)
        history_errors = data.get('history_errors')
        if history_errors is None:
            history_errors = []
        if (not isinstance(complete, bool) or not isinstance(history_errors, list) or
                any(not isinstance(x, str) or not x.strip() for x in history_errors)):
            fail(label + '历史完整性标记无效')
            complete, history_errors = False, []
        if history_errors and complete:
            fail(label + '已知历史缺口却标成完整窗口')
        if not complete and usable(data) and not history_errors:
            fail(label + '历史不完整却缺少具体隔离原因')
        dates, nets = [], []
        for row in history:
            if not isinstance(row, dict):
                fail(label + '历史行结构无效')
                continue
            stamp = row.get('date')
            if day(stamp) is None:
                fail(label + '历史含缺失、非法或未来日期')
            dates.append(stamp)
            net = flow_number(row.get('main_net_yi'))
            if net is None:
                fail(label + '历史净额缺失或非有限值')
            nets.append(net)
            for key in FLOW_HISTORY_FIELDS[1:]:
                if row.get(key) is not None and flow_number(row[key]) is None:
                    fail(label + '历史' + key + '不是有限值')
        if dates and (any(not isinstance(x, str) for x in dates) or len(set(dates)) != len(dates)
                      or dates != sorted(dates)):
            fail(label + '历史交易日重复或未按日期递增')
        if history and isinstance(history[-1], dict):
            if data.get('date') != history[-1].get('date'):
                fail(label + '最新日期与历史末项不一致')
            same_amount(data.get('value'), history[-1].get('main_net_yi'), label + '最新净额')
        for window in (5, 20):
            key = 'sum%d_yi' % window
            expected = sum(nets[-window:]) if complete and len(nets) >= window and all(x is not None for x in nets[-window:]) else None
            same_amount(data.get(key), expected, label + '%d日累计' % window)
            count = data.get('sum%d_count' % window)
            expected_count = min(window, len(history)) if complete else 0
            if count is not None and count != expected_count:
                fail(label + '%d日累计窗口数错误' % window)
            reason = data.get('sum%d_reason' % window)
            if not complete and usable(data) and (count != 0 or not isinstance(reason, str) or not reason.strip()):
                fail(label + '%d日历史缺口未隔离累计或未说明原因' % window)
        current = data.get('current')
        if current is not None:
            if not isinstance(current, dict):
                fail(label + '当日买卖金额结构无效')
            else:
                if current.get('date') != data.get('date') or day(current.get('date')) is None:
                    fail(label + '当日买卖金额日期与净额错配')
                if current.get('unit') != '亿元':
                    fail(label + '当日买卖金额单位错误')
                incoming, outgoing, net = (flow_number(current.get(k)) for k in ('inflow_yi', 'outflow_yi', 'net_yi'))
                if None in (incoming, outgoing, net) or incoming < 0 or outgoing < 0:
                    fail(label + '当日买卖金额缺失、非有限或毛额为负')
                else:
                    same_amount(incoming - outgoing, net, label + '买卖差额')
                    same_amount(net, data.get('value'), label + '当日净额')
                observed = current.get('observed_at')
                observed_time = timestamp(observed)
                if observed_time is None or observed_time.date() != day(current.get('date')):
                    fail(label + '买卖金额来源时点与实际日期错配')
                elif observed_time > clock:
                    fail(label + '买卖金额来源时间在未来')
        return history

    source_history = check_contract(source, '来源')
    if public is None:
        if usable(source):
            fail('正式来源已有可用值，但页面未展示')
        return issues
    if not isinstance(public, dict):
        fail('页面板块结构无效')
        return issues
    if source.get('status') == 'carried' and not _verified_carry(public, source, clock, data_root):
        fail('沿用数据未匹配同源、同日、同一读取时点的合格快照')
    if not _backup_fields(public, source, clock, data_root):
        fail('备用身份、时点、两市金额或原始凭证不一致')
    public_history = check_contract(public, '页面')
    for key in ('date', 'unit', 'scope_id', 'source_kind', 'feed_kind', 'status', 'source_url'):
        if public.get(key) != source.get(key):
            fail('页面' + key + '未与正式来源一致')
    for key in ('sum5_count', 'sum20_count'):
        if key in source and public.get(key) != source[key]:
            fail('页面' + key + '与来源不一致')
    for key in ('history_complete', 'history_errors', 'sum5_reason', 'sum20_reason'):
        if key in source and public.get(key) != source[key]:
            fail('页面' + key + '未保留历史缺口资格')
    for key in ('value', 'sum5_yi', 'sum20_yi'):
        same_amount(public.get(key), source.get(key), '页面' + key)
    if len(public_history) != len(source_history):
        fail('页面历史窗口与正式来源不一致')
    for actual, expected in zip(public_history, source_history):
        if not isinstance(actual, dict) or not isinstance(expected, dict):
            continue
        if actual.get('date') != expected.get('date'):
            fail('页面历史日期被替换或错位')
        for key in FLOW_HISTORY_FIELDS:
            same_amount(actual.get(key), expected.get(key), '页面历史' + key)
    a, b = public.get('current'), source.get('current')
    if b is None:
        if a is not None:
            fail('来源缺当日买卖毛额，页面却补造毛额')
    elif not isinstance(a, dict):
        fail('来源已有当日买卖毛额，页面漏展示')
    elif isinstance(b, dict):
        for key in ('date', 'unit', 'observed_at'):
            if a.get(key) != b.get(key):
                fail('页面当日买卖' + key + '与来源不一致')
        for key in ('inflow_yi', 'outflow_yi', 'net_yi'):
            same_amount(a.get(key), b.get(key), '页面当日' + key)
    if 'completedGross' in public:
        gross = public['completedGross']
        if any(public.get(key) != source.get(key) for key in
               ('attempted_at', 'last_successful_retrieved_at', 'provisional', 'carried')):
            fail('最近成功时间、尝试时点或盘中状态不一致')
        if public.get('retrieved_at') != source.get('retrieved_at'):
            fail('页面与正式来源的读取时间不一致')
        if b is not None and _complete_quote(b, source, clock):
            if gross != b or not _complete_quote(gross, public, clock):
                fail('未保留本次合格收盘毛额及两市原始时点')
        elif gross is not None:
            if (gross != public.get('last_qualified_current') or not _complete_quote(gross, source, clock)
                    or not _complete_quote(gross, public, clock)
                    or not _archived_gross(data_root, gross, _bjt(source['retrieved_at']))):
                fail('历史毛额缺少同源、同日、两市收盘且净额相符的已核原件')
    return issues


def validate_risk_control(public_derisk, private_derisk):
    """Compare the public summary with the calculated controls, never infer a tier."""
    issues = []
    public_derisk = public_derisk if isinstance(public_derisk, dict) else {}
    private_derisk = private_derisk if isinstance(private_derisk, dict) else {}
    public, expected = public_derisk.get('control'), private_derisk.get('control')
    if not public and not expected:
        return issues  # Historical pages and fixtures predate risk controls.
    if not isinstance(public, dict) or not isinstance(expected, dict):
        return ['风险衔接元数据缺失或与私有计算不匹配']
    scalar_fields = ('version', 'evaluated_at', 'market_date', 'status', 'minimum_tier',
                     'next_review_at', 'previous_tier', 'proposed_tier', 'market', 'evidence_asof')
    for field in scalar_fields:
        if public.get(field) != expected.get(field):
            issues.append('风险衔接' + field + '未与本轮计算一致')
    legacy, expected_legacy = public_derisk.get('legacy'), private_derisk.get('legacy')
    if not isinstance(legacy, dict) or not isinstance(expected_legacy, dict):
        issues.append('风险档缺少旧规则对照')
    elif any(legacy.get(k) != expected_legacy.get(k) for k in ('tier', 'raw')):
        issues.append('旧规则对照档位未与本轮计算一致')
    tier, floor = public_derisk.get('tier'), public.get('minimum_tier')
    if type(tier) is not int or type(floor) is not int or not 0 <= floor <= tier <= 3:
        issues.append('当前风险档或最低风险约束不合规')
    release, expected_release = public.get('downgrade'), expected.get('downgrade')
    if not isinstance(release, dict) or not isinstance(expected_release, dict):
        issues.append('风险档缺少降档解除状态')
    else:
        for field in ('allowed', 'clear_periods', 'required_periods'):
            if release.get(field) != expected_release.get(field):
                issues.append('降档解除' + field + '未与本轮计算一致')
        if expected_release.get('blockers') and not release.get('blockers'):
            issues.append('页面遗漏当前阻止降档的依据')
    rows, expected_rows = public.get('reasons'), expected.get('reasons')
    if not isinstance(rows, list) or not isinstance(expected_rows, list):
        issues.append('风险约束依据必须为数组')
    elif (len(rows) != len(expected_rows) or
          any(not isinstance(row, dict) or not isinstance(source, dict) or
              any(row.get(k) != source.get(k) for k in ('id', 'tier', 'status', 'next_review_at'))
              for row, source in zip(rows, expected_rows))):
        issues.append('风险约束档位、状态或复检日未同步')
    control_allowed = set(scalar_fields) | {'reasons', 'downgrade', 'active'}
    reason_allowed = {'id', 'label', 'tier', 'status', 'reason', 'release_condition', 'next_review_at'}
    release_allowed = {'allowed', 'blockers', 'clear_periods', 'required_periods'}
    safe_rows = rows if isinstance(rows, list) else []
    if (set(public) - control_allowed or
            any(isinstance(row, dict) and set(row) - reason_allowed for row in safe_rows) or
            isinstance(release, dict) and set(release) - release_allowed):
        issues.append('公开风险摘要包含白名单外字段')
    encoded = json.dumps(public, ensure_ascii=False)
    if any(marker in encoded for marker in ('/Users/', 'analysis/evidence/', 'confidence/ledger',
                                            'wind_responses', 'buy_anchor', 'holdings', 'shares')):
        issues.append('公开风险摘要包含私有路径或原始材料')
    return issues


def project_risk_progress(theme):
    """Copy only the dated progress already supplied by each original control."""
    review = theme['research_review']
    control = theme['derisk']['control']
    market_date = control['market_date']
    evaluated, reviewed = control['evaluated_at'], control['evidence_asof']
    periods = control['downgrade']['required_periods']

    def day(value):
        return (isinstance(value, str) and dt.date.fromisoformat(value).isoformat() == value
                and value <= market_date)

    def stamp(value):
        if not isinstance(value, str) or not re.fullmatch(
                r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})', value):
            raise ValueError('invalid progress clock')
        return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))

    if (not day(market_date) or control['review_valid'] is not True
            or review['review_complete'] is not True or review.get('has_new_ledger_evidence')
            or reviewed != review['asof'] or stamp(reviewed) > stamp(evaluated)
            or type(periods) is not int or periods <= 0):
        raise ValueError('unverified progress')
    dates = {}
    for row in control['reasons']:
        key = row['id']
        clear = row['clear_dates']
        triggered, lowered = row['trigger_market_date'], row['lowered_market_date']
        if (key not in ('legacy', 'own', 'market', 'theme_structure', 'multi_lamp_pressure')
                or key in dates or row['market_date'] != market_date
                or any(d is not None and not day(d) for d in (triggered, lowered))
                or not isinstance(clear, list) or len(clear) > periods
                or not all(day(d) for d in clear) or clear != sorted(set(clear))
                or any(d <= prior for d in clear for prior in (triggered, lowered) if prior)):
            raise ValueError('invalid control dates')
        dates[key] = {'triggeredOn': triggered, 'loweredOn': lowered, 'confirmedOn': list(clear)}
    if not dates:
        raise ValueError('missing progress')
    return {'marketDate': market_date, 'evaluatedAt': evaluated, 'reviewedAt': reviewed, 'dates': dates}


def validate_risk_progress(signals, mainline, theme, latest):
    if 'riskProgress' not in signals:
        return []  # The original summary also serves historical or unverified editions.
    try:
        expected = project_risk_progress(theme)
        review = mainline['review']
        tally = signals['tally']
        if (signals['riskProgress'] != expected or review.get('review_complete') is not True
                or review.get('has_new_ledger_evidence') or review['asof'] != expected['reviewedAt']
                or tally['asof'] != latest['run_at']
                or set(tally['lamps']) != {lamp['n'] for lamp in latest['lamps']}
                or any(tally['lamps'][lamp['n']]['valid'] != lamp['valid']
                       or type(tally['lamps'][lamp['n']]['valid']) is bool for lamp in latest['lamps'])):
            return ['风险解除进度、复检或票数与原输出不符']
    except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
        return ['风险解除进度缺少合格的复检、日期或票数依据']
    return []


def validate_politics_review(public, expected):
    """US political observations are optional research metadata, never tier inputs."""
    if not public and not expected:
        return []
    if not isinstance(public, dict) or not isinstance(expected, dict):
        return ['美国政治观察前后台缺失或未同步']
    issues = []
    top = {'schema_version', 'mode', 'scope', 'status', 'evaluated_at', 'reviewed_at',
           'next_review_at', 'summary', 'observations', 'coverage', 'limits'}
    fields = {'title', 'fact', 'category', 'stage', 'kind', 'policy_date', 'effective_at', 'authority',
              'execution_constraints', 'affected_themes', 'expected_path', 'realized_path',
              'implementation_assessment', 'conditional_impact', 'market_expectation',
              'counterargument', 'next_evidence', 'change_conditions', 'sources'}
    source_fields = {'title', 'url', 'published_at', 'checked_at', 'status'}
    if public.get('mode') != 'research_only' or public.get('scope') != 'US':
        issues.append('美国政治观察须保持美国研究模式')
    if set(public) - top:
        issues.append('公开政治观察包含白名单外字段')
    rows = public.get('observations')
    if not isinstance(rows, list) or len(rows) > 3:
        issues.append('政治观察须为最多三项研究段落')
    else:
        for row in rows:
            if not isinstance(row, dict) or set(row) - fields:
                issues.append('政治观察正文含白名单外字段')
                continue
            sources = row.get('sources')
            if not isinstance(sources, list):
                issues.append('政治观察来源须为数组')
                continue
            for source in sources:
                if (not isinstance(source, dict) or set(source) - source_fields
                        or not str(source.get('url', '')).startswith('https://')):
                    issues.append('政治观察来源不合规')
    encoded = json.dumps(public, ensure_ascii=False)
    if any(x in encoded for x in ['/Users/', 'analysis/evidence/', 'confidence/ledger', 'holdings', 'buy_anchor', 'wind_responses']):
        issues.append('公开政治观察包含私有路径或材料')
    if any(public.get(k) != expected.get(k) for k in top):
        issues.append('美国政治观察日期、状态或研究内容未同步')
    return issues



def brent_expected(snapshot, feeds, now=None):
    """Accept a later qualified continuous quote without rewriting its snapshot."""
    original = next((x for x in snapshot.get('prices', [])
                     if x.get('name') == '布伦特原油'), {})
    fallback = original.get('price')
    feed = feeds.get('brent') or {}
    if not isinstance(feed, dict):
        return fallback, ['布伦特补充报价格式无效']
    if feed.get('source_kind') != 'eastmoney_continuous_quote':
        return fallback, []  # A differently identified settlement is not this quote.
    failures = []
    def require(ok, message):
        if not ok:
            failures.append('布伦特补充报价：' + message)
    require(feed.get('ok') is True and feed.get('feed_kind') == 'eastmoney_continuous_quote', '状态或来源分类不合格')
    require(feed.get('secid') == '112.B00Y' and feed.get('quote_kind') == 'continuous_level'
            and feed.get('contract_month') is None and feed.get('unit') == '美元/桶', '合约身份或单位不符')
    value = flow_number(feed.get('value'))
    require(value is not None and value > 0, '价格不是正有限数')
    require(feed.get('pct') is None and feed.get('prev') is None, '月份未知不能拼接涨幅或前价')
    response = feed.get('source_response') or {}
    if not isinstance(response, dict):
        response = {}
    raw_url = response.get('url')
    parsed = urllib.parse.urlparse(raw_url if isinstance(raw_url, str) else '')
    query = urllib.parse.parse_qs(parsed.query)
    ids = ','.join(query.get('secids', []) + query.get('secid', [])).split(',')
    require(parsed.scheme == 'https' and (parsed.hostname or '').endswith('.eastmoney.com')
            and parsed.path in ('/api/qt/ulist.np/get', '/api/qt/ulist/get', '/api/qt/stock/get')
            and '112.B00Y' in ids and response.get('http_status') == 200, '实际请求身份或回执不符')
    quote = response.get('quote') or {}
    if not isinstance(quote, dict):
        quote = {}
    require(quote.get('f12') == 'B00Y' and str(quote.get('f13')) == '112'
            and '布伦特' in str(quote.get('f14', '')), '原生证券身份不符')
    raw_value = flow_number(quote.get('f2'))
    require(value is not None and raw_value is not None and abs(value - raw_value) < 0.000001, '价格与原生回执不符')
    zone = dt.timezone(dt.timedelta(hours=8))
    clock = now or dt.datetime.now(zone)
    if clock.tzinfo is None:
        clock = clock.replace(tzinfo=zone)
    def stamp(raw, allow_naive=False):
        try:
            result = dt.datetime.fromisoformat(str(raw).replace('Z', '+00:00'))
            if result.tzinfo is None:
                if not allow_naive:
                    return None
                result = result.replace(tzinfo=zone)
            return result.astimezone(zone)
        except (ValueError, TypeError):
            return None
    at, retrieved = stamp(feed.get('quote_time')), stamp(feed.get('retrieved_at'))
    baseline = stamp(snapshot.get('retrieved_at'), allow_naive=True)
    require(at is not None and retrieved is not None and baseline is not None
            and baseline < at <= retrieved <= clock, '报价/读取时点无效、未来或不晚于原快照')
    require(at is not None and feed.get('date') == at.date().isoformat(), '日期不符')
    try:
        raw_at = dt.datetime.fromtimestamp(float(quote.get('f124')), zone)
    except (ValueError, TypeError, OverflowError, OSError):
        raw_at = None
    require(at is not None and raw_at == at, '时点与原生回执不符')
    return (value if not failures else fallback), failures


def validate_divergence(series, market_date):
    """The source replay verifies actual bars separately. Never shift a missing endpoint."""
    if (not isinstance(series, dict)
            or set(series) != {'asof', 'source', 'symbols', 'rows', 'providers'}
            or series['symbols'] != ['^GSPC', 'SMH', 'CRWV', 'ORCL']
            or series['source'] != 'Yahoo Finance · Nasdaq · Cboe'
            or series['asof'] != market_date
            or not isinstance(series['providers'], list) or not isinstance(series['rows'], list)
            or len(series['rows']) < 2 or len(series['rows']) != len(series['providers'])):
        return ['背离监测缺少对应完成日、证券或公开来源']
    last = ''
    for row, origin in zip(series['rows'], series['providers']):
        if (not isinstance(row, list) or len(row) != 5 or not isinstance(row[0], str)
                or not isinstance(origin, str) or not re.fullmatch(r'[YNC-]{4}', origin)):
            return ['背离监测行格式或来源代码不符']
        try:
            day = dt.date.fromisoformat(row[0])
        except ValueError:
            return ['背离监测收盘日无效']
        if day.isoformat() != row[0] or day.weekday() > 4 or row[0] <= last:
            return ['背离监测日期重复、乱序或无效']
        last = row[0]
        for code, value in zip(origin, row[1:]):
            if code == '-' and value is None:
                continue
            if code == '-' or type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
                return ['背离监测报价或缺项标记无效']
    return [] if last == market_date else ['背离监测未对齐最近完成日']


def validate_market_lows(lows, divergence):
    """Join only on the same completed date, symbol and regular-session source."""
    if (not isinstance(lows, dict) or set(lows) != {'asof', 'symbols', 'rows', 'providers'}
            or lows['symbols'] != ['SMH', 'CRWV', 'ORCL']
            or not isinstance(lows['asof'], str) or not isinstance(divergence, dict)
            or validate_divergence(divergence, lows['asof'])
            or not isinstance(lows['rows'], list) or not isinstance(lows['providers'], list)
            or len(lows['rows']) != len(divergence['rows']) or len(lows['providers']) != len(lows['rows'])):
        return ['破低追踪缺少同日的已核收盘、标的或来源']
    for row, codes, bar, sources in zip(lows['rows'], lows['providers'], divergence['rows'], divergence['providers']):
        if (not isinstance(row, list) or len(row) != 4 or row[0] != bar[0]
                or not isinstance(codes, str) or not re.fullmatch(r'[YN-]{3}', codes)):
            return ['破低追踪的日期、行格式或来源代码不符']
        for code, value, origin, close in zip(codes, row[1:], sources[1:], bar[2:]):
            if code == '-' and value is None:
                continue
            if (code == '-' or code != origin or close is None or type(value) not in (int, float)
                    or not 0 < value <= close or not math.isfinite(value)):
                return ['破低追踪的最低价、缺项标记或对应收盘来源不符']
    return []


def validate_supply_chain(chain, page):
    """One dated, public summary for each distinct observation stage."""
    prior = (page.get('source_history') or [{}])[-1]
    entry = ((page.get('timeline') or {}).get('entries') or [{}])[-1]
    line = page.get('mainline') or {}
    review = line.get('review') or {}
    problem = ['产业链观察与本轮复核或上一版时点不一致']
    if (not isinstance(chain, dict) or set(chain) != {'asof', 'previousAsOf', 'items'}
            or line.get('theme') != '美股 AI' or review.get('review_complete') is not True
            or review.get('has_new_ledger_evidence') or not isinstance(prior, dict) or not isinstance(entry, dict)
            or not prior.get('batch_slot') or entry.get('batch_slot') != prior['batch_slot']
            or chain['asof'] != review.get('asof') or chain['asof'] != entry.get('snap')
            or chain['previousAsOf'] != ((prior.get('prior_verdict') or {}).get('brief') or {}).get('asof')):
        return problem
    try:
        before, now = (dt.datetime.fromisoformat(chain[k]) for k in ('previousAsOf', 'asof'))
        if not (before.utcoffset() == now.utcoffset() == dt.timedelta(hours=8) and before < now):
            return problem
    except (TypeError, ValueError):
        return problem
    expected = [('orders','订单'), ('deployment','部署'), ('collections','回款'), ('financing','融资')]
    fields = {'id','label','subject','title','date','updated','evidence','counter','question','sources'}
    items = chain['items']
    if not isinstance(items, list) or len(items) != len(expected):
        return ['缺少产业链观察环节']
    def text(s, cap=160):
        return isinstance(s, str) and 0 < len(s.strip()) <= cap and not re.search(r'[<>]|://|[\x00-\x1f]', s)
    def document(src):
        if not isinstance(src, dict) or set(src) != {'url','date','label'} or not text(src['label'], 60):
            return False
        try:
            day = dt.date.fromisoformat(src['date'])
            link = urllib.parse.urlsplit(src['url'])
        except (TypeError, ValueError, AttributeError):
            return False
        if (day > now.date() or day.isoformat() != src['date'] or link.scheme != 'https'
                or not isinstance(src['url'], str) or re.search(r'[\s<>\\]', src['url']) or link.fragment):
            return False
        if link.netloc == 'lpscpubvalence.lpsc.louisiana.gov':
            return link.path == '/portal/PSC/ViewFile' and bool(re.fullmatch(r'fileId=[a-zA-Z0-9%]+', link.query))
        return (not link.query and '..' not in link.path and (
            (link.netloc == 'www.sec.gov' and link.path.startswith('/Archives/edgar/data/')) or
            (link.netloc == 'ir.applieddigital.com' and link.path.startswith('/sec-filings/'))))
    for item, pair in zip(items, expected):
        if (not isinstance(item, dict) or set(item) != fields or (item['id'], item['label']) != pair
                or type(item['updated']) is not bool
                or not all(text(item[k]) for k in ('subject','title','evidence','counter','question'))):
            return ['产业链环节、证据、反方或待核问题不完整']
        refs = item['sources']
        if (not isinstance(refs, list) or not refs or not all(document(s) for s in refs)
                or len({s['url'] for s in refs}) != len(refs) or item['date'] != refs[0]['date']):
            return ['产业链原件来源或日期有误']
    return []


VIX_SOURCE = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"


# Only a completed final date in this batch may use the supplementary feed.
VIX_SUPPLEMENT_URL = 'https://query2.finance.yahoo.com/v8/finance/chart/%5EVIX?range=1mo&interval=1d&includePrePost=false'


def project_vix(native, divergence):
    """Project only common US regular sessions, never extra vol-only dates."""
    import csv
    import hashlib
    import io
    lookup = {}
    for row in csv.DictReader(io.StringIO(native.decode("utf-8-sig"))):
        day = dt.datetime.strptime(row["DATE"], "%m/%d/%Y").date().isoformat()
        if day in lookup:
            raise ValueError("duplicate Cboe day")
        lookup[day] = float(row["CLOSE"])
    return {"url": VIX_SOURCE, "sha256": hashlib.sha256(native).hexdigest(),
            "asof": divergence["asof"],
            "rows": [[r[0], lookup.get(r[0])] for r in divergence["rows"]]}


def validate_vix(page):
    data, prices = page.get('marketVix'), page.get('marketDivergence') or {}
    if (not isinstance(data, dict) or set(data) - {'supplemental'} != {'url','sha256','asof','rows'}
            or data['url'] != VIX_SOURCE or not isinstance(data['sha256'], str)
            or not re.fullmatch('[0-9a-f]{64}', data['sha256'])
            or data['asof'] != prices.get('asof') or not isinstance(data['rows'],list)
            or not data['rows'] or len(data['rows']) != len(prices.get('rows',[]))):
        return ['美股波动率来源或日期范围不匹配']
    if 'supplemental' in data:
        add = data['supplemental']
        if (not isinstance(add, dict) or set(add) != {'date', 'url', 'sha256'}
                or add['date'] != data['asof']
                or add['url'] != VIX_SUPPLEMENT_URL or not isinstance(add['sha256'], str)
                or not re.fullmatch('[0-9a-f]{64}', add['sha256'])):
            return ['波动率补充来源不符合已核日期或来源范围']
    for obs, price in zip(data['rows'],prices['rows']):
        if (not isinstance(obs,list) or len(obs)!=2 or not price or obs[0]!=price[0]
                or obs[1] is not None and (type(obs[1]) not in (float,int)
                or not math.isfinite(obs[1]) or obs[1]<=0)):
            return ['美股波动率与对应收盘日不匹配或读数无效']
    if 'supplemental' in data and (data['rows'][-1][0] != data['asof']
                                   or data['rows'][-1][1] is None):
        return ['波动率补充报价未与末日对齐']
    return []


def _check_native(receipt, f, raw, root, url, strict=True):
    import hashlib
    valid_urls = (url, url.replace('cdn.', 'cdn-api.')) if url == VIX_SOURCE else (url,)
    path = str(f.relative_to(root))
    if (receipt.get('requested_url') != url or receipt.get('url') not in valid_urls
            or receipt.get('http_status') != 200 or receipt.get('evidence_file') != path
            or receipt.get('evidence_path', path) != path
            or receipt.get('sha256') != hashlib.sha256(raw).hexdigest()
            or (strict or 'bytes' in receipt) and receipt.get('bytes') != len(raw)):
        raise ValueError('波动率原件与来源回执不符')


def project_vix_file(path, divergence, root):
    """Bind both files to a single evidence directory before projecting any values."""
    root, f = Path(root).resolve(), Path(path).resolve()
    parts = f.relative_to(root).parts
    if (len(parts) != 5 or parts[:2] != ('analysis', 'evidence')
            or parts[-2:] != ('native-public', 'cboe-vix-history.native')):
        raise ValueError('波动率原件路径不符')
    native = f.read_bytes()
    info = project_vix(native, divergence)
    batch = f.parent.parent
    report = batch / 'vix-source-calendar-qualification.json'
    need_extra = info['rows'][-1] == [info['asof'], None]
    markets_file = batch / 'markets.json'
    if report.is_file():
        receipt = json.loads(report.read_bytes())['official_Cboe_current_native_source_response']
        _check_native(receipt, f, native, root, VIX_SOURCE, strict=False)
    else:
        markets = json.loads(markets_file.read_bytes())
        receipt = markets['official_vix']['official_Cboe_CSV_current']['source']
        _check_native(receipt, f, native, root, VIX_SOURCE)
    if need_extra and markets_file.is_file():
        try:
            markets = json.loads(markets_file.read_bytes())
            _supplement_vix(info, f, native, root, markets)
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError):
            # The Cboe series remains qualified. No substitute when the other proof fails.
            pass
    return info


def _supplement_vix(info, f, native, root, markets):
    import hashlib
    from zoneinfo import ZoneInfo
    ny = ZoneInfo('America/New_York')
    quote = markets['official_vix']
    official = quote['official_Cboe_CSV_current']
    _check_native(official['source'], f, native, root, VIX_SOURCE)
    if quote != markets['VIX_current_and_completed']['current_completed']:
        raise ValueError('波动率完成日记录不一致')
    day = info['asof']
    # Only a missing final day may be supplied. Require the prior close on both tapes.
    import csv
    import io
    latest = max(dt.datetime.strptime(r['DATE'], '%m/%d/%Y').date()
                 for r in csv.DictReader(io.StringIO(native.decode('utf-8-sig'))))
    if (markets['market_date'] != day or quote['date_et'] != day or official['available'] is not False
            or latest.isoformat() >= day or info['rows'][-1] != [day, None]
            or latest.strftime('%m/%d/%Y') != official['latest_official_date']
            or latest.isoformat() != markets['previous_market_date']
            or len(info['rows']) < 2
            or info['rows'][-2] != [latest.isoformat(), quote['prior']]):
        raise ValueError('波动率补充窗口或前收盘不符')
    yahoo = f.parent / 'yahoo-US-VIX.native'
    raw = yahoo.read_bytes()
    _check_native(quote['source'], yahoo, raw, root, VIX_SUPPLEMENT_URL)
    chart = json.loads(raw)['chart']
    result, = chart['result']
    meta = result['meta']
    period = meta['currentTradingPeriod']['regular']
    closes = result['indicators']['quote'][0]['close']
    stamp = dt.datetime.fromtimestamp(meta['regularMarketTime'], ny)
    end = dt.datetime.fromtimestamp(period['end'], ny)
    opened = dt.datetime.fromtimestamp(period['start'], ny)
    observed = dt.datetime.fromisoformat(quote['asof_et'])
    value = quote['value']
    if (chart.get('error') is not None or meta['symbol'] != '^VIX'
            or meta['instrumentType'] != 'INDEX' or meta['dataGranularity'] != '1d'
            or observed != stamp or observed.utcoffset() != stamp.utcoffset()
            or stamp.date().isoformat() != day or stamp.weekday() > 4
            or not (opened.date() == end.date() == stamp.date() and opened < end <= stamp)
            or (stamp - end).total_seconds() > 60
            or result['timestamp'][-1] != period['start'] or len(result['timestamp']) != len(closes)
            or dt.datetime.fromtimestamp(result['timestamp'][-2], ny).date() != latest
            or type(value) not in (int, float) or not math.isfinite(value) or value <= 0
            or len(closes) < 2 or round(closes[-2], 2) != quote['prior']
            or meta['regularMarketPrice'] != value or closes[-1] != value):
        raise ValueError('波动率补充报价与原始收盘或时点不符')
    info['rows'][-1][1] = value
    info['supplemental'] = {'date': day, 'url': VIX_SUPPLEMENT_URL,
                            'sha256': hashlib.sha256(raw).hexdigest()}


def verify_vix_source(page, root):
    """Replay from one qualified archive, without joining receipts across batches."""
    import hashlib
    if validate_vix(page):
        return ['波动率公开格式不符合要求']
    for f in sorted((root/'analysis/evidence').glob('*/native-public/cboe-vix-history.native'),reverse=True):
        try:
            if hashlib.sha256(f.read_bytes()).hexdigest() != page['marketVix']['sha256']:
                continue
            if project_vix_file(f, page['marketDivergence'], root) == page['marketVix']:
                return []
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError):
            continue
    return ['未能从已核对的波动率原件逐日复算']


BREADTH_KIND = 'eastmoney_index_breadth'
BREADTH_LABELS = {'list': '东财指数列表', 'mobile': '东财移动版', 'detail': '东财分市行情'}


def _breadth_id(label):
    manual = re.fullmatch(r'(\d{4})-(\d{2})-(\d{2})\s+.*手动更新\s+([01]\d|2[0-3]):([0-5]\d)', label)
    if manual:
        return 'source_%s%s%s_%s%s_breadth' % manual.groups()
    slot = re.match(r'(\d{4})-(\d{2})-(\d{2})\s+.*?(早轮|午轮)', label)
    if slot:
        return 'source_' + ''.join(slot.groups()[:3]) + ('_AM_' if slot[4] == '早轮' else '_PM_') + 'breadth'
    return 'ashare_breadth'


def _breadth_archive(root, raw, first, checked):
    # Other scoped checks may have carried a genuine earlier item into a new file.
    for day in (checked.date(), checked.date() - dt.timedelta(days=1)):
        for path in Path(root, 'snapshots').glob(f'extra_{day:%Y%m%d}_????.json'):
            try:
                start = dt.datetime.strptime(path.stem, 'extra_%Y%m%d_%H%M').replace(tzinfo=BJ)
                if start > first or path.is_symlink():
                    continue
                snap = json.loads(path.read_bytes())
                scope = snap.get('collection_scope')
                if (scope in ('all', 'breadth-only') and snap['retrieved_at'] == start.strftime('%Y-%m-%d %H:%M')
                        and (scope == 'all' or set(snap['feeds']) == {'ashare_breadth'})
                        and json.dumps(snap['feeds']['ashare_breadth'], sort_keys=True) == json.dumps(raw, sort_keys=True)):
                    return True
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                continue
    return False


def exchange_verifier():
    # Load only the reviewed, local parser. Never execute files from --data-root.
    spec = importlib.util.spec_from_file_location('exchange_breadth', Path(__file__).with_name('exchange_breadth.py'))
    parser = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(parser)
    return parser


def exchange_check(raw, root):
    """A separate, optional close check. Keep the accepted source and clock intact."""
    day = raw['date']
    if (raw['phase'] != 'close' or raw['source_kind'] != BREADTH_KIND
            or dt.date.fromisoformat(day).isoformat() != day):
        raise ValueError('独立复核仅供东财已核收盘')
    proof = Path(root) / 'analysis/evidence' / (day + '-exchange-breadth') / 'receipts.json'
    if proof.is_symlink() or proof.stat().st_size > 9000000:
        raise ValueError('独立原件路径或大小不符')
    packet = json.loads(proof.read_bytes())
    checked = _bjt(packet['checked'])
    if (checked.isoformat() != packet['checked'] or checked > dt.datetime.now(BJ)
            or _bjt(packet['started']) > _bjt(packet['receipts'][0]['at'])
            or (checked - _bjt(packet['started'])).total_seconds() > 120):
        raise ValueError('独立复核时点异常')
    result = exchange_verifier().rebuild(packet['receipts'], day, checked)
    keys = ('code', 'name', 'up', 'down', 'flat', 'amount_yi')
    if len(raw['rows']) != 2 or any(a[k] != b[k] for a,b in zip(raw['rows'], result['rows']) for k in keys):
        raise ValueError('交易所分市复核存在差异')
    return dict(checkedAt=packet['checked'], excluded=[r['excluded'] for r in result['rows']])


def _exchange_projection(raw, checked, edition, failure):
    parser = exchange_verifier()
    result = parser.rebuild(raw['receipts'], raw['date'], checked)
    if json.dumps({k:raw[k] for k in result}, sort_keys=True) != json.dumps(result, sort_keys=True):
        raise ValueError('收盘复算与原始行情不符')
    rows = result['rows']
    source = '沪深交易所 · 独立备用已核'
    public = dict(date=result['date'], phase='close', observedAt=rows[0]['quote_at'],
                  checkedAt=raw['retrieved_at'], route='exchanges', source=source, failure=failure, rows=rows,
                  note='收盘 · 沪深指数口径，不含北交所',
                  **{k:result[k] for k in ('up','down','flat')})
    detail = (f"{result['date']} 收盘，涨 {result['up']:,} 家、跌 {result['down']:,} 家、平 {result['flat']:,} 家。"
              f"{source}，{checked:%m/%d %H:%M} 核对。{failure}。按今收和前收逐股复算，不含北交所、优先股及零成交股票。")
    health = dict(id=_breadth_id(edition), name='沪深涨跌家数', date=result['date'], label=source+' · 收盘',
                  status='mirror_verified', detail=detail,
                  links=[dict(label='上交所股票成交概况', url='https://www.sse.com.cn/market/stockdata/overview/day/'),
                         dict(label='深交所市场总貌', url='https://www.szse.cn/market/overview/index.html')])
    return {'breadth': public, 'health': health}


def project_breadth(raw, root=None, edition=''):
    """Reconstruct only public fields from one complete route, keeping receipts private."""
    checked = _bjt(raw['retrieved_at'])
    routes = {
        'list': ['https://push2delay.eastmoney.com/api/qt/ulist.np/get?' + urllib.parse.urlencode(
            dict(secids='1.000001,0.399106', fields='f12,f14,f104,f105,f106,f124,f6', fltt=2))],
        'mobile': ['https://emdatah5.eastmoney.com/dc/ZJLX/getZDYLBData?' + urllib.parse.urlencode(
            dict(fields='f2,f3,f6,f12,f13,f14,f18,f104,f105,f106,f124', pn=1, pz=2, fid='f6',
                 po=1, fs='i:1.000001,i:0.399106', ut=''))],
        'detail': ['https://push2delay.eastmoney.com/api/qt/stock/get?' + urllib.parse.urlencode(
            dict(secid=sid, fields='f57,f58,f107,f43,f48,f86,f113,f114,f115', fltt=2))
            for sid in ('1.000001', '0.399106')]
    }
    route, receipts = raw['route'], raw['receipts']
    kind = BREADTH_KIND
    if route == 'exchanges':
        parser = exchange_verifier()
        kind = parser.KIND
        routes[route] = list(parser.urls(raw['date']))
    if (raw['source_kind'] != kind or raw['ok'] is not True or raw['status'] != 'ok'
            or raw['unit'] != '只下跌' or raw['url'] != routes[route][0]
            or raw.get('carried') or checked > dt.datetime.now(BJ) or checked.isoformat() != raw['retrieved_at']
            or [r['url'] for r in receipts] != routes[route]
            or [f['route'] for f in raw['failures']] != list(routes)[:list(routes).index(route)]):
        raise ValueError('来源或回退顺序异常')
    times = [_bjt(x['at']) for x in raw['failures'] + receipts]
    if times != sorted(times) or times[-1] > checked or (checked - times[0]).total_seconds() > 120:
        raise ValueError('读取时点异常')
    if root is not None:
        if not _breadth_archive(root, raw, times[0], checked):
            raise ValueError('缺少本次独立日期归档')
        calendar = json.loads((Path(root) / 'analysis/research-calendar.json').read_bytes())
        days = calendar['sessions']
        today = checked.date().isoformat()
        trading = today in days and checked.time() >= dt.time(9, 30)
        if (calendar['market'] != '沪深 A 股' or not calendar.get('source')
                or not days or days != sorted(set(days)) or not days[0] <= today <= days[-1]
                or raw['date'] != (today if trading else max(day for day in days if day < today))
                or raw['phase'] != ('intraday' if trading and checked.time() < dt.time(15) else 'close')):
            raise ValueError('沪深目标交易日不符')
    gaps = []
    for attempt in raw['failures']:
        if not re.fullmatch(r'HTTP [1-5][0-9]{2}|网络连接失败|指数身份、时点或字段未通过校验', attempt['error']):
            raise ValueError('备用原因异常')
        gaps.append({'list':'主源', 'mobile':'移动版', 'detail':'分市行情'}[attempt['route']] + ' ' + attempt['error'])
    if route == 'exchanges':
        return _exchange_projection(raw, checked, edition, '，'.join(gaps))
    data = []
    for receipt in receipts:
        body = receipt['body'].encode()
        if not 0 < len(body) <= 16384 or hashlib.sha256(body).hexdigest() != receipt['sha256']:
            raise ValueError('响应指纹异常')
        payload = json.loads(body)
        if type(payload['rc']) is not int or payload['rc'] != 0:
            raise ValueError('行情返回错误')
        data.append(payload['data'])
    single = route == 'detail'
    if not single:
        if data[0].get('total', 2) != 2:
            raise ValueError('市场数有误')
        data = sorted(data[0]['diff'], key=lambda item: item['f12'])
    if len(data) != 2:
        raise ValueError('分市不完整')
    rows, stamps = [], []
    for i, (code, name) in enumerate([('000001', '上证指数'), ('399106', '深证综指')]):
        item = data[i]
        fields = (57, 58, 113, 114, 115, 86, 48) if single else (12, 14, 104, 105, 106, 124, 6)
        symbol, label, up, down, flat, ts, amount = (item['f'+str(k)] for k in fields)
        venue = item['f107'] if single else item.get('f13', 1-i if route == 'list' else None)
        if ((symbol, label, venue) != (code, name, 1-i) or type(venue) is not int
                or not all(type(n) is int and n >= 0 for n in (up, down, flat, ts))
                or not 1000 <= up+down+flat < 10000 or up+down < 1
                or type(amount) not in (float, int) or not 1e6 <= amount < 1e14):
            raise ValueError('市场或读数无效')
        if route != 'list':
            price = item['f43' if single else 'f2']
            if type(price) not in (int, float) or not math.isfinite(price) or price <= 0:
                raise ValueError('指数点位不可用')
        quote = dt.datetime.fromtimestamp(ts, BJ)
        if raw['phase'] == 'intraday':
            lunch = dt.time(11, 30) <= checked.time() < dt.time(13, 3) and quote.time() >= dt.time(11, 29)
            if (checked.date() != quote.date() or checked.time() >= dt.time(15)
                    or ((checked - quote).total_seconds() > 180 and not lunch)):
                raise ValueError('盘中报价滞后')
        if (quote > _bjt(receipts[i if single else 0]['at']) or quote.date().isoformat() != raw['date']
                or quote.time() < dt.time(9, 30) or quote.weekday() > 4
                or raw['phase'] != ('close' if quote.time() >= dt.time(15) else 'intraday')):
            raise ValueError('行情时段或日期错误')
        stamps.append(quote)
        rows.append(dict(code=code, name=name, up=up, down=down, flat=flat, amount_yi=round(amount/1e8, 1),
                         quote_at=quote.isoformat(), observed_at=quote.strftime('%Y-%m-%d %H:%M')))
    counts = {k: sum(r[k] for r in rows) for k in ('up', 'down', 'flat')}
    if (abs((stamps[0]-stamps[1]).total_seconds()) > 120
            or json.dumps(rows, sort_keys=True) != json.dumps(raw['rows'], sort_keys=True)
            or any(type(raw[k]) is not int or counts[k] != raw[k] for k in counts)
            or type(raw['value']) is not int or raw['value'] != counts['down']):
        raise ValueError('分市时间或合计错误')
    phase = '收盘' if raw['phase'] == 'close' else '盘中'
    source = BREADTH_LABELS[route] + (' · 备用已核' if gaps else '')
    failure = '，'.join(gaps)
    public = dict(counts, date=raw['date'], phase=raw['phase'], observedAt=max(stamps).isoformat(),
                  checkedAt=raw['retrieved_at'], route=route, source=source, failure=failure, rows=rows,
                  note=phase + ' · 沪深指数口径，不含北交所')
    detail = (f"{raw['date']} {phase}，涨 {counts['up']:,} 家、跌 {counts['down']:,} 家、平 {counts['flat']:,} 家。"
              f"{source}，{checked:%m/%d %H:%M} 核对。"
              + (failure + '。' if failure else '') + '上证指数与深证综指，不含北交所。')
    health = dict(id=_breadth_id(edition), name='沪深涨跌家数', date=raw['date'], label=source + ' · ' + phase,
                  status='primary' if not gaps else 'mirror_verified', detail=detail,
                  links=[dict(label='上证指数', url='https://quote.eastmoney.com/zs000001.html'),
                         dict(label='深证综指', url='https://quote.eastmoney.com/zs399106.html')])
    return {'breadth': public, 'health': health}


def validate_watch_breadth(page, extra, data_root=None):
    b = (page.get('ashare') or {}).get('breadth') or {}
    raw = (extra.get('feeds') or {}).get('ashare_breadth') or {}
    if (raw.get('source_kind') in (BREADTH_KIND, 'exchange_close_breadth') or 'route' in b or extra.get('collection_scope') == 'breadth-only'):
        if (raw.get('ok') is False and all(b.get(k) is None for k in ('date', 'up', 'down', 'flat', 'rows', 'route'))
                and raw.get('value') is None):
            return []  # Preserve the old observation separately, without making it current.
        try:
            expected = project_breadth(raw, data_root, page.get('edition', {}).get('label', ''))
            if 'exchangeCheck' in b:
                expected['breadth']['exchangeCheck'] = exchange_check(raw, data_root)
            health, = (x for x in page['dataHealth']['items'] if x.get('id') == expected['health']['id'])
            last = page['source_history'][-1]['current_Asia_completed_date']
            asof = _bjt(page['mainline']['review']['asof'])
            if (json.dumps(b, sort_keys=True) != json.dumps(expected['breadth'], sort_keys=True)
                    or health != expected['health']
                    or _bjt(b['observedAt']) > asof
                    or (b['phase'] == 'close' and b['date'] != last)
                    or (b['phase'] == 'intraday' and not (last < b['date'] == asof.date().isoformat()
                                                        and asof.time() < dt.time(15)))):
                return ['沪深涨跌平家数、来源或盘中与收盘时段不符']
            return []
        except (KeyError, IndexError, AttributeError, ValueError, TypeError, OverflowError, OSError, RecursionError):
            return ['沪深涨跌家数缺少可复算的同日双市原件或来源说明']
    if b.get('date') is None:
        return []
    if any(b.get(key) != raw.get(key) for key in ('date', 'up', 'down')):
        return ['涨跌家数或观测日期与同一份沪深原件不一致']
    return []


def validate(page, latest, snapshot, extra, production=True, *, data_root=None):
    issues = []
    theme = next((x for x in latest.get('themes', []) if x.get('theme') == page.get('mainline', {}).get('theme')), None)
    if not theme:
        return ['公开主线与私有当前计算没有匹配主题']
    mainline, signals = page.get('mainline', {}), page.get('signals', {})
    for label, public, expected in [
        ('主线分数', mainline.get('score'), theme.get('score')),
        ('当前格', mainline.get('cell'), theme.get('cell')),
        ('减仓档', signals.get('derisk', {}).get('tier'), theme.get('derisk', {}).get('tier')),
    ]:
        if public != expected:
            issues.append(label + '未与本轮计算一致')
    issues.extend(validate_risk_control(signals.get('derisk'), theme.get('derisk')))
    issues.extend(validate_risk_progress(signals, mainline, theme, latest))
    if 'supplyChain' in page:
        issues.extend(validate_supply_chain(page['supplyChain'], page))
    issues.extend(validate_watch_breadth(page, extra, data_root))
    if 'marketVix' in page:
        issues.extend(validate_vix(page))
    elif production and 'marketDivergence' in page:
        issues.append('背离观察缺少同日波动率序列')
    if 'marketLows' in page:
        issues.extend(validate_market_lows(page['marketLows'], page.get('marketDivergence')))
    if 'marketDivergence' in page:
        control = signals.get('derisk', {}).get('control') or {}
        issues.extend(validate_divergence(page['marketDivergence'], control.get('market_date')))
    for lamp in latest.get('lamps', []):
        public = signals.get('tally', {}).get('lamps', {}).get(lamp['n'], {})
        if any(public.get(k) != lamp.get(k) for k in ['raw', 'confirmed', 'stress', 'calm']):
            issues.append(lamp['n'] + '计票/确认色不一致')
    prices = {p.get('name'): p for p in snapshot.get('prices', [])}
    public_review = mainline.get('review') or {}
    private_review = theme.get('research_review') or {}
    if public_review and any(public_review.get(k) != private_review.get(k)
                             for k in ['asof', 'status', 'review_complete', 'summary']):
        issues.append('前后台复检日期或结论未同步')
    issues.extend(validate_politics_review(mainline.get('politics_review'), theme.get('politics_review')))
    feeds = extra.get('feeds', {})
    ashare = page.get('ashare') or {}
    if extra.get('collection_scope') == 'market-pair-only':
        # Partial refreshes cannot silently fall back to the pre-receipt schema.
        try:
            if 'sourceCheck' not in page['china']['gauges'][2]:
                issues.append('北京挂牌量：缺少本次库存核验回执')
            if 'completedGross' not in ashare['capitalFlow']:
                issues.append('沪深资金流：未标明合格收盘毛额或空值')
            item, = (x for x in page['dataHealth']['items'] if x.get('id') == 'ashare_capital_flow')
            if any(item.get(k) != feeds['ashare_capital_flow'][k] for k in ('date', 'status', 'source_url')):
                issues.append('沪深资金流：来源明细未保留实际日期、状态与出处')
        except (KeyError, TypeError, IndexError, ValueError, AttributeError):
            issues.append('定向复核缺少两项来源或唯一对应的页面记录')
    issues.extend(validate_inventory(page, feeds.get('beijing_listings'), data_root=data_root))
    issues.extend(validate_capital_flow(ashare.get('capitalFlow') if isinstance(ashare, dict) else None,
                                       feeds.get('ashare_capital_flow'), data_root=data_root))
    # Representative companies are a separately dated Yahoo batch. The public
    # CRWV card uses that batch, not necessarily the earlier standalone quote.
    crwv = feeds.get('names', {}).get('names', {}).get('CRWV') or feeds.get('crwv', {})
    cme = feeds.get('cme') or {}
    year_end = cme.get('year_end') or {}
    kpis = page.get('kpis', [])
    cme_scope = kpis[4].get('probabilityScope', 'year_end') if len(kpis) > 4 else 'year_end'
    if cme_scope not in ('year_end', 'nearest_meeting'):
        issues.append('CME关键数字的概率范围不明')
    cme_value = cme.get('value') if cme_scope == 'nearest_meeting' else year_end.get('probability')
    if cme_scope == 'nearest_meeting' and kpis[4].get('meeting') != cme.get('next_meeting'):
        issues.append('CME关键数字的会议日期不一致')
    if len(kpis) > 4 and cme_value is None and number(kpis[4].get('value')) is not None:
        issues.append('CME缺合格读数时仍显示数字')
    brent, brent_issues = brent_expected(snapshot, feeds)
    issues.extend(brent_issues)
    expected_kpis = {
        0: prices.get('纳斯达克综合', {}).get('pct'),
        1: crwv.get('pct'),
        2: prices.get('VIX 波动率', {}).get('price'),
        3: brent,
        4: cme_value,
        5: feeds.get('kr', {}).get('value'),
    }
    if len(kpis) != 6:
        issues.append('关键数字应保留六项')
    else:
        for i, expected in expected_kpis.items():
            value = number(kpis[i].get('value'))
            if expected is not None and (value is None or abs(value - expected) > 0.011):
                issues.append('关键数字%d与实际来源不一致' % (i + 1))
        if kpis[5].get('colorBy') != 'netFlow':
            issues.append('外资净流量缺少正负方向语义')
    encoded = json.dumps(page, ensure_ascii=False)
    for marker in ['t.wind.com.cn/', 'windcode', 'buy_anchor', 'user_confirmed_buy', 'wind_responses']:
        if marker in encoded:
            issues.append('公开数据出现私有原始材料标记：' + marker)
    if any(key in mainline for key in ['items', 'fading']):
        issues.append('公开主线包含私有研究账本明细')
    if production and any('预览' in str(text) for text in [page.get('brand', {}).get('meta'), page.get('edition', {}).get('label'), page.get('header', {}).get('edition')]):
        issues.append('正式发布仍带本机预览标签')
    return issues


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--page', default=str(Path(__file__).resolve().parents[1] / 'index.html'))
    parser.add_argument('--data-root', required=True)
    parser.add_argument('--allow-preview', action='store_true')
    parser.add_argument('--project-breadth', action='store_true',
                        help='Print checked public breadth and source fields from the paired index receipts')
    parser.add_argument('--project-vix', type=Path, metavar='CSV',
                        help='Print only the checked marketVix field from an archived Cboe response')
    args = parser.parse_args()
    text = Path(args.page).read_text(encoding='utf-8')
    matches = re.findall(r'<script type="application/json" id="page-data">(.*?)</script>', text, re.S)
    if len(matches) != 1:
        raise SystemExit('page-data必须恰好一份')
    root = Path(args.data_root)
    read = lambda p: json.loads(p.read_text(encoding='utf-8'))
    if args.project_breadth:
        raw = read(root / 'snapshots/extra_latest.json')['feeds']['ashare_breadth']
        print(json.dumps(project_breadth(raw, root, json.loads(matches[0])['edition']['label']),
                         ensure_ascii=False, indent=2))
        return
    if args.project_vix:
        prices = json.loads(matches[0])['marketDivergence']
        try:
            info = project_vix_file(args.project_vix, prices, root)
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError) as exc:
            raise SystemExit('波动率投影原件或回执校验失败') from exc
        pair = dict(marketDivergence=prices, marketVix=info)
        issues = validate_vix(pair) or verify_vix_source(pair, root)
        if issues:
            raise SystemExit('，'.join(issues))
        print(json.dumps(info, ensure_ascii=False, allow_nan=False, indent=2))
        return
    latest = read(root / 'confidence/latest.json')
    name = latest['snapshot']
    if Path(name).name != name or not name.endswith('.json'):
        raise SystemExit('快照路径不合规')
    issues = validate(json.loads(matches[0]), latest, read(root / 'snapshots' / name),
                      read(root / 'snapshots/extra_latest.json'), not args.allow_preview, data_root=root)
    candidate = json.loads(matches[0])
    if not issues and 'marketVix' in candidate:
        issues.extend(verify_vix_source(candidate, root))
    for issue in issues:
        print('未通过：' + issue)
    if issues:
        raise SystemExit(1)
    print('公开数字、主线、风险档、灯色与来源一致；隐私标记及发布标签检查通过。')


if __name__ == '__main__':
    main()
