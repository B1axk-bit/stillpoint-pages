'use strict';
// Only the admin code and synthetic fixtures enter this offline VM.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const start=html.indexOf('// Research watch:'),end=html.indexOf('// End research watch',start);
assert.ok(start>=0&&end>start);
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/async function ghTextSHA256[^]*?^}/m)[0]+'\n'+html.slice(start,end);
const days=['2024-04-01','2024-04-02','2024-04-03'];
const evidence='https://fixture.example/table?a=1&b=2';
const captions={gap:'修复背离',stage:'A 股阶段',fund:'ETF 资金',cash:'内需与回款',views:'观点回看'};
const series=(key,label,value,status='verified')=>({key,label,date:days[1],value,status,
  note:'演示<说明>',unit:'%',source:evidence,published:days[2],available:days[2],history:[]});
const windows=fn=>Object.fromEntries(['1','5','20'].map(k=>[k,fn(k)]));
function fixture(){
  const rows=days.map((date,i)=>{
    const moves={csi300:[1,-2,3][i],csi500:0,csi1000:1,csi2000:-1,small:-1,all_a:0};
    const flow={change:-1,share_change_pp:.1,fixed_base_change_pp:-.2,denominator_illusion:true};
    return {date,id:'test-'+i,source_url:evidence,returns:moves,iv_prev:21-i,iv:20-i,iv_change:-1,
      stage:['第一状态','第二状态','第三状态'][i],reason:'测试依据'+i,gaps:['样本缺口'],
      paired_prev:i>0,paired_next:i<2,turnover:{csi300:flow,small:flow},
      divergence:Object.fromEntries(Object.keys(moves).map(k=>[k,{excess_pp:moves[k],label:'相对表现'}]))};
  });
  const group={previous_date:days[0],date:days[1],status:'estimate',count:1,expected:2,
    estimate_yi:4.5,net_yi:null,article:'测试来源',source:evidence};
  const one={previous_date:days[0],date:days[1],code:'DEMO-A',status:'reported',share_unit:'份',
    previous_shares:2,shares:3,vwap_cny:4,estimate_yi:4.5,net_yi:null};
  const records=['土狗','ARGUS','十分吸引','静观'].map((name,i)=>({
    source:name,source_ref:'例文-'+i,target:'TEST-'+i,benchmark:'BASE',direction:'outperform',
    event_group:i<2?'same-event':'other-event',mode:i<2?'historical':'prospective',
    anchor:{date:days[0],evidence:'离线样例'},baseline:'测试原判断',increment:'新增<假设>',
    premise:'同口径',invalidation:'假设失效',published_at:days[0],registered_at:days[0]+'T18:00:00+08:00',
    assessment:i===0?'unknown':'matched',baseline_assessment:'not_matched',
    session_count:i===2?1:5,gap_dates:i===2?[days[2]]:[],
    windows:windows(k=>{
      if(k==='20'||(i===2&&k==='5'))return {status:k==='20'?'pending':'unknown',date:null,hit:null,gain:null};
      return {status:'complete',date:k==='1'?days[1]:'2024-04-08',target_pct:k==='1'?-1:5,
        benchmark_pct:0,relative_pp:k==='1'?-1:5,worst_pct:-1,adverse_pp:-1,
        gain:i===0?null:k==='1'?-1:1,hit:i===0?null:k==='5'};
    })}));
  const by_source=Object.fromEntries(records.map((r,i)=>[r.source,{
    events:i>=2?1:0,windows:windows(k=>i===3&&k==='5'?
      {pairs:1,gain:1,false_positive:0,false_negative:0}:{pairs:0,gain:null})}]));
  return {schema_version:1,mode:'observation_only',affects_score:false,affects_risk:false,as_of:days[2],
    market:{rows,as_of:days[2],stage_rules:{示例:'状态说明'},limits:['保持未知']},
    etf:{rows:[series('units','最新份额',4)],funds:[one,{...one,code:'WRONG-WINDOW',previous_date:'2024-03-29'},
      {...one,code:'WRONG-STATUS',status:'verified'}],baskets:[group],summary:'同口径估流',next_checks:['核对份额'],gaps:['缺申赎']},
    cash:{summary:'示例供需',rows:[series('policy','测试政策',null,'unknown'),series('receivable_days','回款日数',10),
      series('retail','零售示例',0),series('housing','示例住房',12)],next_checks:['核对收款'],gaps:['缺凭据']},
    journal:{records,summary:{prospective:{events:1,by_source}}}};
}

