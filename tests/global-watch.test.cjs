'use strict';
// Synthetic private file only. A login or a network connection is never required.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const input='private/global-watch.json';
const southPath='private/southbound.json';
function flow(){
  return {schema:1,status:'ok',source:'HKEX',day:'2024-04-03',unit:'亿港元',checked_at:'2024-04-03T18:20:00+08:00',
    buy:20.1,sell:16.5,net:3.6,sh:4.6,sz:-1,affects_buy:false,affects_risk:false,affects_score:false};
}
function sample(){
  const day='2024-04-03',registered='2024-03-25',updated_at='2024-04-03T14:00:00Z';
  const roles=['lead','data','rates','fund','macro','bear'];
  const rows=['CSI300','SPX','NDX','HSI','HSTECH'].map((symbol,i)=>({
    symbol,day,currency:['CNY','USD','USD','HKD','HKD'][i],close:12345.67,d1:-.6,d5:i===2?0:-1.37,
    d20:12.84-i*6,cny20:i===4?null:12.84-i*6,rank:i===4?null:i+1,dd20:-7.297,vol20:23.2,signal:i<3?'pass':'no'}));
  const stats=n=>({settled:n,paired:n,improved:n?2:0,worsened:n?1:0,delta:n?100/n:null,
    roles:Object.fromEntries([...roles,'prior'].map(k=>[k,{count:n,hits:Math.floor(n*.7),abstain:0}]))});
  const market=(symbol,n)=>({
    symbol,day,group:symbol==='SPX'?'ARGUS 主研，十分吸引和土狗交叉核验':'十分吸引主研，土狗协同，ARGUS 复核',
    gaps:n?[]:['外汇缺口 <img>'],request:n?{kind:'divergence',day,opens_at:'2024-04-04T13:30:00Z'}:null,
    baseline:{day,settled:n,count:n,hits:Math.floor(n*.7),signal:'pass'},
    latest:n?{day:registered,prior:'no',votes:Object.fromEntries(roles.map(k=>[k,{vote:k==='bear'?'no':'yes',reason:'测试依据 <script>',invalid:'若修正条件成立'}])),
      outcomes:{1:{date:'2024-03-26',state:'settled',ret:0,cny:null},5:{date:'2024-04-02',state:'gap'},20:{date:'2024-04-23',state:'pending'}}}:null,
    stats:{1:stats(n?15:0),5:stats(n),20:stats(0)},milestones:[10,20,30,60].map(target=>({
      target,remaining:Math.max(0,target-n),completed_at:target<=n?updated_at:null,delta:target<=n?10:null}))});
  return {schema:'global-watch-v1',simulation:true,affects_buy:false,affects_risk:false,affects_score:false,updated_at,
    markets:{US:market('SPX',12),HK:market('HSI',0)},comparison:{rows,note:'演示对照 <a>',week:{as_of:day,lines:['示例本期 <img>'],previous:{as_of:'2024-03-29',lines:['示例上期 <script>']}}}};
}
function harness(hash='#global'){
  const reads=[],routes=[],handlers={},data=sample(),south=flow(),node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),nav=node(),status=node(),scope={hidden:true,querySelectorAll:()=>[]};
  const nodes={'#app':{classList:{contains:()=>ctx.locked}},'#p-research':{classList:{contains:k=>k==='on'},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    '#rw-body':body,'#rw-nav':nav,'#rw-status':status,'#rw-team-scope':scope};
  const ctx={$:k=>nodes[k],go:k=>routes.push(k),window:{location:{hash},document:{visibilityState:'visible'},setInterval:fn=>{handlers.tick=fn;},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    STORE:'github',ghToken:'test',locked:false,ghFile:async k=>{reads.push(k);return {text:JSON.stringify(k===southPath?south:data)};}};
  const api=vm.runInNewContext(source+'\n({watchHash,loadWatch,watchState,teamWatch,globalWatch})',ctx);
  return {body,nav,status,scope,reads,routes,handlers,data,south,ctx,api,
    pick:n=>handlers.change({target:{value:String(n),dataset:{watchPick:'globalHorizon'}}}),
    load:()=>api.loadWatch(true),route:key=>{ctx.window.location.hash='#'+key;api.watchHash();}};
}
test('global research is a separate read-only team view and needs an unlocked private session',async()=>{
  const h=harness('#team');assert.equal(h.api.watchState.global,false);h.ctx.locked=true;
  h.route('global');await h.load();assert.deepEqual(h.routes,[]);assert.deepEqual(h.reads,[]);
  h.ctx.locked=false;h.route('global');h.ctx.ghToken='';await h.load();assert.deepEqual(h.reads,[]);
  h.ctx.ghToken='active';await h.load();await h.api.loadWatch();
  assert.deepEqual(h.reads,[input,southPath]);assert.equal(h.scope.hidden,false);assert.equal(h.api.teamWatch.data,null);
  assert.match(h.nav.innerHTML,/data-watch="team" aria-pressed="true"/);
  assert.match(h.status.textContent,/美港模拟/);assert.match(h.body.innerHTML,/跨市场研究/);
  h.ctx.ghToken='';await h.api.loadWatch();assert.equal(h.body.innerHTML,'');assert.equal(h.api.globalWatch.data,null);
  h.route('team');assert.equal(h.api.watchState.global,false);
});
test('paired five-day cohorts, research answers and FX gaps stay separate across windows and markets',async()=>{
  const h=harness();await h.load();
  for(const s of ['五日有效配对 12 组','距 20 组复盘还差 8 组','距 10 组复盘还差 10 组','改对 2','改错 1','阶段复盘记录 · 1 期',
    '会前总控','会后总控','独立反方','支持上涨','到期缺价','待满窗','0.00%','人民币排名待核','&lt;img&gt;','&lt;script&gt;','&lt;a&gt;'])assert.ok(h.body.innerHTML.includes(s),s);
  assert.doesNotMatch(h.body.innerHTML,/<script|<img|data-choice|undefined|NaN|0 \/ 0/);
  h.pick(1);assert.match(h.body.innerHTML,/同场配对 15 组/);assert.match(h.body.innerHTML,/距 20 组复盘还差 8 组/);
  h.pick(20);assert.match(h.body.innerHTML,/20 日会审前后/);assert.doesNotMatch(h.body.innerHTML,/同场配对/);
  assert.equal(h.api.teamWatch.horizon,5);assert.deepEqual(h.reads,[input,southPath]);
});
test('unverified progress, out-of-range votes and invalid prices never become valid samples',async()=>{
  const h=harness(),m=h.data.markets.US;
  m.milestones[0].remaining=5;m.stats[5].roles.fund.hits=88;
  h.data.comparison.rows[1].close=null;h.data.comparison.rows[1].cny20=99;
  await h.load();assert.match(h.body.innerHTML,/五日复盘进度待核/);
  assert.match(h.body.innerHTML,/土狗研究<\/th><td colspan="3">待核/);assert.doesNotMatch(h.body.innerHTML,/88 \/|99\.00%/);
  assert.match(h.body.innerHTML,/距 10 组复盘还差 10 组/);
  for(const bad of [{schema:'demo'},{simulation:false},{affects_buy:true},{affects_score:true},{affects_risk:true},{comparison:{rows:[{symbol:'SPX'},{symbol:'SPX'}]}}]){
    Object.assign(h.data,sample(),bad);await h.load();assert.equal(h.body.innerHTML,'');assert.match(h.status.textContent,/暂无法核对/);
  }
});
test('late replies cannot replace newer data or cross session and route boundaries',async()=>{
  for(const mode of ['switch','lock','logout','reread']){
    const h=harness(),read=h.ctx.ghFile;let release;
    h.ctx.ghFile=()=>new Promise(resolve=>{release=()=>resolve({text:JSON.stringify(h.data)});});
    const old=h.load();
    if(mode==='switch')h.route('team');
    if(mode==='lock')h.ctx.locked=true;
    if(mode==='logout')h.ctx.ghToken='changed';
    if(mode==='reread'){h.ctx.ghFile=read;await h.load();h.data.comparison.note='stale';}
    release();await old;
    if(mode==='reread'){assert.match(h.body.innerHTML,/演示对照/);assert.doesNotMatch(h.body.innerHTML,/stale/);}
    else {assert.equal(h.api.globalWatch.data,null);assert.equal(h.body.innerHTML,'');}
  }
});
test('relative tech and FX correlation need enough contemporaneous ranges; frozen reviews escape private text',async()=>{
  const h=harness(),d=h.data;
  d.comparison.spreads={US:{d5:2.7,d20:-4.6},HK:{d5:0,d20:null}};
  d.markets.US.sources={SPX:'source <img>',NDX:'index',fx:'FX source'};
  d.comparison.correlations=[{a:'HSI',b:'SPX',n:60,value:-.36,through:'2024-04-01'},{a:'CSI300',b:'HSI',n:19,value:.98},
    {a:'CSI300',b:'SPX',n:23,value:-3}];
  const first=d.markets.US.milestones[0];first.note='阶段记录 <img>';
  first.stats={...d.markets.US.stats[5],paired:10,prior_accuracy:50,after_accuracy:60,bear:{dissent:5,corrected:3,missed:1}};
  await h.load();
  for(const s of ['source &lt;img&gt;','截至 2024-04-01','-0.36','+2.70','-4.60','阶段记录 &lt;img&gt;','同场配对 10 组','会前 50.0%，会后 60.0%','采纳后改对 3 场'])assert.ok(h.body.innerHTML.includes(s),s);
  assert.doesNotMatch(h.body.innerHTML,/<img|\+0\.98|>-3\.00</);
});
test('weekly mechanical comparison uses the same private file and only displays a valid previous period',async()=>{
  const h=harness(),c=h.data.comparison;
  await h.load();assert.deepEqual(h.reads,[input,southPath]);
  for(const s of ['本周跨市场观察','不计入会审成绩','本期 · 2024-04-03','上期 · 2024-03-29','示例本期 &lt;img&gt;','示例上期 &lt;script&gt;'])assert.ok(h.body.innerHTML.includes(s),s);
  assert.doesNotMatch(h.body.innerHTML,/<img|<script/);
  c.week.previous.as_of=c.week.as_of;await h.load();assert.doesNotMatch(h.body.innerHTML,/示例上期/);
  c.week.previous=null;await h.load();assert.match(h.body.innerHTML,/本周跨市场观察/);assert.doesNotMatch(h.body.innerHTML,/上期 ·/);
  for(const invalid of [null,{as_of:'bad',lines:['bad']},{as_of:'2024-04-03',lines:[null]}]){
    c.week=invalid;await h.load();assert.doesNotMatch(h.body.innerHTML,/本周跨市场观察/);
    assert.match(h.body.innerHTML,/科技相对表现与市场相关性/);
  }
});
test('separate score and local price dates, dated flows, directions and real zeros',async()=>{
  const h=harness();
  h.ctx.DATA=Object.freeze({generated:'2024-04-01 21:30'});
  await h.load();
  assert.match(h.status.textContent,/整版计分日 2024-04-01/);
  assert.match(h.body.innerHTML,/gw-close">12,345.67/);
  assert.match(h.body.innerHTML,/南向资金 · 净买入.*data-flow="buy">3.60 亿港元/);
  assert.match(h.body.innerHTML,/沪市净买入 \+4.60/);
  assert.match(h.body.innerHTML,/深市净买入 -1.00/);
  Object.assign(h.south,{net:-4,day:'2024-04-02',sh:null,sz:null,buy:null,sell:null,source:'HKEX <img>'});
  await h.load();
  assert.match(h.body.innerHTML,/净卖出.*data-flow="sell">4.00 亿港元/);
  assert.match(h.body.innerHTML,/2024-04-02 · 上期数据/);assert.match(h.body.innerHTML,/买入 待核/);
  assert.match(h.body.innerHTML,/HKEX &lt;img&gt;/);assert.doesNotMatch(h.body.innerHTML,/<img/);
  Object.assign(h.south,{net:0,day:'2024-04-03'});
  await h.load();assert.match(h.body.innerHTML,/买卖持平.*data-flow="flat">0.00 亿港元/);
});
test('incomplete, inconsistent or unavailable flow never suppresses indices or invents a net amount',async()=>{
  const h=harness();
  for(const partial of [{net:null},{day:'2024-04-04'},{sh:7.2},{buy:27.1},{affects_score:true},{status:'pending'},{unit:null},{checked_at:'invalid'}]){
    Object.assign(h.south,flow(),partial);
    await h.load();assert.match(h.body.innerHTML,/当日净买入待核/);
    assert.doesNotMatch(h.body.innerHTML,/data-flow=/);assert.match(h.body.innerHTML,/恒生科技/);
  }
  const read=h.ctx.ghFile;
  h.ctx.ghFile=k=>k===southPath?Promise.reject(Error('unavailable')):read(k);
  await h.load();assert.match(h.body.innerHTML,/当日净买入待核/);assert.match(h.body.innerHTML,/标普500/);
});
test('a delayed secondary read cannot cross a market view or login',async()=>{
  for(const mode of ['switch','lock','logout']){
    const h=harness(),read=h.ctx.ghFile;let release;
    h.ctx.ghFile=k=>k===southPath?new Promise(ok=>{release=()=>ok({text:JSON.stringify(h.south)});}):read(k);
    const old=h.load();await new Promise(r=>setImmediate(r));
    assert.match(h.body.innerHTML,/恒生指数/);
    if(mode==='switch')h.route('team');
    if(mode==='lock')h.ctx.locked=true;
    if(mode==='logout')h.ctx.ghToken='changed';
    release();await old;
    assert.equal(h.api.globalWatch.south,undefined);
    assert.doesNotMatch(h.body.innerHTML,/data-flow=/);
  }
});
test('visible cross-market screens recheck on resume and while left open, never while locked or hidden',async()=>{
  const h=harness();await h.load();
  h.api.globalWatch.loadedAt=Date.now()-45000;
  await h.handlers.tick();assert.equal(h.reads.length,2);
  h.data.comparison.rows[1].close=32345.67;
  await h.handlers.pageshow();assert.equal(h.reads.length,4);
  assert.match(h.body.innerHTML,/32,345.67/);
  h.api.globalWatch.loadedAt=0;
  h.ctx.window.document.visibilityState='hidden';await h.handlers.tick();assert.equal(h.reads.length,4);
  h.ctx.window.document.visibilityState='visible';await h.handlers.tick();assert.equal(h.reads.length,6);
  h.api.globalWatch.loadedAt=0;h.ctx.locked=true;await h.handlers.tick();assert.equal(h.reads.length,6);
});
