'use strict';
// Only the admin code and synthetic fixtures enter this offline VM.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const start=html.indexOf('// Research watch:'),end=html.indexOf('// End research watch',start);
assert.ok(start>=0&&end>start);
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.slice(start,end);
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

function harness({locked=false,read,doc=fixture()}={}){
  const calls=[],routes=[],handlers={},access={locked};
  const node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),nav=node(),status=node();
  const slots={'#p-research':{addEventListener:(k,fn)=>{handlers[k]=fn;}},'#app':{classList:{contains:k=>k==='locked'&&access.locked}},
    '#rw-body':body,'#rw-nav':nav,'#rw-status':status};
  const context={URL,STORE:'github',ghToken:'session-a',DATA:Object.freeze({untouched:true}),
    $:s=>slots[s],go:tab=>routes.push(tab),
    ghFile:async (...args)=>{calls.push(args);return read?read():{text:JSON.stringify(doc)};},
    window:{location:{hash:'#gap'},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    document:{addEventListener:()=>assert.fail('scope listeners to the research pane')}};
  const api=vm.runInNewContext(source+'\n({loadWatch,watchLink,watchState,watchSeries,watchNumber});',context);
  const click=dataset=>handlers.click({target:{closest:sel=>sel==='#p-research button'?{dataset}:null}});
  const pick=(watchPick,value)=>handlers.change({target:{dataset:{watchPick},value}});
  const hash=k=>{context.window.location.hash='#'+k;handlers.hashchange();};
  return {api,body,nav,status,calls,routes,access,context,click,pick,hash};
}

test('locked route, refresh and initial render make no private reads',async()=>{
  const h=harness({locked:true});
  assert.equal(h.calls.length,0);
  h.hash('views');await h.api.loadWatch();await h.api.loadWatch(true);
  assert.equal(h.calls.length,0);assert.deepEqual(h.routes,[]);
  assert.equal(h.body.innerHTML,'');assert.equal(h.api.watchState.data,null);
  assert.match(html,/if\s*\(tab === "research"\) loadWatch\(\)/);
});

test('one unlocked read is lazy, cached across all views, and isolated from the decision queue',async()=>{
  const h=harness();
  assert.equal(h.calls.length,0);await h.api.loadWatch();
  const before=JSON.stringify(h.api.watchState.data);
  for(const [key,label] of Object.entries(captions)){
    h.click({watch:key});await h.api.loadWatch();
    assert.match(h.nav.innerHTML,new RegExp('data-watch="'+key+'" aria-pressed="true">'+label));
    assert.equal((h.nav.innerHTML.match(/aria-pressed="true"/g)||[]).length,1);
    assert.ok(h.body.innerHTML.length>100);
  }
  assert.deepEqual(h.calls,[['private/research-watch.json',true]]);
  assert.match(h.status.textContent,/独立观察/);
  assert.equal(before,JSON.stringify(h.api.watchState.data));
  assert.deepEqual(h.context.DATA,{untouched:true});
  await h.api.loadWatch(true);assert.equal(h.calls.length,2);
});

test('only the five recognized hashes open the research tab, including deep links',async()=>{
  const h=harness();
  for(const key of ['constructor','__proto__','unknown','', 'stage?x=1'])h.hash(key);
  assert.deepEqual(h.routes,[]);
  for(const k of Object.keys(captions)){
    h.hash(k);assert.equal(h.api.watchState.mode,k);assert.equal(h.routes.at(-1),'research');
    await h.api.loadWatch();assert.match(h.nav.innerHTML,new RegExp('data-watch="'+k+'" aria-pressed="true"'));
  }
  assert.equal(h.routes.length,5);assert.equal(h.calls.length,1);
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
  assert.match(h.body.innerHTML,/4 条记录 · 2 组事件/);assert.match(h.body.innerHTML,/事前登记共 1 组/);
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

test('only credential-free HTTPS source links are actionable, and arbitrary labels are escaped',()=>{
  const {api}=harness();
  assert.match(api.watchLink(evidence),/href="https:\/\/fixture\.example\/table\?a=1&amp;b=2"/);
  assert.match(api.watchLink(evidence),/rel="noreferrer noopener"/);
  for(const unsafe of ['http://fixture.example','javascript:alert(1)','file:///fixture','https://u:p@fixture.example','<img src=x>'])
    assert.doesNotMatch(api.watchLink(unsafe),/<a |<img /);
  assert.equal(api.watchLink(null),'');
});