const conditionPath='private/csi300-condition.json';
const checkpointPath='private/csi300-m1223.json',panelPath='private/ame-m1223-20261225.json',endPath='private/csi300-m1223-end.json';
function harness({locked=false,read,doc=fixture(),condition=()=>null,now=Date.now(),checkpoint=()=>null,panelReport=()=>null,outcome=()=>null}={}){
  const calls=[],routes=[],handlers={},access={locked};
  const node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),nav=node(),status=node(),panel=node();
  const slots={'#p-research':{addEventListener:(k,fn)=>{handlers[k]=fn;}},'#app':{classList:{contains:k=>k==='locked'&&access.locked}},
    '#rw-body':body,'#rw-nav':nav,'#rw-status':status,'#rw-condition':panel};
  const context={URL,TextEncoder,crypto:require('node:crypto').webcrypto,Date:class extends Date{static now(){return now;}},STORE:'github',ghToken:'session-a',DATA:Object.freeze({untouched:true}),
    $:s=>slots[s],go:tab=>routes.push(tab),
    ghFile:async (...args)=>{calls.push(args);if(args[0]===conditionPath)return {text:JSON.stringify(await condition())};
      if(args[0]===checkpointPath)return {text:JSON.stringify(await checkpoint())};
      if(args[0]===panelPath)return {text:JSON.stringify(await panelReport())};
      if(args[0]===endPath)return {text:JSON.stringify(await outcome())};
      return read?read():{text:JSON.stringify(doc)};},
    window:{location:{hash:'#gap'},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    document:{addEventListener:()=>assert.fail('scope listeners to the research pane')}};
  const api=vm.runInNewContext(source+'\n({loadWatch,watchLink,watchState,watchSeries,watchNumber});',context);
  const click=dataset=>handlers.click({target:{closest:sel=>sel==='#p-research button'?{dataset}:null}});
  const pick=(watchPick,value)=>handlers.change({target:{dataset:{watchPick},value}});
  const hash=k=>{context.window.location.hash='#'+k;handlers.hashchange();};
  return {api,body,nav,status,panel,calls,routes,access,context,click,pick,hash};
}

test('locked route, refresh and initial render make no private reads',async()=>{
  const h=harness({locked:true});
  assert.equal(h.calls.length,0);
  h.hash('views');await h.api.loadWatch();await h.api.loadWatch(true);
  assert.equal(h.calls.length,0);assert.deepEqual(h.routes,[]);
  assert.equal(h.body.innerHTML,'');assert.equal(h.api.watchState.data,null);
  assert.match(html,/if\s*\(tab === "research"\) loadWatch\(\)/);
});

test('journal and independent observation are lazy, cached across views and isolated from the decision queue',async()=>{
  const h=harness();
  assert.equal(h.calls.length,0);await h.api.loadWatch();
  const before=JSON.stringify(h.api.watchState.data);
  for(const [key,label] of Object.entries(captions)){
    h.click({watch:key});await h.api.loadWatch();
    assert.match(h.nav.innerHTML,new RegExp('data-watch="'+key+'" aria-pressed="true">'+label));
    assert.equal((h.nav.innerHTML.match(/aria-pressed="true"/g)||[]).length,1);
    assert.ok(h.body.innerHTML.length>100);
  }
  assert.deepEqual(h.calls,[['private/research-watch.json',true],[conditionPath,true],[checkpointPath,true]]);
  assert.match(h.status.textContent,/独立观察/);
  assert.equal(before,JSON.stringify(h.api.watchState.data));
  assert.deepEqual(h.context.DATA,{untouched:true});
  await h.api.loadWatch(true);assert.equal(h.calls.length,6);
});

test('only the five recognized hashes open the research tab, including deep links',async()=>{
  const h=harness();
  for(const key of ['constructor','__proto__','unknown','', 'stage?x=1'])h.hash(key);
  assert.deepEqual(h.routes,[]);
  for(const k of Object.keys(captions)){
    h.hash(k);assert.equal(h.api.watchState.mode,k);assert.equal(h.routes.at(-1),'research');
    await h.api.loadWatch();assert.match(h.nav.innerHTML,new RegExp('data-watch="'+k+'" aria-pressed="true"'));
  }
  assert.equal(h.routes.length,5);assert.equal(h.calls.length,3);
});

