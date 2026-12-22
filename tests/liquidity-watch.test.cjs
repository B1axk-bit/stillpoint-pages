'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const between=(start,end)=>html.split(start)[1].split(end)[0];
const data=()=>JSON.parse(between('id="page-data">','</script>'));
const url='https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv';
const src=between('/* capital flow helpers */','function renderCapitalFlow')+
  between('/* monitor: models */','/* monitor: presentation */')+
  between('/* liquidity watch view */','/* monitor: end */');
// Small offline element tree for exercising the real click handlers and replacement path.
function h(tag,props,...children) {
  return {tag,props:{...props},children:children.flat(Infinity).filter(x=>x!=null),
    appendChild(el){this.children.push(el);},
    setAttribute(k,v){this.props[k]=v;},
    replaceChildren(...els){this.children=els;},
    get lastElementChild(){return this.children.at(-1);},
    get text(){return this.children.map(c=>c?.text??c).join(' ');}};
}
function nodes(root) {return [root,...root.children.filter(x=>x?.tag).flatMap(nodes)];}
const {liquidityWatch,researchWatch,showDivergence,showResearchWatch}=
  vm.runInNewContext(src+'\n({liquidityWatch,researchWatch,showDivergence,showResearchWatch})',{h});
function fixture(){
  const days=['18','19','20','23','24','25','27'].map(x=>'2026-11-'+x),asof=days.at(-1);
  return {marketDivergence:{symbols:['^GSPC','SMH','CRWV','ORCL'],asof,
    rows:days.map((d,i)=>[d,100+i,100+i*.5,100-i,100+i*2]),providers:days.map(()=>'YYYY')},
    marketVix:{url,asof,sha256:'a'.repeat(64),rows:days.map((d,i)=>[d,24-i])},
    signals:{derisk:{control:{market_date:asof}}}};
}
test('single and five-day observations share the selected endpoints and distinguish relative from absolute',()=>{
  const d=fixture(),before=JSON.stringify(d);
  const s=liquidityWatch(d,1,'2026-11-27'),f=liquidityWatch(d,5,'2026-11-27');
  assert.equal(s.from,'2026-11-25');assert.equal(f.from,'2026-11-19');
  assert.equal(s.first,19);assert.equal(f.first,23);assert.equal(f.last,18);
  assert.equal(f.fell,true);assert.equal(f.rose,true);assert.equal(f.gap,false);
  assert.equal(f.legs[0].lag,true);assert.equal(f.legs[0].down,false);
  assert.equal(f.legs[1].lag,true);assert.equal(f.legs[1].down,true);
  assert.equal(f.legs[2].lag,false);assert.equal(f.legs[2].down,false);
  assert.equal(JSON.stringify(d),before);
});
test('flats, falling benchmark and rising volatility remain separate observations',()=>{
  const d=fixture();
  d.marketVix.rows[6][1]=19;
  d.marketDivergence.rows[6]=['2026-11-27',105,102.5,95,110];
  const flat=liquidityWatch(d,1,'2026-11-27');
  assert.equal(flat.rose,false);assert.equal(flat.fell,false);
  assert.ok(flat.legs.every(x=>!x.lag && !x.down));
  d.marketVix.rows[6][1]=22;
  d.marketDivergence.rows[6][1]=100;d.marketDivergence.rows[6][2]=101;
  const decline=liquidityWatch(d,1,'2026-11-27');
  assert.equal(decline.legs[0].lag,false);assert.equal(decline.legs[0].down,true);
  assert.equal(decline.rose,false);assert.equal(decline.fell,false);
});
test('no substitute source, date, digest or volatility quote, including a missing middle day',()=>{
  for(const mutate of [v=>v.url+='?other',v=>v.sha256='x'.repeat(64),v=>v.rows.pop(),
      v=>v.asof='2026-11-25',v=>v.rows[3][0]='2026-11-24',v=>v.rows[4][1]=null,
      ...[undefined,'17',true,Infinity,NaN,0,-1].map(x=>v=>v.rows[6][1]=x)]){
    const d=fixture();mutate(d.marketVix);
    const w=liquidityWatch(d,5,'2026-11-27');
    assert.equal(w.first,null);assert.equal(w.last,null);assert.equal(w.fell,null);
    assert.equal(w.rose,true);assert.equal(w.gap,true);
  }
  const d=fixture();delete d.marketVix;
  assert.equal(liquidityWatch(d,1,d.marketDivergence.asof).fell,null);
});
test('incomplete participation stays local and old replays never borrow later evidence',()=>{
  const d=fixture();d.marketDivergence.providers[3]='Y-YY';
  const f=liquidityWatch(d,5,'2026-11-27');
  assert.equal(f.legs[0].lag,null);assert.equal(f.legs[0].down,null);
  assert.equal(f.legs[1].down,true);assert.equal(f.gap,true);
  assert.equal(liquidityWatch(d,1,'2026-11-27').gap,false);
  d.marketDivergence.rows[6][1]=null;
  const day=liquidityWatch(d,1,'2026-11-27');
  assert.equal(day.rose,null);assert.ok(day.legs.every(x=>x.lag===null));
  assert.equal(day.legs[1].down,true);assert.equal(day.fell,true);
  assert.equal(liquidityWatch(d,1,'2026-11-20').gap,false);
  assert.equal(liquidityWatch(d,1,'2026-11-26'),null);
  assert.equal(liquidityWatch(d,5,'2026-11-20'),null);
  assert.equal(liquidityWatch(d,2,'2026-11-27'),null);
  d.signals.derisk.control.market_date='2026-11-25';
  assert.equal(liquidityWatch(d,1,'2026-11-27'),null);
});
test('existing day controls, date picker and 5-day toggle redraw the same volatility panel',()=>{
  const d=fixture(),box=h('article'),dates=[];
  d.marketVix.rows[3][1]=null;
  const select=showDivergence(d,box,day=>dates.push(day));
  const panel=()=>nodes(box).find(x=>x.props.id==='liquidity-watch');
  const button=t=>nodes(box).find(x=>x.tag==='button' && x.text===t);
  assert.equal(panel().props['data-day'],'2026-11-27');assert.equal(panel().props['data-period'],1);
  assert.match(panel().text,/VIX 回落 19.00 → 18.00/);assert.match(panel().text,/标普上涨/);
  assert.ok(nodes(panel()).some(n=>n.props.href===url && n.props.rel.includes('noopener')));
  button('近 5 日').onclick();
  assert.equal(panel().props['data-period'],5);assert.match(panel().text,/VIX 待核/);
  assert.match(panel().text,/缺口/);assert.doesNotMatch(panel().text,/VIX 回落/);
  const picker=nodes(box).find(x=>x.tag==='select');
  picker.value='2026-11-25';picker.onchange();
  assert.equal(panel().props['data-day'],'2026-11-25');
  button('单日').onclick();assert.match(panel().text,/VIX 回落 20.00 → 19.00/);
  select('2026-11-20',false);
  assert.equal(panel().props['data-day'],dates.at(-1));
  assert.equal(nodes(box).filter(n=>n.props.id==='liquidity-watch').length,1);
});
test('China research links use only labeled public figures and separate the five review destinations',()=>{
  const d=data(),box=h('nav');d.privateNotes='do-not-emit';
  const before=JSON.stringify(d);
  showResearchWatch(d,box);
  const links=nodes(box).filter(x=>x.tag==='a');
  assert.deepEqual(links.map(x=>x.props.href),['gap','stage','fund','cash','views'].map(k=>'./admin/#'+k));
  assert.match(links[2].text,/无法确认 ETF 实际申赎/);
  assert.match(links[3].text,/另核成交、收入和实际回款/);assert.match(links[4].text,/事前判断/);
  assert.doesNotMatch(box.text,/do-not-emit/);assert.equal(before,JSON.stringify(d));
  assert.match(html,/<section class="mod" id="china">[^]*?<nav[^>]*id="research-watch"/);
});
test('misdated breadth, failed orders and incomplete inventory are not current proxy readings',()=>{
  const d=data();
  d.ashare.breadth.date='2000-01-01';
  assert.match(researchWatch(d)[1][2],/待核/);
  delete d.ashare.breadth.date;
  assert.match(researchWatch(d)[1][2],/待核/);
  d.china.gauges=[];d.ashare.capitalFlow={status:'failed',value:500};
  d.source_history.at(-1).batch_slot='unmatched';
  const cards=researchWatch(d);
  for(const i of [1,2,3]) assert.match(cards[i][2],/待核/);
  const f=data();
  f.ashare.capitalFlow.value=0;f.ashare.capitalFlow.status='carried';
  f.ashare.capitalFlow.history.at(-1).main_net_yi=0;
  assert.match(researchWatch(f)[2][2],/0\.00 亿元（旧日）/);
  f.ashare.capitalFlow.date='2100-10-01';
  assert.match(researchWatch(f)[2][2],/待核/);
});
test('archived example shows two relative laggards without an absolute decline on the single day',()=>{
  const d=data();
  if(!d.marketVix?.rows.some(r=>r[0]==='2026-12-18'))return;
  const one=liquidityWatch(d,1,'2026-12-18'),five=liquidityWatch(d,5,'2026-12-18');
  assert.equal(one.first,20.38);assert.equal(one.last,17.39);assert.equal(one.rose,true);
  assert.equal(one.legs.filter(x=>x.lag).length,2);assert.ok(one.legs.every(x=>!x.down));
  assert.equal(five.first,23.25);assert.equal(five.last,17.39);assert.ok(five.legs.every(x=>!x.lag));
});

