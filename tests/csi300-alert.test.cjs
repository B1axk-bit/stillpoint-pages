'use strict';
// VM uses synthetic data only. It has no persistence, network or decision queue.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const [first,prev,t]=['2025-03-04','2025-03-05','2025-03-06'];
const route='private/csi300-watch.json',other='private/research-watch.json';
const flags={schema_version:1,mode:'observation_only',affects_score:false,affects_risk:false};
function fixture(){
  return {...flags,threshold:4200.5,reference_levels:[4151.25,4100],as_of:t,checked_at:t+'T19:00:00+08:00',last_signal:t,
    history:[first,prev,t].map(date=>({date})),
    latest:{date:t,state:'met',price:true,breadth:true,etf:true,streak:2,gaps:[],
      closes:[{date:prev,close:4200.51},{date:t,close:4212.34}],
      counts:{date:t,up:20,down:19,flat:0,source:'mock',observed_at:t+'T15:30:00+08:00'},
      funds:['510300','510310','510330'].map((code,i)=>({code,start_date:first,end_date:t,start:100,end:[101.254,102,99][i],change:[1.254,2,-1][i]}))}};
}
function harness({locked=false,hash='#csi300',read}={}){
  const calls=[],handlers={},routes=[],access={locked};
  const element=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=element(),nav=element(),status=element();
  const slots={'#rw-body':body,'#rw-nav':nav,'#rw-status':status,'#app':{classList:{contains:()=>access.locked}},
    '#p-research':{addEventListener:(k,fn)=>{handlers[k]=fn;}}};
  const context={STORE:'github',ghToken:'mock-a',URL,$:s=>slots[s],go:name=>routes.push(name),
    window:{location:{hash},addEventListener:(k,fn)=>{handlers[k]=fn;}},
    ghFile:async(...args)=>{
      calls.push(args);
      const doc=read?await read(args[0]):fixture();
      return {text:JSON.stringify(doc)};
    }};
  const api=vm.runInNewContext(source+'\n({loadWatch,csiWatch,watchState,watchHash,csiPanel})',context);
  const click=async watch=>{handlers.click({target:{closest:()=>({dataset:{watch}})}});await new Promise(resolve=>setImmediate(resolve));};
  return {api,nav,body,status,calls,access,routes,context,click};
}
test('CSI deep link waits for unlock and reads only its own file, on demand',async()=>{
  const h=harness({locked:true});
  h.api.watchHash();await h.api.loadWatch(true);
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.routes,[]);
  h.access.locked=false;h.api.watchHash();
  assert.deepEqual(h.routes,['research']);await h.api.loadWatch();await h.api.loadWatch();
  assert.deepEqual(h.calls,[[route,true]]);
  assert.match(h.nav.innerHTML,/^<button [^>]*data-watch="csi300" aria-pressed="true">沪深300/);
  assert.equal((h.nav.innerHTML.match(/data-watch=/g)||[]).length,9);
  assert.match(h.nav.innerHTML,/data-watch="team" aria-pressed="false">团队会审/);
  assert.match(h.nav.innerHTML,/data-watch="dividend" aria-pressed="false">红利模拟/);
  assert.match(h.nav.innerHTML,/沪深300<\/button><button [^>]*data-watch="breadth" aria-pressed="false">涨跌与贡献/);
  assert.match(h.status.textContent,/数据更新/);
  const result=h.body.innerHTML;
  for(const s of [first,prev,t,'三项满足 · 研究提醒','盘中不算','不改变评分','不触发交易','4200.50','上证指数','深综指',
    '510300','510310','510330','+1.254','万份','次日早间','4151.25','4100','仅作背景'])assert.ok(result.includes(s),s);
  assert.equal((result.match(/class="state confirm"/g)||[]).length,3);
  assert.equal(h.api.watchState.data,null);
});
test('all three checks must agree with the supporting data, even if the source says met',()=>{
  const h=harness({hash:''});assert.equal(h.api.watchState.mode,'csi300');
  for(const mutate of [
    r=>r.closes[0].close=4200.50,r=>r.closes[1].close=3899,r=>r.closes[1].date=prev,
    r=>r.closes[0].date=first,r=>r.closes[1].close=null,r=>r.price=null,
    r=>r.counts.up=r.counts.down,r=>r.counts.date=prev,r=>r.counts=null,r=>r.counts.observed_at=t+'T14:59:59+08:00',
    r=>r.funds[0].end_date=prev,r=>r.funds.forEach(f=>f.start_date='2025-03-03'),
    r=>r.funds[0].code='OTHER',r=>r.funds[0].change=null,r=>r.funds[0].end=null,r=>r.funds[2].end=null,
    r=>Object.assign(r.funds[1],{end:100,change:0}),r=>r.etf=null,r=>r.state='unknown']){
    const d=fixture();mutate(d.latest);
    assert.doesNotMatch(h.api.csiPanel(d),/三项满足 · 研究提醒/,String(mutate));
  }
  const d=fixture();d.checked_at=t+'T14:55:00+08:00';
  assert.match(h.api.csiPanel(d),/待收盘/);assert.doesNotMatch(h.api.csiPanel(d),/三项满足|4,212\.34/);
  d.checked_at=t+'T15:35:00+08:00';delete d.history;
  assert.match(h.api.csiPanel(d),/三项满足/);
});
test('pending shares and unmet conditions remain distinct, old values are not reused',()=>{
  const h=harness(),d=fixture(),r=d.latest;
  r.funds[0].end=null;r.funds[0].change=null;r.etf=null;r.state='unknown';r.gaps=['<private-test>'];d.last_signal=null;
  const pending=h.api.csiPanel(d);
  assert.match(pending,/2 \/ 3 项满足/);assert.match(pending,/510300<\/dt><dd>待核/);
  assert.match(pending,/&lt;private-test&gt;/);assert.doesNotMatch(pending,/<private-test>|\+1.254/);
  r.counts.down=20;r.breadth=false;r.state='unmet';
  assert.match(h.api.csiPanel(d),/市场广度<span class="state reject">未满足/);
});
test('unavailable or unsuitable alert data does not block other research panels or leak errors',async()=>{
  const doc={...flags,market:{rows:[]},cash:{rows:[],summary:'mock-cash',next_checks:[],gaps:[]},etf:{funds:[]},journal:{records:[]}};
  let bad=null;
  const h=harness({read:p=>{if(p===other)return doc;if(!bad)throw Error('hidden');return bad;}});
  for(const override of [null,{threshold:3999},{as_of:prev},{affects_score:true},{affects_risk:true},{mode:'live'},{schema_version:2}]){
    bad=override&&{...fixture(),...override};
    await h.api.loadWatch(true);
    assert.equal(h.body.innerHTML,'');assert.match(h.status.textContent,/其他观察可继续查看/);
    assert.doesNotMatch(h.status.textContent,/hidden/);assert.match(h.nav.innerHTML,/data-watch="cash"/);
  }
  await h.click('cash');assert.match(h.body.innerHTML,/mock-cash/);
  bad=fixture();await h.click('csi300');assert.match(h.body.innerHTML,/三项满足/);
  await h.click('cash');assert.match(h.body.innerHTML,/mock-cash/);
  assert.equal(h.calls.filter(c=>c[0]===other).length,1);
});
test('late or duplicate reads cannot replace another panel or cross a login boundary',async()=>{
  for(const kind of ['lock','token','change']){
    let finish;
    const h=harness({read:p=>p===route?new Promise(resolve=>{finish=resolve;}):null});
    const pending=h.api.loadWatch();await h.api.loadWatch(true);assert.equal(h.calls.length,1);
    if(kind==='lock')h.access.locked=true;
    else if(kind==='token')h.context.ghToken='mock-b';
    else await h.click('cash');
    finish(fixture());await pending;
    assert.equal(h.api.csiWatch.data,null);assert.doesNotMatch(h.body.innerHTML,/三项满足/);
  }
});