test('late reads are dropped on lock or identity change and duplicate clicks do not fan out',async()=>{
  for(const lock of [true,false]){
    let finish;
    const h=harness({read:()=>new Promise(resolve=>{finish=resolve;})});
    const pending=h.api.loadWatch();
    await h.api.loadWatch(true);assert.equal(h.calls.length,1);
    if(lock)h.access.locked=true;else h.context.ghToken='session-b';
    finish({text:JSON.stringify(fixture())});await pending;
    assert.equal(h.api.watchState.data,null);assert.equal(h.body.innerHTML,'');assert.equal(h.api.watchState.busy,false);
  }
});

test('errors and unsuitable research exports fail closed, leave other state usable and allow retry',async()=>{
  let bad=null;
  const h=harness({read:async()=>{
    if(bad==='network')throw new Error('sensitive-test-message');
    return {text:bad||JSON.stringify(fixture())};
  }});
  for(const item of ['network','{',...[
      {schema_version:2},{affects_score:true},{affects_risk:true},{mode:'production'},
      {market:{rows:null}},{journal:null},{cash:{}},{etf:{funds:null}}
    ].map(p=>JSON.stringify({...fixture(),...p}))]){
    bad=null;await h.api.loadWatch(true);assert.ok(h.body.innerHTML);
    bad=item;await h.api.loadWatch(true);
    assert.equal(h.body.innerHTML,'');assert.equal(h.nav.innerHTML,'');
    assert.match(h.status.textContent,/原复核台仍可使用/);assert.doesNotMatch(h.status.textContent,/sensitive-test-message/);
    assert.equal(h.api.watchState.data,null);assert.equal(h.api.watchState.busy,false);
    assert.deepEqual(h.context.DATA,{untouched:true});
  }
});

test('market replay stops its next-day tally at the selected date and shares it with stage history',async()=>{
  const h=harness();await h.api.loadWatch();
  assert.match(h.body.innerHTML,/截至当天的 2 组相邻日评/);assert.match(h.body.innerHTML,/缩量占比升/);
  h.pick('day',days[1]);assert.match(h.body.innerHTML,/截至当天的 1 组相邻日评/);
  assert.doesNotMatch(h.body.innerHTML,/测试依据2/);assert.match(h.body.innerHTML,/测试依据1/);
  h.click({watch:'stage'});assert.match(h.body.innerHTML,/截至所选日的阶段变化/);
  assert.match(h.body.innerHTML,/缺前序/);assert.doesNotMatch(h.body.innerHTML,/<td>第三状态<\/td>/);
  h.click({watchDay:'0'});assert.match(h.body.innerHTML,/测试依据0/);
  h.click({watchDay:'99'});assert.equal(h.api.watchState.day,days[0]);
  h.click({watch:'gap'});assert.match(h.body.innerHTML,/截至当天的 0 组相邻日评/);
  assert.match(h.body.innerHTML,/样本不足/);
});

test('funds match both dates and verification status, keeping estimates separate from actual amounts',async()=>{
  const h=harness();h.hash('fund');await h.api.loadWatch();
  assert.match(h.body.innerHTML,/估算净流入 <b>\+4\.50 亿元/);assert.match(h.body.innerHTML,/已核净申赎 <b>待核/);
  assert.match(h.body.innerHTML,/DEMO-A/);assert.doesNotMatch(h.body.innerHTML,/WRONG-WINDOW|WRONG-STATUS/);
  assert.match(h.body.innerHTML,/核对份额/);assert.match(h.body.innerHTML,/缺申赎/);
  const d=fixture();d.etf.baskets=[];
  const empty=harness({doc:d});empty.hash('fund');await empty.api.loadWatch();
  assert.match(empty.body.innerHTML,/暂无可比组合/);
});

