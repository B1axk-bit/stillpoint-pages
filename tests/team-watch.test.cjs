'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const fixture=require('./team-fixture.cjs');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const W='private/team-watch.json',D='private/team-decisions.json';
function make(){
  const handlers={},calls=[],writes=[],prompts=[],routes=[];
  const node=()=>({innerHTML:'',get textContent(){return this.innerHTML;},set textContent(v){this.innerHTML=v;}});
  const body=node(),nav=node(),status=node(),d=fixture(),choices={schema:1,decisions:{}};
  const nodes={'#rw-nav':nav,'#rw-body':body,'#rw-status':status,'#app':{classList:{contains:()=>ctx.locked}},
    '#p-research':{addEventListener:(k,fn)=>{handlers[k]=fn;}}};
  const file=(value,key)=>({text:JSON.stringify(value),sha:key.repeat(40)});
  const ctx={STORE:'github',ghToken:'fixture',GH:{branch:'main'},canWrite:true,allow:true,locked:false,URL,$:s=>nodes[s],go:t=>routes.push(t),
    window:{location:{hash:'#team'},addEventListener:(k,fn)=>{handlers[k]=fn;},confirm:message=>{prompts.push(message);return ctx.allow;}},
    b64:s=>Buffer.from(s).toString('base64'),ghFile:async name=>{calls.push(name);if(name===W)return file(d,'a');if(name===D)return file(choices,'b');throw Error();},
    gh:async (url,opt)=>{writes.push([url,opt]);return {ok:true,json:async()=>({content:{sha:'d'.repeat(40)}})};}};
  const api=vm.runInNewContext(source+'\n({watchHash,loadWatch,watchState,teamWatch,watchCache,teamDecide})',ctx);
  const click=dataset=>handlers.click({target:{closest:()=>({dataset})}});
  return {handlers,calls,writes,prompts,routes,body,nav,status,d,choices,ctx,api,
    load:()=>api.loadWatch(true),pane:teamPane=>click({teamPane}),decide:(choice='approved',observe=0)=>click({choice,observe}),
    pick:(dataset,value)=>handlers.change({target:{dataset,value}})};
}
test('only the unlocked team route can read the two private files; independent and final opinions remain distinct',async()=>{
  const h=make();h.ctx.locked=true;h.api.watchHash();await h.load();assert.deepEqual(h.calls,[]);assert.deepEqual(h.routes,[]);
  h.ctx.locked=false;h.api.watchHash();await h.load();await h.api.loadWatch();assert.deepEqual(h.routes,['research']);
  assert.deepEqual(h.calls,[W,D]);assert.match(h.nav.innerHTML,/data-watch="team" aria-pressed="true"/);
  assert.match(h.status.textContent,/不改变原评分、风控或买入规则/);
  h.pane('archive');
  for(const text of ['同日量价','独立表态','独立反方','总控汇总','静观基线','未表态','演练不计成绩','ETF 份额','仅存档','&lt;del&gt;'])assert.ok(h.body.innerHTML.includes(text),text);
  assert.doesNotMatch(h.body.innerHTML,/<script>|<del>|<img|未定义|undefined|NaN/);
  h.pick({team:'report'},1);
  assert.match(h.body.innerHTML,/云端审核意见/);assert.match(h.body.innerHTML,/价格与广度/);
  assert.doesNotMatch(h.body.innerHTML,/独立表态|未表态|静观基线|主检验/);
  h.pane('memory');assert.match(h.body.innerHTML,/上次会审提出/);
  h.pane('pool');assert.match(h.body.innerHTML,/&lt;img/);assert.match(h.body.innerHTML,/未满足/);assert.equal(h.writes.length,0);
  h.ctx.ghToken='';await h.api.loadWatch();assert.equal(h.body.innerHTML,'');assert.equal(h.calls.length,2);
});
test('empty windows are not graded and incorrect aggregates do not render',async()=>{
  const h=make();await h.load();h.pane('scores');assert.match(h.body.innerHTML,/没有可计成绩/);
  assert.doesNotMatch(h.body.innerHTML,/0 \/ 0|NaN|undefined|0%/);
  Object.assign(h.d.scores[0],{total:7,hits:3,false_positive:2,false_negative:2,paired:4,improved:1,worsened:2});
  await h.load();h.pick({watchPick:'teamHorizon'},1);assert.match(h.body.innerHTML,/3 \/ 7/);
  h.d.scores[0].hits=10;await h.load();assert.match(h.body.innerHTML,/统计口径待核/);
  h.d.affects_buy=true;await h.load();assert.equal(h.body.innerHTML,'');assert.match(h.status.textContent,/暂无法核对/);
});
test('read-only, expired, nonpending and cancelled actions never write; confirmed choices append once to the latest SHA',async()=>{
  for(const action of ['approved','dismissed']){
    const h=make();await h.load();h.pane('pool');
    h.ctx.canWrite=false;await h.decide(action);h.ctx.canWrite=true;await h.decide(action,1);await h.decide('other');
    assert.equal(h.prompts.length,0);h.ctx.allow=false;await h.decide(action);assert.equal(h.writes.length,0);
    h.ctx.allow=true;h.choices.decisions['SP-MOCK-Z']={action:'dismissed',at:'2023-11-01T01:00:00Z'};
    await Promise.all([h.decide(action),h.decide(action)]);await h.decide(action);
    assert.equal(h.prompts.length,2);assert.equal(h.writes.length,1);
    const [url,opt]=h.writes[0],payload=JSON.parse(opt.body),next=JSON.parse(Buffer.from(payload.content,'base64').toString());
    assert.equal(url,'contents/'+D);assert.equal(opt.method,'PUT');assert.equal(payload.branch,'main');assert.equal(payload.sha,'b'.repeat(40));
    assert.deepEqual(next.decisions['SP-MOCK-Z'],h.choices.decisions['SP-MOCK-Z']);
    assert.equal(next.decisions['SP-MOCK-A'].action,action);assert.match(next.decisions['SP-MOCK-A'].at,/Z$/);
    assert.match(h.body.innerHTML,/待同步/);assert.doesNotMatch(h.body.innerHTML,/data-choice=/);
  }
  const h=make();h.d.observations[0].target='2023-03-02';await h.load();h.pane('pool');await h.decide();
  assert.equal(h.prompts.length,0);assert.equal(h.writes.length,0);
});
test('stale, concurrent, failed or mismatched access never silently overwrites or retries an uncertain write',async()=>{
  for(const reason of ['race','changed','403','409','missing','switched','locked','view']){
    const h=make();await h.load();h.pane('pool');const read=h.ctx.ghFile;
    h.ctx.ghFile=async name=>{
      if(reason==='switched')h.ctx.ghToken='another';
      if(reason==='locked')h.ctx.locked=true;
      if(reason==='view')h.api.watchState.mode='dividend';
      if(reason==='race')h.choices.decisions['SP-MOCK-A']={action:'dismissed',at:'2024-04-05T00:00:00Z'};
      const f=await read(name);
      if(reason==='changed'&&name===W)f.sha='e'.repeat(40);
      if(reason==='missing'&&name===D)f.sha=null;
      return f;
    };
    h.ctx.gh=async(path,opt)=>{h.writes.push([path,opt]);return {ok:false,status:+reason};};
    await h.decide();await h.decide();
    assert.equal(h.writes.length,['403','409'].includes(reason)?1:0,reason);
    assert.doesNotMatch(h.body.innerHTML,/已保存/);
  }
});
test('eligible windows distinguish a zero return, a missing quote and an incomplete window',async()=>{
  const h=make(),r=h.d.reports[0];
  Object.assign(r,{kind:'signal',eligible:true,windows:[
    {horizon:1,status:'complete',date:'2024-04-08',return_pct:0},
    {horizon:5,status:'gap',date:'2024-04-12',return_pct:null},
    {horizon:20,status:'pending',date:null,return_pct:null}
  ]});
  h.d.as_of='2024-04-12';await h.load();h.pane('archive');
  assert.match(h.body.innerHTML,/纳入前瞻/);assert.match(h.body.innerHTML,/0\.00%/);
  assert.match(h.body.innerHTML,/待核/);assert.match(h.body.innerHTML,/待满窗/);
  r.windows[0].date='2024-04-15';await h.load();assert.doesNotMatch(h.body.innerHTML,/0\.00%/);
});
test('an observation shared with the special panel is read-only, unmatched proposals cannot be confirmed',async()=>{
  const h=make(),d=h.d,o=d.observations[0];
  d.reports[0].observation_id='SP-D5-MOCK';
  Object.assign(o,{id:'SP-D5-MOCK',source:'d5',status:'approved',level:3210.259});
  await h.load();h.pane('archive');assert.match(h.body.innerHTML,/data-open-observation="0"/);
  h.handlers.click({target:{closest:()=>({dataset:{openObservation:'0'}})}});
  assert.match(h.body.innerHTML,/专项复审/);assert.match(h.body.innerHTML,/3210\.259/);
  assert.doesNotMatch(h.body.innerHTML,/data-choice=/);
  Object.assign(o,{id:d.reports[0].id,source:'mac',status:'pending'});
  await h.load();await h.decide();assert.equal(h.writes.length,0);assert.equal(h.prompts.length,0);
});
test('slow private reads discarded after logout, token change and route change',async()=>{
  for(const reason of ['lock','switched','view']){
    const h=make(),read=h.ctx.ghFile;
    let release;
    h.ctx.ghFile=name=>name===W?new Promise(r=>{release=()=>r(read(name));}):read(name);
    const p=h.load();
    if(reason==='lock')h.ctx.locked=true;
    if(reason==='switched')h.ctx.ghToken='new';
    if(reason==='view')h.api.watchState.mode='breadth';
    release();await p;assert.equal(h.body.innerHTML,'');assert.equal(h.api.teamWatch.data,null);
  }
});

