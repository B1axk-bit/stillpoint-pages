'use strict';
// Offline fixtures only — no user tokens, real quotes, network requests or writes.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const source=html.match(/^const esc = .*$/m)[0]+'\n'+html.match(/\/\/ Research watch:[^]*?\/\/ End research watch/)[0];
const dates=['2024-04-01','2024-04-02','2024-04-03'];
const file='private/csi300-structure.json';
function fixture(){
  const row=(date,i)=>{
    const names=['能源','原材料','工业','可选消费','主要消费','医药卫生','金融','信息技术','通信服务','公用事业','房地产'];
    const industries=names.map((name,j)=>({
      name,count:j===10?30:27,weight_pct:j===10?10:9,points:j===0?6:j===1?-4:0,pp:j===0?.3:j===1?-.2:0
    }));
    const stats={date,method:'收盘汇总',source:'示例来源',suspended:null,missing:null};
    return {date,prev_date:dates[i],gaps:[],index_change_points:2.01,index_return_pct:.1005,prev_close:2000,close:2002.01,
      market:{...stats,source:'万得全A 881001.WI',observed_at:date+'T15:00:00+08:00',up:i?1200:3600,flat:10,down:i?3590:1190},
      mainland:{...stats,up:1199,down:3333,flat:5},
      members:{...stats,up:180,down:109,flat:10,suspended:1,missing:0},
      contribution:{date,source:'https://fixture.example/csiindexdailyreport'+date.replaceAll('-','')+'.pdf',weight_date:date,method:'按行业汇总',
        coverage:300,positive_points:6,negative_points:-4,net_points:2,residual_points:.01,
        positive_pp:.3,negative_pp:-.2,net_pp:.1,residual_pp:.0005,industries,
        leaders:i?{date,source:'https://www.csindex.com.cn/csindex-home/data-service/mainIndexContributionPoints',
          rows:[-2,1.8,-1.6,1.4,-1.2,1,-.8,.6,-.4,.2].map((points,j)=>({name:'样例股'+j,code:'00001'+j,points})),
          net_points:-1,other_points:3.01}:null}
    };
  };
  return {schema:1,index_code:'000300',affects_score:false,affects_risk:false,as_of:dates[2],
    checked_at:dates[2]+'T16:10:00+08:00',sessions:dates.slice(1).map(row)};
}
function harness(read=()=>fixture()){
  const listeners={},calls=[],node=()=>({innerHTML:'',set textContent(v){this.innerHTML=v;},get textContent(){return this.innerHTML;}});
  const body=node(),status=node(),nav=node(),routes=[];
  const slots={'#rw-body':body,'#rw-status':status,'#rw-nav':nav,'#app':{classList:{contains:()=>context.locked}},
    '#p-research':{addEventListener:(k,f)=>{listeners[k]=f;}}};
  const context={STORE:'github',ghToken:'mock',locked:false,URL,$:s=>slots[s],go:v=>routes.push(v),
    window:{location:{hash:'#breadth'},addEventListener:(k,f)=>{listeners[k]=f;}},
    ghFile:async(...args)=>{calls.push(args);return {text:JSON.stringify(await read(...args))};}};
  const api=vm.runInNewContext(source+'\n({watchHash,loadWatch,breadthWatch,csiWatch,watchState})',context);
  return {api,calls,body,status,nav,context,routes,pick:value=>listeners.change({target:{dataset:{watchPick:'width'},value}}),
    click:dataset=>listeners.click({target:{closest:()=>({dataset})}})};
}

