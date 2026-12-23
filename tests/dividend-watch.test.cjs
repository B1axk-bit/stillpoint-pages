'use strict';
// Synthetic observations only. No credentials, network, portfolio or review writes.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const file='private/dividend-watch.json';
const codes=['000922','H30269','930955'],day='2024-04-03';
function fixture(){
  const cell=(value,unit='%',status='ok')=>({status,date:value==null?null:day,value,unit,
    detail:'示例统计 <em>测试</em>',source:'https://fixture.example/sample'});
  const indices=codes.map((code,i)=>({name:['红利甲','低波乙','低波丙'][i],code,metrics:{
    yield:cell(80+i,'%','partial'),spread:cell(.84,'百分点'),strength:cell(i-1,'百分点'),
    etf:cell(null,'%','pending'),coverage:{...cell(91,'%','partial'),sample_pct:58},
    industry:{...cell(38),bank_pct:12.75},correlation:cell(.625,'')
  }}));
  const windows=[20,60,120].map(horizon=>({horizon,status:'pending',progress:0,date:null,rows:[]}));
  return {schema:1,mode:'simulation_only',affects_score:false,affects_risk:false,checked_at:day+'T16:45:11+08:00',
    as_of:day,gaps:['演示资料 <img src=x>'],indices,cohorts:[{anchor:day,registered_at:day+'T16:45:11+08:00',
    weight:15,thesis:'对照组 <script> 示例',windows}]};
}
function complete(){
  const d=fixture(),c=d.cohorts[0],w=c.windows[0];
  c.anchor='2024-03-06';c.registered_at=c.anchor+'T19:00:00+08:00';
  c.windows.forEach(r=>r.progress=20);
  Object.assign(w,{status:'complete',date:day,rows:['000300',...codes,'cash'].map((code,i)=>({
    code,return_pct:i+2,drawdown_pct:i-9,excess_pp:i,drawdown_improvement_pp:i}))});
  c.windows[1].status='gap';
  return d;
}
function harness(read=()=>fixture()){
  const listeners={},calls=[],routes=[];
  const node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),nav=node(),status=node();
  const slots={'#rw-body':body,'#rw-nav':nav,'#rw-status':status,'#app':{classList:{contains:()=>ctx.locked}},
    '#p-research':{addEventListener:(k,f)=>{listeners[k]=f;}}};
  const ctx={STORE:'github',ghToken:'demo',locked:false,URL,$:s=>slots[s],go:v=>routes.push(v),
    window:{location:{hash:'#dividend'},addEventListener:(k,f)=>{listeners[k]=f;}},
    ghFile:async(...args)=>{calls.push(args);return {text:JSON.stringify(await read(...args))};}};
  const api=vm.runInNewContext(source+'\n({watchHash,loadWatch,dividendWatch,breadthWatch,csiWatch,watchState})',ctx);
  return {api,calls,routes,body,nav,status,ctx,click:watch=>listeners.click({target:{closest:()=>({dataset:{watch}})}})};
}

test('read the dividend simulation only on its own route, after authentication and once per identity',async()=>{
  const h=harness();
  h.ctx.locked=true;h.api.watchHash();await h.api.loadWatch();
  assert.deepEqual(h.routes,[]);assert.deepEqual(h.calls,[]);
  h.ctx.locked=false;h.api.watchHash();await h.api.loadWatch();await h.api.loadWatch();
  assert.deepEqual(h.routes,['research']);assert.deepEqual(h.calls,[[file,true]]);
  assert.match(h.nav.innerHTML,/data-watch="dividend" aria-pressed="true">红利模拟/);
  assert.match(h.status.textContent,/不触发买入提醒，不改变评分与风险档/);
  for(const k of ['csiWatch','watchState','breadthWatch'])assert.equal(h.api[k].data,null);
  const view=h.body.innerHTML;
  for(const s of ['红利甲','低波乙','低波丙','股息率历史分位','部分核实','十年国债收益率','0.84','全收益差','+1.00',
    'ETF 份额变动','分红覆盖','样本占 58.00%','行业集中度','银行 12.75%','相关系数','0.625','前瞻验证','0 / 20','0 / 60','0 / 120','fixture.example',
    '待满窗','&lt;script&gt;','&lt;em&gt;','&lt;img src=x&gt;'])assert.ok(view.includes(s),s);
  assert.equal((view.match(/summary class="rw-div-grid"/g)||[]).length,7);
  assert.equal((view.match(/<progress /g)||[]).length,3);
  assert.doesNotMatch(view,/<script>|<img src=|<em>|NaN|undefined|<table>|回撤改善|已到期/);
  h.ctx.ghToken='';await h.api.loadWatch();assert.equal(h.calls.length,1);assert.equal(h.body.innerHTML,'');
  h.ctx.ghToken='new';await h.api.loadWatch();assert.equal(h.calls.length,2);
});