test('only a separately qualified last close may use a supplemental feed',()=>{
  const d=fixture(),m=d.marketVix;
  m.supplemental={url:'https://query2.finance.yahoo.com/v8/finance/chart/%5EVIX?range=1mo&interval=1d&includePrePost=false',
    date:m.asof,sha256:'c'.repeat(64)};
  assert.equal(liquidityWatch(d,1,m.asof).supplement,true);
  assert.equal(liquidityWatch(d,1,'2026-11-25').supplement,false);
  m.supplemental.date='2026-11-25';
  assert.equal(liquidityWatch(d,1,m.asof).first,null);
  m.supplemental.date=m.asof;m.supplemental.url='https://fixture.example';
  assert.equal(liquidityWatch(d,5,m.asof).last,null);
});

test('provisional breadth is labeled on its own day instead of the last Asia close',()=>{
  const d=data(),t=d.mainline.review.asof;
  d.ashare.breadth={date:t.slice(0,10),up:2,down:5};
  const prior=d.source_history.at(-1),anchor=d.timeline.entries.at(-1);
  prior.current_Asia_completed_date='2025-01-06';
  prior.batch_slot=anchor.batch_slot='same';anchor.snap=t;
  assert.match(researchWatch(d)[1][2],/盘中 · 2 涨 \/ 5 跌/);
  d.ashare.breadth.date='2025-01-06';
  assert.doesNotMatch(researchWatch(d)[1][2],/盘中|待核/);
});