test('separate authenticated lazy export, dated replay, no impact on the other data products',async()=>{
  const h=harness();
  h.context.locked=true;h.api.watchHash();await h.api.loadWatch();
  assert.deepEqual(h.calls,[]);assert.deepEqual(h.routes,[]);
  h.context.locked=false;h.api.watchHash();await h.api.loadWatch();
  assert.deepEqual(h.routes,['research']);
  assert.match(h.nav.innerHTML,/data-watch="breadth" aria-pressed="true">涨跌与贡献/);
  assert.match(h.status.textContent,/不改变提醒、评分或风险档/);
  const result=h.body.innerHTML;
  for(const s of ['2024-04-03 收盘','全市场 · 万得全 A','沪深300 · 成分股','25.0%','60.2%','另列停牌 1 家','1,199',
    '另列沪深两市参考','+0.10%','+2.01 点','行业加权贡献','权重日 2024-04-03','净拉动居前','净拖累居前',
    '+6.00 点','-4.00 点','+2.00 点','+0.01 点','+0.0005 个百分点','fixture.example','11 个行业'])assert.ok(result.includes(s),s);
  assert.equal((result.match(/rw-ruler/g)||[]).length,2);
  h.click({widthDay:dates[1]});
  assert.match(h.body.innerHTML,/75\.0%/);assert.doesNotMatch(h.body.innerHTML,/2024-04-03 收盘|25\.0%/);
  h.pick(dates[2]);assert.equal(h.body.innerHTML,result);
  await h.api.loadWatch();assert.deepEqual(h.calls,[[file,true]]);
  assert.equal(h.api.watchState.data,null);assert.equal(h.api.csiWatch.data,null);
});