test('gaps and out-of-range numbers stay separate from observed zeroes',async()=>{
  const d=fixture(),h=harness(()=>d),m=d.indices[1].metrics;
  m.spread.value=Infinity;m.industry.value=0;m.correlation.value=1.001;m.etf.value=299;
  m.coverage.date='2024-04-04';m.coverage.value=211;
  m.strength.source='javascript:alert(1)';m.yield.value=-5;
  await h.api.loadWatch();
  assert.match(h.body.innerHTML,/<b>0\.00<\/b>/);
  assert.match(h.body.innerHTML,/<b>待核<\/b>/);
  assert.doesNotMatch(h.body.innerHTML,/1\.001|211\.00|299\.00|-5\.00|javascript:|Infinity/);
  d.cohorts=[];await h.api.loadWatch(true);assert.match(h.body.innerHTML,/尚无已登记/);
});

test('only matured and reconciled windows display full index, dividend and cash results',async()=>{
  const d=complete(),h=harness(()=>d);
  await h.api.loadWatch();
  const result=h.body.innerHTML;
  for(const s of ['20 / 20','20 / 60','20 / 120','已到期','待核','沪深300 基准','无息现金','+6.00%','-5.00%','回撤改善（百分点）'])assert.ok(result.includes(s),s);
  assert.equal((result.match(/<table>/g)||[]).length,1);
  for(const change of [w=>w.progress=1,w=>w.date='2024-04-04',w=>w.rows.pop(),w=>w.rows[1].drawdown_pct=2,
    w=>w.rows[2].drawdown_improvement_pp=-6,w=>w.rows[1].excess_pp=null,w=>w.rows[1].code='TEST']){
    const doc=complete();change(doc.cohorts[0].windows[0]);
    const u=harness(()=>doc);await u.api.loadWatch();
    assert.doesNotMatch(u.body.innerHTML,/<table>|已到期/);assert.match(u.body.innerHTML,/记录待核/);
    assert.match(u.body.innerHTML,/股息率历史分位/);
  }
  d.cohorts.unshift(fixture().cohorts[0]);await h.api.loadWatch(true);
  assert.match(h.body.innerHTML,/0 \/ 20.*较早登记.*20 \/ 20/);
});

test('wrong identity, live mode, invalid dates and late reads stay isolated',async()=>{
  for(const change of [d=>d.mode='live',d=>d.affects_score=true,d=>d.affects_risk=true,d=>d.schema=0,
    d=>d.checked_at=day+'T10:00:01+08:00',d=>d.checked_at='2039-04-03T16:45:11+08:00',d=>d.indices.pop(),
    d=>d.indices[0].code='OTHER',d=>d.indices[1].code=codes[0]]){
    const d=fixture(),h=harness(()=>d);await h.api.loadWatch();
    change(d);await h.api.loadWatch(true);
    assert.equal(h.body.innerHTML,'');assert.equal(h.api.dividendWatch.data,null);
    assert.match(h.status.textContent,/其他观察可继续查看/);assert.match(h.nav.innerHTML,/data-watch="views"/);
  }
  for(const change of ['locked','token','other']){
    let resolve;
    const h=harness(k=>k===file?new Promise(r=>{resolve=r;}):null);
    const reading=h.api.loadWatch();await h.api.loadWatch(true);assert.equal(h.calls.length,1);
    if(change==='locked')h.ctx.locked=true;
    if(change==='token')h.ctx.ghToken='new';
    if(change==='other')h.click('views');
    resolve(fixture());await reading;
    assert.equal(h.api.dividendWatch.data,null);assert.doesNotMatch(h.body.innerHTML,/股息率历史分位/);
  }
});