test('cash panel distinguishes zero and unknown, preserves observation and publication dates and escapes text',async()=>{
  const h=harness();h.hash('cash');await h.api.loadWatch();
  for(const label of ['政策到现金','企业回收周期','居民消费','住房、汇率与资金价格','缺凭据'])
    assert.ok(h.body.innerHTML.includes(label));
  assert.match(h.body.innerHTML,/待核<\/small><\/span><b>待核/);assert.match(h.body.innerHTML,/<b>0%<\/b>/);
  assert.match(h.body.innerHTML,/2024-04-02/);assert.match(h.body.innerHTML,/发布 2024-04-03/);
  assert.match(h.body.innerHTML,/演示&lt;说明&gt;/);
  assert.match(h.api.watchSeries({...series('r','缺失',null,'unknown'),date:null}),/缺观测日/);
  for(const bad of [null,'0',NaN,Infinity])assert.equal(h.api.watchNumber(bad),'待核');
});

test('source and mode filters preserve event grouping, raw ARGUS value and unknown-direction exclusion',async()=>{
  const h=harness();h.hash('views');await h.api.loadWatch();
  assert.match(h.body.innerHTML,/前瞻验证 <small>· 1 组事件 · 2 条判断/);
  assert.match(h.body.innerHTML,/历史回放 <small>· 2 条记录 · 不计入前瞻成绩/);
  assert.match(h.body.innerHTML,/新增&lt;假设&gt;/);
  h.pick('kind','historical');assert.match(h.body.innerHTML,/2 条记录 · 1 组事件/);
  h.pick('source','土狗');assert.match(h.body.innerHTML,/方向未明确，不计命中/);
  assert.match(h.body.innerHTML,/标的 \+5\.00%/);assert.doesNotMatch(h.body.innerHTML,/<dd>命中<\/dd>/);
  assert.match(h.body.innerHTML,/无可比基线或结果/);
  h.pick('source','ARGUS');assert.match(h.body.innerHTML,/value="ARGUS" selected>ARGUSX/);
  assert.match(h.body.innerHTML,/TEST-1/);assert.doesNotMatch(h.body.innerHTML,/TEST-0/);
  h.pick('kind','prospective');assert.match(h.body.innerHTML,/此范围尚无记录/);
  h.pick('unknown','anything');assert.equal(h.api.watchState.unknown,undefined);
});

test('missing day and incomplete horizon never count as hits, and 1/5/20 filters use their own results',async()=>{
  const h=harness();h.hash('views');await h.api.loadWatch();
  h.pick('kind','prospective');h.pick('source','十分吸引');
  assert.match(h.body.innerHTML,/缺 2024-04-03/);assert.match(h.body.innerHTML,/窗口结果<\/dt><dd>待核/);
  assert.doesNotMatch(h.body.innerHTML,/<dd>命中<\/dd>/);
  h.pick('window','20');assert.match(h.body.innerHTML,/待满窗/);assert.doesNotMatch(h.body.innerHTML,/<dd>命中<\/dd>/);
  h.pick('source','静观');h.pick('window','1');
  assert.match(h.body.innerHTML,/标的 -1\.00%/);assert.match(h.body.innerHTML,/新增误判/);
  h.pick('window','5');assert.match(h.body.innerHTML,/窗口结果<\/dt><dd>命中/);
  assert.match(h.body.innerHTML,/纠正原判断/);assert.match(h.body.innerHTML,/标的 \+5\.00%/);
});

function forwardSample(){
  const doc=fixture(),j=doc.journal,base=j.records[3];
  j.tracking={latest_close:days[1],calendar_gap:true,due:{}};
  const records=j.records.map(({source},i)=>{
    const id='view-'+i;
    j.tracking.due[id]={1:days[1],5:'2024-04-08',20:null};
    const unknown=i===2;
    const next={...base.windows[1],hit:unknown?null:i!==0,gain:unknown?null:i===0?-1:0};
    j.summary.prospective.by_source[source]={events:1,windows:windows(k=>({
      complete:k==='1'?1:0,unknown:0,pending:k==='1'?0:1,pairs:k==='1'&&!unknown?1:0,
      gain:k==='1'?next.gain:null,false_positive:k==='1'&&i===0?1:0,false_negative:0}))};
    return {...base,id,source,registered_at:'2024-04-01T16:05:06.123456Z',target:'示例标的',benchmark:'示例基准',
      assessment:unknown?'unknown':i===0?'matched':'not_matched',source_ref:'模拟<img>',increment:'演示推演 '+i,
      anchor:{...base.anchor,target:300,benchmark:100},session_count:1,
      windows:windows(k=>k==='1'?next:{...base.windows[20]})};
  });
  j.records=[...records,...j.records.slice(0,2)];
  return doc;
}