// Synthetic sessions. Each entry is one signal day with five reviewers and one lead.
function signals(h,n,interval=3){
  const d=h.d,template=d.reports[0];
  const day=i=>new Date(Date.UTC(2023,0,2+i+2*Math.floor(i/5))).toISOString().slice(0,10);
  const reports=[],owners={},hashes={};
  for(let i=0;i<n;i++){
    const t=i*interval,key=day(t),id='SP-MOCK-'+i;
    const votes=template.votes.map(v=>({...v,at:key+'T17:02:00+08:00'}));
    const windows=[1,5,20].map(horizon=>({horizon,date:day(t+horizon),return_pct:i%2?0:1,status:'complete'}));
    reports.push({...template,kind:'signal',day:key,id,eligible:true,votes,call:'yes',at:key+'T17:10:00+08:00',
      before:{at:key+'T17:00:00+08:00',asked_at:key+'T17:01:00+08:00',call:'no',sha256:'2'.repeat(64)},windows});
    owners[key]=id;hashes[id]='f'.repeat(64);
  }
  Object.assign(d,{reports:reports.slice().reverse().concat(d.reports),as_of:'2025-01-01',receipts:{owners,reports:hashes}});
  return reports;
}
test('progress and all six people appear first, four gates count dates rather than votes',async()=>{
  for(const [n,next,left] of [[0,10,10],[9,10,1],[10,20,10],[19,20,1],[20,30,10],[29,30,1],[30,60,30],[59,60,1],[60,null,0],[61,null,0]]){
    const h=make();signals(h,n);await h.load();
    const p=h.api.teamWatch.progress;
    assert.equal(p.pairs,n);assert.equal(p.next,next);assert.equal(p.remaining,left);
    assert.equal((h.body.innerHTML.match(/class="team-person"/g)||[]).length,6);
    assert.equal((h.body.innerHTML.match(/data-stage="/g)||[]).length,4);
    assert.match(h.body.innerHTML,next?new RegExp('还差 '+left+' 个有效样本'):/四档样本均已达标/);
    assert.equal(h.writes.length,0);
  }
});
test('formal stage waits for disjoint five-session periods, shared endpoints are allowed',async()=>{
  for(const [n,distinct,next] of [[30,6,30],[45,9,30],[46,10,60]]){
    const h=make();signals(h,n,1);await h.load();
    const p=h.api.teamWatch.progress;
    assert.equal(p.separate,distinct);assert.equal(p.next,next);
    if(n<46){
      assert.match(h.body.innerHTML,new RegExp('还差 '+(10-distinct)+' 段不重叠收益期'));
      assert.doesNotMatch(h.body.innerHTML,/还差 0 个|panel-review-v1-sent/);
      assert.ok(!h.calls.includes('private/panel-review-v1-sent.json'));
    }
  }
});
test('pending, quote gaps, non-responses and missing before calls are separate from performance',async()=>{
  const h=make(),r=signals(h,14);
  delete r[0].before;r[1].before.call='pass';r[2].call='pass';
  Object.assign(r[3].windows[1],{status:'gap',return_pct:null});
  Object.assign(r[4].windows[1],{status:'pending',return_pct:null,date:null});
  await h.load();
  const p=h.api.teamWatch.progress;
  assert.deepEqual([p.pairs,p.pending,p.gap,p.complete,p.corrected,p.introduced],[9,1,1,12,4,5]);
  assert.match(h.body.innerHTML,/还差 1 个有效样本/);
  const data=h.d.scores.find(r=>r.horizon===20&&r.role==='bear');
  Object.assign(data,{total:10,hits:7,abstain:3,false_positive:1,false_negative:2,paired:6,improved:3,worsened:1});
  await h.load();h.pick({watchPick:'teamHorizon'},20);
  assert.match(h.body.innerHTML,/70\.0%/);assert.match(h.body.innerHTML,/还差 1 个有效样本/);
  assert.match(h.body.innerHTML,/纠正 <b>3/);assert.match(h.body.innerHTML,/新增错误 <b>1/);
});
test('inconsistent owners, invalid order, future results or duplicate anchors never advance the meter',async()=>{
  for(const edit of [
    (r,d)=>delete d.receipts.owners[r[0].day],
    r=>r[1].before.at=r[1].before.asked_at,
    r=>r[2].windows[1].date='2032-11-30',
    r=>r[3].windows[1].return_pct=null,
    r=>r[4].day=r[5].day,
    r=>r[0].votes.pop(),
  ]){
    const h=make();edit(signals(h,10),h.d);await h.load();
    assert.match(h.body.innerHTML,/复盘进度待核/);assert.doesNotMatch(h.body.innerHTML,/还差|已达标/);
    assert.deepEqual(h.calls,[W,D]);assert.equal(h.writes.length,0);
  }
});
test('report links require stage-specific private receipts and a safe numeric issue',async()=>{
  const h=make(),read=h.ctx.ghFile;signals(h,60);
  const makeAck=(suffix,issue)=>({text:JSON.stringify({id:'SP-PANEL-REVIEW-V1'+suffix,issue,
    confirmed_at:'2024-05-06T12:34:55+08:00',report_sha256:'d'.repeat(64)}),sha:'c'.repeat(40)});
  h.ctx.ghFile=async path=>{
    if(path==='private/panel-review-v1-10-sent.json')return makeAck('-10',33);
    if(path==='private/panel-review-v1-20-sent.json')return makeAck('-60',99);
    if(path==='private/panel-review-v1-sent.json')return makeAck('',55);
    if(path==='private/panel-review-v1-60-sent.json')return makeAck('-60','"><img src=x>');
    return read(path);
  };
  await h.load();
  const body=h.body.innerHTML;
  assert.match(body,/issues\/33"/);assert.match(body,/issues\/55"/);
  assert.doesNotMatch(body,/issues\/99|<img/);assert.match(body,/20、60 组已达标，报告回执待核/);
  assert.equal(h.writes.length,0);
});
test('returning to a stale team view re-reads only while visible and authenticated',async()=>{
  const h=make();await h.load();
  h.ctx.window.document={visibilityState:'visible'};h.ctx.$('#p-research').classList={contains:s=>s==='on'};
  await h.handlers.pageshow();assert.equal(h.calls.length,2);
  h.api.teamWatch.loadedAt=Date.now()-310000;
  h.ctx.window.document.visibilityState='hidden';await h.handlers.pageshow();assert.equal(h.calls.length,2);
  h.ctx.window.document.visibilityState='visible';signals(h,2);
  await h.handlers.pageshow();assert.equal(h.calls.length,4);assert.match(h.body.innerHTML,/还差 8 个/);
  h.api.teamWatch.loadedAt=0;h.ctx.locked=true;
  await h.handlers.pageshow();assert.equal(h.calls.length,4);assert.equal(h.writes.length,0);
});
test('optional focus has a genuine empty state and never fills absent projections retroactively',async()=>{
  const h=make();await h.load();assert.match(h.body.innerHTML,/前瞻记录待同步/);
  fixture.focus(h.d,true);await h.load();
  const html=h.body.innerHTML;
  assert.match(html,/等待首场登记/);assert.match(html,/五日趋势反转/);assert.match(html,/反方独立纠错/);
  assert.doesNotMatch(html,/0 \/ 0|NaN|undefined|0%/);assert.deepEqual(h.calls,[W,D,W,D]);assert.equal(h.writes.length,0);
});
test('prospective focus retains five-session denominators, unique periods and errors across personal window changes',async()=>{
  const h=make();fixture.focus(h.d);await h.load();
  const get=()=>h.body.innerHTML.match(/<section class="team-focus"[^]*?<\/section>/)?.[0];
  const card=get();assert.ok(card);assert.match(card,/已核 5 · 待满五日 1/);assert.match(card,/最近登记 2024-04-03/);
  assert.match(card,/反转 不看涨 · 会前 不看涨 · 反方 看涨 · 会后 看涨/);
  assert.match(card,/同场反转<\/span><b>3 \/ 4/);assert.match(card,/同场会后<\/span><b>2 \/ 4/);
  assert.match(card,/反转命中 2 \/ 2，会后命中 1 \/ 2/);
  assert.match(card,/改对 1 场、改错 1 场，净纠错 0 场/);assert.match(card,/只有反方持异议时，反方命中 1 \/ 1/);assert.match(card,/错过纠正 1 场、避免误改 1 场/);assert.match(card,/1 场会后弃权/);
  for(const n of [1,20,5]){h.pick({watchPick:'teamHorizon'},n);assert.equal(get(),card);}
  assert.equal(h.api.teamWatch.progress.pairs,4);assert.deepEqual(h.calls,[W,D]);assert.equal(h.writes.length,0);
});
test('invalid focus never taints team progress, imports arbitrary prose or displays fabricated rates',async()=>{
  for(const edit of [f=>f.reversal.total=NaN,f=>f.bear.can_correct=5,f=>f.bear.opposed=-1,f=>f.bear.solo_hits=2,
    f=>f.reversal.separate_hits=4,f=>f.latest.window='complete',f=>f.latest.day='<img src=x>',
    f=>f.latest.reversal='<img src=x>',f=>f.latest.lead='no',f=>f.latest.at='<img src=x>']){
    const h=make();fixture.focus(h.d);edit(h.d.focus);await h.load();
    assert.match(h.body.innerHTML,/前瞻重点的数据待核/);assert.match(h.body.innerHTML,/还差 6 个有效样本/);
    assert.doesNotMatch(h.body.innerHTML,/NaN|undefined|<img|class="team-focus"/);assert.equal(h.writes.length,0);
  }
});

const models=h=>h.body.innerHTML.match(/<section class="team-models"[^]*?<\/section>/)?.[0]??'';
test('model columns show real no-data states and never grant a pilot or a cloud case a credit',async()=>{
  const h=make();fixture.focus(h.d,true);h.d.reports[0].model='gpt-6.3-astra';
  for(const [source,kind] of [['mac','archive'],['mac','dividend'],['d5','d5'],['mac','signal']])
    h.d.reports.push({...h.d.reports[0],id:'SP-MOCK-'+kind,source,kind,bear_model:'gemini-4-neon-xhigh'});
  await h.load();
  assert.match(models(h),/GPT-6\.3.*Gemini.*暂无样本.*暂无样本.*暂不可比较/);
  assert.doesNotMatch(models(h),/0%|0 \/ 0|NaN|undefined/);
  assert.equal(h.api.teamWatch.progress.eligible,0);
  assert.deepEqual(h.calls,[W,D]);assert.equal(h.writes.length,0);
});
test('a legacy Mac signal is GPT, a new dissenting model has separate accuracy and five-day correction counts',async()=>{
  const h=make();fixture.models(h.d);await h.load();
  const five=models(h);assert.match(five,/GPT-6\.3.*Gemini/);
  assert.match(five,/命中率<\/th><td><b>50\.0%<\/b><\/td><td><b>66\.7%/);
  assert.match(five,/命中 \/ 明确<\/th><td>1 \/ 2<\/td><td>2 \/ 3/);
  assert.match(five,/仅反方|独自反对/);
  assert.match(five,/分歧 \/ 均明确<\/th><td>2 \/ 2<\/td><td>3 \/ 3/);
  assert.match(five,/会后改对 · 改错<\/th><td>1 · 1<\/td><td>0 · 0/);
  assert.match(five,/gpt-6\.3-astra.*gemini-4-neon-xhigh/);
  const fixed=five.split('独立纠错 · 固定 5 日')[1].split('</table>')[0];
  h.pick({watchPick:'teamHorizon'},1);
  assert.match(models(h),/命中 \/ 明确<\/th><td>1 \/ 2<\/td><td>0 \/ 2/);
  assert.match(models(h),/待到期 · 缺价<\/th><td>0 · 0<\/td><td>1 · 1/);
  assert.ok(models(h).includes(fixed));
  h.pick({watchPick:'teamHorizon'},20);
  assert.match(models(h),/待到期<\/td><td>待到期/);assert.ok(models(h).includes(fixed));
  assert.equal(h.api.teamWatch.progress.pairs,4);assert.deepEqual(h.calls,[W,D]);
  h.pane('archive');h.pick({team:'report'},4);assert.match(h.body.innerHTML,/反方模型 · Gemini Neon \(XHigh\) · gemini-4-neon-xhigh/);
  h.pick({team:'report'},2);assert.match(h.body.innerHTML,/反方模型 · GPT-6\.3 Astra · gpt-6\.3-astra/);
  assert.equal(h.writes.length,0);
});
test('the model field is never inferred from prose, current roster or untrusted IDs',async()=>{
  for(const bad of [undefined,null,'Gemini','gemini-9-pro','gemini-','<img src=x>','gemini-0.1-<b>','gemini-0.1-'+'a'.repeat(60)]){
    const h=make();fixture.models(h.d);
    const target=h.d.reports[2];target.bear_model=bad;
    if(bad===undefined){delete target.bear_model;target.model='external';}
    await h.load();
    assert.match(models(h),/1 场型号待核/);assert.doesNotMatch(models(h),/<img|<b>1 \/ 2/);
    assert.match(models(h),/命中 \/ 明确<\/th><td>0 \/ 1<\/td><td>2 \/ 3/);
    assert.equal(h.api.teamWatch.progress.pairs,4);h.pane('archive');h.pick({team:'report'},2);
    assert.match(h.body.innerHTML,/反方模型 · 待核/);assert.doesNotMatch(h.body.innerHTML,/<img/);
  }
});
test('abstentions dilute coverage, gaps stay out, malformed observations disable only the affected readout',async()=>{
  const h=make();fixture.models(h.d);
  const r=h.d.reports[2];r.votes.find(v=>v.role==='bear').call='pass';
  await h.load();
  assert.match(models(h),/表态覆盖率<\/th><td>50\.0%<\/td><td>100\.0%/);
  assert.match(models(h),/弃权 \/ 已核<\/th><td>1 \/ 2<\/td><td>0 \/ 3/);
  assert.match(models(h),/五日分歧的登记回执待核/);
  assert.doesNotMatch(models(h),/会后改对 · 改错/);
  assert.equal(h.api.teamWatch.progress.pairs,4);
  r.windows[0].date='2050-01-01';await h.load();
  assert.match(h.body.innerHTML,/反方模型分组待核/);
  assert.equal(h.api.teamWatch.progress.pairs,4);assert.equal(h.writes.length,0);
});
