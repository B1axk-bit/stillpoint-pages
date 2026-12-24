'use strict';
// Synthetic private file only. A login or a network connection is never required.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const input='private/tech-watch.json';
function sample(){
  const day='2024-04-03',updated_at='2024-04-03T14:00:00Z',roles=['lead','data','rates','fund','macro','bear'];
  const outcomes={20:{state:'settled',date:'2024-03-06',ret:2.13,bench:2.13,excess:0},
    60:{state:'pending',date:'2024-04-30'},120:{state:'pending',date:null}};
  const latest_panel={day:'2024-02-05',prior:'no',outcomes,votes:Object.fromEntries(
    roles.map(k=>[k,{vote:k==='bear'?'no':'yes',reason:'示例依据 <script>',invalid:'等待交付数据'}]))};
  const current={day,signal:'no',outcomes:{20:{state:'review'},60:{state:'gap',date:'2024-04-03'},120:{state:'pending',date:null}}};
  const symbols=Array.from({length:12},(_,i)=>{
    const j=i%3,market=['US','HK','CN'][j],symbol=market+i,name='示例公司'+(i+1);
    const facts=[{symbol,name,metric:'revenue',period:'2023-12-31',months:3,published:'2024-02-06',yoy:+23.32,source:'https://example.org/report'}];
    return {symbol,name,market,group:['云平台','设备与制造'][i%2],currency:['USD','HKD','CNY'][j],day,source:'模拟行情',
      close:243.3,benchmark:['NDX','HSTECH','000993'][j],d20:12.34-i*3,bench20:-1.56,excess20:13.90-i*3,d60:33.04,bench60:22.01,excess60:11.03,
      signal:['yes','no','pass'][j],gaps:i?[]:['示例缺口 <img>'],facts,current,registered:1,meetings:i?0:1,latest_panel:i?null:latest_panel};
  });
  const chains=['support','mixed','weak','gap'].map((state,i)=>({name:'链路示例 '+i,state,question:'上下游是否一致？',
    summary:'结合上下游披露核对 <a>',invalid:'两侧同时转弱',observations:state==='gap'?[]:[...symbols[0].facts,...symbols[1].facts]}));
  const stats=n=>({settled:n,dates:n,paired:n,improved:n?2:0,worsened:n?1:0,delta:n?100/n:null,baseline:{count:n*2,hits:n,abstain:0},
    roles:Object.fromEntries([...roles,'prior'].map(k=>[k,{count:n,hits:Math.floor(n*.7),abstain:0}]))});
  return {schema:'tech-watch-v1',simulation:true,affects_buy:false,affects_risk:false,affects_score:false,updated_at,
    symbols,chains,stats:{20:stats(16),60:stats(10),120:stats(0)},request:{symbol:'US0',day,opens_at:'2024-04-04T13:30:00Z'},gaps:['尚缺一项数据']};
}
function harness(hash='#tech'){
  const reads=[],routes=[],handlers={},data=sample(),node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),nav=node(),status=node(),scope={hidden:true,querySelectorAll:()=>[]};
  const nodes={'#app':{classList:{contains:()=>ctx.locked}},'#p-research':{addEventListener:(k,fn)=>{handlers[k]=fn;}},
    '#rw-body':body,'#rw-nav':nav,'#rw-status':status,'#rw-team-scope':scope};
  const ctx={URL,$:k=>nodes[k],go:k=>routes.push(k),window:{location:{hash},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    STORE:'github',ghToken:'test',locked:false,ghFile:async k=>{reads.push(k);return {text:JSON.stringify(data)};}};
  const api=vm.runInNewContext(source+'\n({watchHash,loadWatch,watchState,teamWatch,globalWatch,techWatch})',ctx);
  return {body,nav,status,scope,reads,routes,handlers,data,ctx,api,
    pick:(key,v)=>handlers.change({target:{value:String(v),dataset:{watchPick:key}}}),
    pane:k=>handlers.click({target:{closest:()=>({dataset:{techPane:k}})}}),
    load:()=>api.loadWatch(true),route:key=>{ctx.window.location.hash='#'+key;api.watchHash();}};
}
test('technology needs a private login and reads one isolated simulation file',async()=>{
  const h=harness('#team');h.ctx.locked=true;
  h.route('tech');await h.load();assert.deepEqual(h.routes,[]);assert.deepEqual(h.reads,[]);
  h.ctx.locked=false;h.route('tech');h.ctx.ghToken='';await h.load();assert.deepEqual(h.reads,[]);
  h.ctx.ghToken='active';await h.load();await h.api.loadWatch();
  assert.deepEqual(h.reads,[input]);assert.equal(h.scope.hidden,false);
  assert.equal(h.api.teamWatch.data,null);assert.equal(h.api.globalWatch.data,null);
  assert.match(h.nav.innerHTML,/data-watch="team" aria-pressed="true"/);assert.match(h.status.textContent,/全球科技模拟/);
  h.ctx.ghToken='';await h.api.loadWatch();assert.equal(h.body.innerHTML,'');assert.equal(h.api.techWatch.data,null);
  h.route('global');assert.equal(h.api.watchState.tech,false);assert.equal(h.api.watchState.global,true);
});
test('when opened again, technology refreshes a dated quote independently of scoring and preserves filters',async()=>{
  const h=harness();
  h.ctx.DATA=Object.freeze({generated:'2024-04-02 21:44'});
  await h.load();h.pick('techMarket','US');
  assert.match(h.status.textContent,/整版计分日 2024-04-02/);
  assert.match(h.body.innerHTML,/243.30 USD/);
  h.data.symbols[0].close=248.65;
  h.api.techWatch.loadedAt=Date.now()-45000;
  await h.api.loadWatch();
  assert.deepEqual(h.reads,[input,input]);
  assert.match(h.body.innerHTML,/248.65 USD/);
  assert.doesNotMatch(h.body.innerHTML,/data-ticker="HK/);
  assert.equal(h.api.techWatch.market,'US');
  assert.equal(h.ctx.DATA.generated,'2024-04-02 21:44');
});
test('company coverage, local benchmark, validation states, market and industry filters',async()=>{
  const h=harness();await h.load();
  for(const s of ['12 家','轮值邀请','近 60 日','+33.04%','+11.03','纳斯达克100','恒生科技','中证全指信息技术','<td>0.00</td>','到期缺价','等待到期','等交易日历','跳价待核',
    '示例缺口 &lt;img&gt;','独立反方','示例依据 &lt;script&gt;','等待交付数据','尚缺一项数据','https://example.org/report'])assert.ok(h.body.innerHTML.includes(s),s);
  assert.doesNotMatch(h.body.innerHTML,/<script|<img|data-choice|undefined|NaN/);
  h.pick('techMarket','CN');assert.match(h.body.innerHTML,/公司 · 4 家/);assert.doesNotMatch(h.body.innerHTML,/data-ticker="US/);
  h.pick('techGroup','云平台');assert.match(h.body.innerHTML,/公司 · 2 家/);
  h.pick('techMarket','other');h.pick('techGroup','unknown');assert.match(h.body.innerHTML,/公司 · 2 家/);
  h.pane('scores');h.pane('stocks');assert.match(h.body.innerHTML,/公司 · 2 家/);assert.deepEqual(h.reads,[input]);
});
test('cross checks retain periods and safe links, no link to an unsafe or authenticated URL',async()=>{
  const h=harness();
  h.data.chains[3].observations=[...['javascript:alert(1)','https://user:pwd@example.org/', 'http://example.org/'].map(source=>({...h.data.symbols[0].facts[0],source}))];
  h.data.chains[2].observations=[{...h.data.symbols[1].facts[0],published:'2023-12-01'}];
  await h.load();h.pane('chains');
  for(const s of ['相互印证','信号分化','证据不足','2023-12-31','2024-02-06','+23.32%','修正条件','来源待核','该条披露待核','&lt;a&gt;','rel="noreferrer noopener"'])assert.ok(h.body.innerHTML.includes(s),s);
  assert.doesNotMatch(h.body.innerHTML,/javascript:|user:pwd|http:\/\/|<script|支持偏弱/);
});
test('main 60-day paired score stays separate from mechanical observations and shorter studies',async()=>{
  const h=harness();await h.load();h.pane('scores');
  for(const s of ['60 个交易日为主检验','20 和 120 日是同一判断的对照','同场配对 10 组','改对 2 组','改错 1 组','+10.0 个百分点','会前总控','会后总控','独立反方','独立基线','10 / 20'])assert.ok(h.body.innerHTML.includes(s),s);
  h.pick('techHorizon',20);assert.match(h.body.innerHTML,/同场配对 16 组/);
  h.pick('techHorizon',120);assert.match(h.body.innerHTML,/待积累/);assert.doesNotMatch(h.body.innerHTML,/同场配对|0 \/ 0|NaN/);
  h.pick('techHorizon',5);assert.equal(h.api.techWatch.horizon,120);assert.equal(h.api.teamWatch.horizon,5);assert.equal(h.api.globalWatch.horizon,5);
  h.data.stats[120].paired=1;await h.load();assert.match(h.body.innerHTML,/该窗口统计待核/);
});
test('reject invalid simulation flags, incorrect benchmark assignments and duplicate tickers',async()=>{
  const h=harness();
  const dup=sample().symbols;dup[1].symbol=dup[0].symbol;
  const mismatch=sample().symbols;mismatch[0].benchmark='HSTECH';
  for(const bad of [{schema:'demo'},{simulation:false},{affects_buy:true},{affects_score:true},{affects_risk:true},{symbols:dup},{symbols:mismatch},{symbols:[]}]){
    Object.assign(h.data,sample(),bad);await h.load();assert.equal(h.body.innerHTML,'');assert.match(h.status.textContent,/暂无法核对/);
  }
});
test('a prior market close is dated and an unregistered company is not a completed forecast',async()=>{
  const h=harness();
  h.data.symbols.filter(r=>r.market==='US').forEach(r=>Object.assign(r,{day:'2024-04-02',registered:0,current:null,latest_panel:null,meetings:0}));
  h.data.request=null;
  await h.load();
  assert.match(h.body.innerHTML,/美股 2024-04-02/);assert.match(h.body.innerHTML,/港股、A 股 2024-04-03/);
  h.pick('techMarket','US');
  assert.match(h.body.innerHTML,/尚未登记/);assert.match(h.body.innerHTML,/等待首个合格登记窗口/);
  assert.doesNotMatch(h.body.innerHTML,/最新登记|最近会审|轮值邀请|2024-04-03/);
});
test('current and latest settled baseline show distinct anchors once',async()=>{
  const h=harness(),s=h.data.symbols[0],outcome={state:'settled',date:'2024-03-06',ret:4,bench:1,excess:3};
  s.last_settled={day:'2023-12-01',signal:'yes',outcomes:{60:outcome}};s.registered=2;
  await h.load();
  assert.match(h.body.innerHTML,/最近完成 60 日验证的登记 · 2023-12-01 · 支持跑赢/);
  assert.match(h.body.innerHTML,/最新登记 · 2024-04-03 · 不支持跑赢/);
  s.current=s.last_settled;await h.load();
  assert.match(h.body.innerHTML,/最新登记 · 2023-12-01 · 支持跑赢/);
  assert.doesNotMatch(h.body.innerHTML,/最近完成 60 日验证的登记/);
});
test('late replies cannot replace newer data or cross session and route boundaries',async()=>{
  for(const mode of ['switch','lock','logout','reread']){
    const h=harness(),read=h.ctx.ghFile;let release;
    h.ctx.ghFile=()=>new Promise(resolve=>{release=()=>resolve({text:JSON.stringify(h.data)});});
    const old=h.load();
    if(mode==='switch')h.route('team');
    if(mode==='lock')h.ctx.locked=true;
    if(mode==='logout')h.ctx.ghToken='changed';
    if(mode==='reread'){h.ctx.ghFile=read;await h.load();h.data.symbols[0].name='stale';}
    release();await old;
    if(mode==='reread'){assert.match(h.body.innerHTML,/示例公司1/);assert.doesNotMatch(h.body.innerHTML,/stale/);}
    else {assert.equal(h.api.techWatch.data,null);assert.equal(h.body.innerHTML,'');}
  }
});