test('one shared forward market path, four assessments and verified dates are distinct from historical records',async()=>{
  const doc=forwardSample(),h=harness({doc});h.hash('views');await h.api.loadWatch();
  const page=()=>h.body.innerHTML;
  assert.equal((page().match(/class="rw-windows"/g)||[]).length,1);
  assert.match(page(),/前瞻验证 <small>· 1 组事件 · 4 条判断/);
  assert.equal((page().match(/<article>/g)||[]).length,4);
  assert.equal((page().match(/登记于 2024-04-02 00:05:06 北京时间/g)||[]).length,4);
  assert.match(page(),/示例标的能否跑赢示例基准/);
  assert.match(page(),/监测收盘至 2024-04-02 · 交易日历有缺口/);
  assert.match(page(),/第 1 个交易日<\/strong><small>2024-04-02<\/small><b>-1.00%/);
  assert.match(page(),/第 5 个交易日<\/strong><small>2024-04-08<\/small><b>待满窗/);
  assert.match(page(),/第 20 个交易日<\/strong><small>日历待核<\/small><b>待满窗/);
  assert.match(page(),/基准 0\.00%<br>相对 -1\.00 个百分点/);
  assert.match(page(),/模拟&lt;img&gt;/);assert.doesNotMatch(page(),/<img>|undefined|Invalid Date/);
  assert.match(page(),/不计入前瞻成绩/);
  h.pick('kind','prospective');assert.doesNotMatch(page(),/TEST-0|TEST-1/);
  h.pick('window','1');assert.match(page(),/事前样本统计 · 第 1 个交易日/);
  assert.match(page(),/未触发，标的未跑赢/);assert.match(page(),/方向未明确，不计命中/);
  assert.match(page(),/土狗<\/th><td>1<\/td><td>1<\/td><td>0<\/td><td>0<\/td><td>1<\/td><td>-1<\/td><td>1<\/td><td>0/);
  h.pick('source','十分吸引');assert.match(page(),/无可比样本/);
  assert.doesNotMatch(page(),/演示推演 [013]|<dd>命中<\/dd>/);
  h.pick('source','全部');h.pick('kind','historical');
  assert.doesNotMatch(page(),/事前样本统计|rw-windows|演示推演/);
  assert.deepEqual(h.calls,[['private/research-watch.json',true],[conditionPath,true],[checkpointPath,true]]);
});

function checkpoint(settled=true){
  return {version:1,mode:'observation_only',affects_score:false,affects_risk:false,affects_buy:false,
    rule:{id:'SP-M1223-20261225',operator:'>',index_code:'000300',breadth:'members.up > members.down',
      combination:'and',horizon:5,initial:'不支持',anchor_date:'2026-12-23',anchor_close:'200.00',
      threshold:'202.00',target_date:'2026-12-25',end_date:'2026-12-30',issued_at:'2026-12-23T15:30:00+08:00',
      registered_at:'2026-12-23T16:01:00+08:00'},
    status:settled?'settled':'pending',result:settled?{date:'2026-12-25',close:'202.01',up:150,down:149,flat:1,suspended:null,
      members:{date:'2026-12-25',up:150,down:149,flat:1,suspended:null},
      price_met:true,breadth_met:true,met:true,settled_at:'2026-12-25T17:00:00+08:00'}:null};
}
const clock=day=>Date.parse('2026-12-'+day+'T19:00:00+08:00');

test('the two-condition checkpoint is distinct from the older observation, scores and historical view',async()=>{
  const h=harness({doc:forwardSample(),condition:conditionSample,now:clock(24),checkpoint:()=>checkpoint(false)});
  h.hash('views');await h.api.loadWatch();
  assert.match(h.panel.innerHTML,/反方五日观察/);assert.match(h.panel.innerHTML,/2026-12-25/);
  assert.match(h.panel.innerHTML,/成分股上涨家数多于下跌家数/);assert.match(h.panel.innerHTML,/2026-12-30/);
  assert.match(h.panel.innerHTML,/样例观察/);assert.match(h.panel.innerHTML,/200\.00 点/);
  assert.match(h.body.innerHTML,/1 组事件 · 4 条判断/);
  assert.equal(h.calls.length,3);
  h.pick('source','静观');assert.doesNotMatch(h.body.innerHTML,/反方五日观察/);
  h.pick('kind','historical');h.pick('source','全部');assert.doesNotMatch(h.body.innerHTML,/反方五日观察/);
  assert.deepEqual(h.context.DATA,{untouched:true});
});