test('source and count categories stay separate, unknown never means zero or a different market',async()=>{
  const doc=fixture(),h=harness(()=>doc),r=doc.sessions[1];
  r.market=null;r.members={...r.members,up:181,suspended:null,missing:null};
  r.gaps=['全市场待补 <img src=x>'];r.members.method='<b>汇总</b>';r.members.source='javascript:evil';
  await h.api.loadWatch();
  assert.match(h.body.innerHTML,/全市场 · 万得全 A<\/h4><p>当日涨跌家数待核/);
  assert.match(h.body.innerHTML,/另列沪深两市参考/);assert.match(h.body.innerHTML,/未单列停牌和缺失/);
  assert.match(h.body.innerHTML,/60\.3%/);
  assert.match(h.body.innerHTML,/&lt;img src=x&gt;/);assert.match(h.body.innerHTML,/&lt;b&gt;汇总/);
  assert.doesNotMatch(h.body.innerHTML,/href="javascript:|<img src=x>|<b>汇总/);
  r.members.flat=null;r.market={...r.mainland,date:dates[1]};r.contribution=null;
  await h.api.loadWatch(true);
  assert.equal((h.body.innerHTML.match(/当日涨跌家数待核/g)||[]).length,2);
  assert.doesNotMatch(h.body.innerHTML,/rw-ruler|正贡献合计|核对差额|0\.0000 个百分点/);
  assert.match(h.body.innerHTML,/贡献点数待核/);
});

test('industry check rejects inconsistent totals, units, dates, stale and missing numbers in isolation',async()=>{
  for(const mutate of [
    c=>c.weight_date=dates[1],c=>c.date=dates[1],c=>c.coverage=299,c=>c.net_points=2.01,
    c=>c.negative_points=4,c=>c.residual_pp=null,c=>c.positive_pp=30,c=>c.industries.pop(),
    c=>c.industries[3].name=c.industries[2].name,c=>c.industries[3].weight_pct=8,c=>c.industries[0].count=11,
    c=>c.industries[1].pp=.2,c=>c.industries[0].points=null,c=>c.source='javascript:evil'
  ]){
    const doc=fixture(),h=harness(()=>doc);mutate(doc.sessions[1].contribution);await h.api.loadWatch();
    assert.match(h.body.innerHTML,/贡献点数待核/,String(mutate));assert.match(h.body.innerHTML,/25\.0%/);
    assert.doesNotMatch(h.body.innerHTML,/正贡献合计|\+2\.00 点|fixture\.example/);
  }
  const d=fixture(),r=d.sessions[1],h=harness(()=>d);
  r.index_change_points=2.08;r.contribution.residual_points=.08;r.close=2002.08;
  r.index_return_pct=.104;r.contribution.residual_pp=.004;
  r.members.missing=1;
  await h.api.loadWatch();assert.match(h.body.innerHTML,/贡献点数待核/);assert.doesNotMatch(h.body.innerHTML,/60\.2%/);
  r.prev_date=r.date;r.market.observed_at=dates[2]+'T14:59:59+08:00';await h.api.loadWatch(true);
  assert.match(h.body.innerHTML,/沪深300　涨跌待核/);assert.doesNotMatch(h.body.innerHTML,/\+2\.08/);
  assert.doesNotMatch(h.body.innerHTML,/25\.0%/);
});

test('top ten stocks are ranked by absolute points and reconciled against the actual index move independently',async()=>{
  const doc=fixture(),h=harness(()=>doc),leaders=doc.sessions[1].contribution.leaders;
  leaders.rows.reverse();
  leaders.rows[9].name='<em>样例股0</em>';
  await h.api.loadWatch();
  const html=h.body.innerHTML;
  for(const s of ['个股贡献前十','绝对值','不能相加','前十净贡献','-1.00 点','其余 290 只（含舍入差）',
    '+3.01 点','&lt;em&gt;样例股0&lt;/em&gt; -2.00 点','+1.80 点','+0.20 点',leaders.source])assert.ok(html.includes(s),s);
  assert.doesNotMatch(html,/<em>样例股0|个股分项待核/);
  assert.deepEqual(html.match(/00001\d<\/td>/g),leaders.rows.map(x=>x.code+'</td>').reverse());
  h.pick(dates[1]);
  assert.match(h.body.innerHTML,/当日个股分项待核/);assert.match(h.body.innerHTML,/行业净贡献/);
  assert.doesNotMatch(h.body.innerHTML,/000010|样例股|前十净贡献|mainIndexContributionPoints/);
  for(const mutate of [
    v=>v.date=dates[1],v=>v.source='javascript:evil',v=>v.rows.pop(),v=>v.rows[1].code=v.rows[0].code,
    v=>v.rows[1].code=null,v=>v.rows[2].points=null,v=>v.rows[3].name='',v=>v.rows[4].points=-3,
    v=>v.net_points=-1.01,v=>v.other_points=3,v=>v.other_points=null,v=>v.rows[0].code='999999',
    v=>{v.rows[0].points=0;v.rows[1].points=-.2;},v=>{v.rows[0].points=-2.001;v.rows[1].points=1.801;}
  ]){
    const d=fixture(),state=harness(()=>d);mutate(d.sessions[1].contribution.leaders);await state.api.loadWatch();
    assert.match(state.body.innerHTML,/当日个股分项待核/,String(mutate));
    assert.doesNotMatch(state.body.innerHTML,/000010|样例股|前十净贡献|mainIndexContributionPoints/);
    assert.match(state.body.innerHTML,/行业净贡献/);assert.match(state.body.innerHTML,/\+0\.01 点/);
  }
});

test('never render unsuitable documents or credentials, and discard stale or late reads',async()=>{
  for(const mutate of [
    d=>d.affects_score=true,d=>d.affects_risk=true,d=>d.schema=2,d=>d.index_code='OTHER',d=>d.sessions=[],
    d=>d.as_of=dates[1],d=>d.sessions[0].date=dates[2],d=>d.checked_at=dates[2]+'T14:00:00+08:00',
    d=>d.checked_at=dates[2]+'T16:10:00',d=>d.checked_at='hidden'
  ]){
    const doc=fixture(),h=harness(()=>doc);
    await h.api.loadWatch();assert.ok(h.body.innerHTML);
    mutate(doc);await h.api.loadWatch(true);
    assert.equal(h.body.innerHTML,'');assert.equal(h.api.breadthWatch.data,null);
    assert.match(h.status.textContent,/其他观察可继续查看/);assert.doesNotMatch(h.status.textContent,/hidden/);
  }
  for(const action of ['lock','token','tab']){
    let finish;
    const h=harness(path=>path===file?new Promise(r=>{finish=r;}):null);
    const pending=h.api.loadWatch();await h.api.loadWatch(true);assert.equal(h.calls.length,1);
    if(action==='lock')h.context.locked=true;
    if(action==='token')h.context.ghToken='another';
    if(action==='tab')h.click({watch:'csi300'});
    finish(fixture());await pending;
    assert.equal(h.api.breadthWatch.data,null);assert.doesNotMatch(h.body.innerHTML,/行业加权贡献/);
  }
});