test('requires a strict close and more advancing than declining members, excluding flats and suspensions',async()=>{
  const d=checkpoint();
  const h=harness({now:clock(25),checkpoint:()=>d});
  h.hash('views');
  for(const [close,up,down,flat,suspended,price_met,breadth_met,met] of [
    ['202.01',150,149,1,null,true,true,true],['202.00',153,146,0,1,false,true,false],
    ['202.01',149,149,1,1,true,false,false],['201.99',100,200,0,null,false,false,false]]){
    Object.assign(d.result,{close,up,down,flat,suspended,price_met,breadth_met,met});
    Object.assign(d.result.members,{up,down,flat,suspended});
    await h.api.loadWatch(true);
    assert.match(h.panel.innerHTML,met?/两项均满足/:/未同时满足/);
    assert.ok(h.panel.innerHTML.includes(up+' 涨、'+down+' 跌、'+flat+' 平'));
    assert.match(h.panel.innerHTML,/六人会审回执待核/);
  }
  assert.equal(h.calls.filter(([p])=>p===panelPath).length,4);
  assert.equal(h.calls.filter(([p])=>p===endPath).length,0);
});

test('unverified, early or inconsistent checkpoints do not show a result or read a review',async()=>{
  for(const change of [d=>d.affects_buy=true,d=>d.affects_score=true,d=>d.affects_risk=true,d=>d.rule.operator='>=',
    d=>d.rule.combination='or',d=>d.rule.breadth='market',d=>d.rule.registered_at='2026-12-24T09:15:00+08:00',
    d=>d.rule.anchor_close='0.00',d=>d.rule.index_code='demo',d=>d.rule.target_date='2026-12-26',
    d=>d.result.members.date='2026-12-23',d=>d.result.date='2026-12-24',d=>d.result.down=148,d=>d.result.up=null,d=>d.result.flat=-1,
    d=>d.result.suspended=1,d=>d.result.price_met=false,d=>d.result.met=false,d=>d.result.settled_at='2026-12-25T14:59:59+08:00',
    d=>d.result.settled_at='2026-12-26T15:10:00+08:00']){
    const d=checkpoint();change(d);
    const h=harness({doc:forwardSample(),now:clock(25),condition:conditionSample,checkpoint:()=>d});
    h.hash('views');await h.api.loadWatch();
    assert.match(h.panel.innerHTML,/反方五日观察待核/,String(change));
    assert.match(h.panel.innerHTML,/样例观察/);assert.match(h.body.innerHTML,/1 组事件 · 4 条判断/);
    assert.equal(h.calls.length,3);
  }
});

test('six-person response and five-day outcome are optional, independently validated and escaped',async()=>{
  const d=checkpoint(),stamp='2026-12-25T17:30:00+08:00';
  const panel={marker:d.rule.id,started_at:stamp,completed_at:stamp,lead:'总控样例 <img> 五日弃权',bear:'独立意见 <b> 五日支持',
    replies:Object.fromEntries(['data','fund','rates','macro','bear'].map(k=>[k,{sha256:'b'.repeat(64),asked_at:stamp,replied_at:stamp}]))};
  // Digests of these synthetic objects use the archive's sorted, ASCII-only JSON encoding.
  const report={panel,condition_sha256:'7486cb73728fc2b5767d4c26c15bd419512dd90987a569109cfedb3d5f6041a5'};
  const end={date:d.rule.end_date,close:'200.00',beat_cash:false,return_pct:'0.0000',settled_at:'2026-12-30T16:50:00+08:00',
    mode:'observation_only',affects_score:false,affects_risk:false,affects_buy:false,marker:d.rule.id,
    condition_sha256:report.condition_sha256,initial_bear_correct:true,reversal_correct:false,
    followup:{timely:true,bear:{call:'支持',correct:false},lead:{call:'弃权',correct:null},review_sha256:'6c479a4bf7d4d5b0142a16b95a8194f6db1313c5a85df888094f028e72592268'}};
  const h=harness({now:clock(30),checkpoint:()=>d,panelReport:()=>report,outcome:()=>end});
  h.hash('views');await h.api.loadWatch();
  assert.match(h.panel.innerHTML,/总控样例 &lt;img&gt;/);assert.match(h.panel.innerHTML,/独立意见 &lt;b&gt;/);
  assert.doesNotMatch(h.panel.innerHTML,/<img>|NaN|Invalid|undefined/);
  assert.match(h.panel.innerHTML,/未跑赢无息现金/);
  assert.match(h.panel.innerHTML,/反方原判命中，五日反转未命中/);assert.match(h.panel.innerHTML,/反方未命中，总控弃权/);
  report.condition_sha256='0'.repeat(64);await h.api.loadWatch(true);
  assert.doesNotMatch(h.panel.innerHTML,/总控样例/);assert.match(h.panel.innerHTML,/未跑赢无息现金/);
  report.condition_sha256=end.condition_sha256;
  delete panel.replies.bear;end.beat_cash=true;end.initial_bear_correct=false;end.reversal_correct=true;end.close='201.00';end.return_pct='0.5000';
  await h.api.loadWatch(true);
  assert.doesNotMatch(h.panel.innerHTML,/总控样例/);assert.match(h.panel.innerHTML,/\+0\.50%，跑赢无息现金/);
  end.return_pct='0.0000';await h.api.loadWatch(true);
  assert.match(h.panel.innerHTML,/收盘待核/);assert.match(h.panel.innerHTML,/两项均满足/);
  assert.doesNotMatch(h.panel.innerHTML,/跑赢无息现金/);
});

test('checkpoint reads never follow a lock into the private review or outcome',async()=>{
  let finish;
  const h=harness({now:clock(30),checkpoint:()=>new Promise(resolve=>{finish=resolve;})});
  h.hash('views');const pending=h.api.loadWatch();await new Promise(resolve=>setImmediate(resolve));
  h.access.locked=true;finish(checkpoint());await pending;
  assert.equal(h.calls.length,3);assert.equal(h.panel.innerHTML,'');
});

function conditionSample(){
  return {version:1,affects_score:false,affects_risk:false,status:'pending',result:null,
    rule:{id:'sample',name:'样例观察 <img>',hypothesis:'示例条件 <b>待观察</b>',operator:'>',horizon:2,
      anchor_date:days[0],anchor_close:'200.00',issued_at:days[0]+'T17:00:00+08:00',target_date:days[2],threshold:'202.00'}};
}
test('optional condition is independent of the four registrations, source filters and replay',async()=>{
  const h=harness({doc:forwardSample(),condition:conditionSample});
  await h.api.loadWatch();
  assert.equal(h.calls.length,1);
  h.hash('views');await h.api.loadWatch();
  assert.match(h.panel.innerHTML,/样例观察 &lt;img&gt; .*待核收盘/);
  assert.match(h.panel.innerHTML,/第 2 个交易日（2024-04-03）沪深300 收盘须高于 <b>202\.00 点/);
  assert.match(h.panel.innerHTML,/相等不满足/);assert.match(h.panel.innerHTML,/不计入框架成绩/);
  assert.doesNotMatch(h.panel.innerHTML,/到期收盘|<img>|<b>待观察|NaN|undefined/);
  h.pick('source','静观');assert.doesNotMatch(h.body.innerHTML,/rw-condition/);
  h.pick('kind','historical');h.pick('source','全部');assert.doesNotMatch(h.body.innerHTML,/rw-condition/);
  h.pick('kind','prospective');assert.match(h.body.innerHTML,/样例观察/);
  assert.match(h.body.innerHTML,/1 组事件 · 4 条判断/);
  assert.equal(h.api.watchState.data.journal.records.length,6);
  assert.equal(h.calls.length,3);
});

test('fixed-date condition compares strictly and reports a signed gap and cumulative return',async()=>{
  const d=conditionSample(),h=harness({doc:forwardSample(),condition:()=>d});
  h.hash('views');d.status='settled';
  for(const [close,gap_points,return_pct,met,label] of [
      ['202.01','0.01','1.0050',true,'满足条件'],['202.00','0.00','1.0000',false,'未满足条件'],
      ['198.00','-4.00','-1.0000',false,'未满足条件']]){
    d.result={date:days[2],close,gap_points,return_pct,met};await h.api.loadWatch(true);
    const page=h.panel.innerHTML;
    assert.ok(page.includes('· '+label+'</small>'));assert.ok(page.includes('到期收盘 <b>'+close));
    assert.ok(page.includes((met?'+':'')+gap_points+' 点'));
    assert.ok(page.includes(Number(return_pct)>0?'+1.0':'-1.00%'));
  }
});

test('independent result errors never corrupt or hide the original journal',async()=>{
  let d;
  const h=harness({doc:forwardSample(),condition:()=>{if(!d)throw Error('sensitive');return d;}});
  h.hash('views');await h.api.loadWatch();
  assert.match(h.panel.innerHTML,/独立条件暂时无法核对/);assert.doesNotMatch(h.panel.innerHTML,/sensitive/);
  for(const mutate of [
      x=>x.affects_risk=true,x=>x.affects_score=true,x=>x.rule.operator='>=',x=>x.rule.anchor_close='0.00',
      x=>x.rule.issued_at=days[2]+'T16:00:00+08:00',x=>x.rule.target_date='invalid',
      x=>x.status='pending',x=>x.result=null,x=>x.result.met=true,x=>x.result.close=null,
      x=>x.result.gap_points='1.00',x=>x.result.return_pct='0.0000',x=>x.result.date=days[1]]){
    d={...conditionSample(),status:'settled',result:{date:days[2],met:false,close:'202.00',gap_points:'0.00',return_pct:'1.0000'}};
    mutate(d);await h.api.loadWatch(true);
    assert.match(h.panel.innerHTML,/独立条件暂时无法核对/,String(mutate));
    assert.match(h.body.innerHTML,/1 组事件 · 4 条判断/);
    assert.doesNotMatch(h.panel.innerHTML,/满足条件|到期收盘|样例观察/);
  }
});

test('a slow optional read does not block the journal or render across lock, identity or navigation',async()=>{
  for(const action of ['lock','token','tab']){
    let finish;
    const h=harness({doc:forwardSample(),condition:()=>new Promise(resolve=>{finish=resolve;})});
    h.hash('views');const pending=h.api.loadWatch();await new Promise(resolve=>setImmediate(resolve));
    assert.match(h.body.innerHTML,/1 组事件 · 4 条判断/);
    await h.api.loadWatch();assert.equal(h.calls.length,3);
    if(action==='lock')h.access.locked=true;
    if(action==='token')h.context.ghToken='session-b';
    if(action==='tab')h.click({watch:'gap'});
    finish(conditionSample());await pending;
    assert.equal(h.panel.innerHTML,'');assert.doesNotMatch(h.body.innerHTML,/样例观察/);
  }
});

test('a different starting price or a missing close cannot inherit another source’s window',async()=>{
  const doc=forwardSample(),j=doc.journal;
  j.records[1].anchor.target=299;
  j.records[2].windows[1]={status:'unknown',missing_dates:[days[1]],hit:null,gain:null};
  const h=harness({doc});h.hash('views');await h.api.loadWatch();
  assert.equal((h.body.innerHTML.match(/class="rw-windows"/g)||[]).length,3);
  h.pick('source','十分吸引');h.pick('window','1');
  assert.match(h.body.innerHTML,/缺 2024-04-02/);
  assert.doesNotMatch(h.body.innerHTML,/-1\.00%|<dd>命中<\/dd>/);
});

test('only credential-free HTTPS source links are actionable, and arbitrary labels are escaped',()=>{
  const {api}=harness();
  assert.match(api.watchLink(evidence),/href="https:\/\/fixture\.example\/table\?a=1&amp;b=2"/);
  assert.match(api.watchLink(evidence),/rel="noreferrer noopener"/);
  for(const unsafe of ['http://fixture.example','javascript:alert(1)','file:///fixture','https://u:p@fixture.example','<img src=x>'])
    assert.doesNotMatch(api.watchLink(unsafe),/<a |<img /);
  assert.equal(api.watchLink(null),'');
});
