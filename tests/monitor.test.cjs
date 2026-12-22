'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const test=require('node:test'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const src=html.split('/* monitor: models */')[1].split('/* monitor: presentation */')[0];
const {compareSessions, monitorSnapshot, monitorCompare, monitorSaved}=vm.runInNewContext(src+'\n({compareSessions,monitorSnapshot,monitorCompare,monitorSaved})');
const read=()=>JSON.parse(html.split('id="page-data">')[1].split('</script>')[0]);
const fixture=()=>({
  marketDivergence:{symbols:['^GSPC','SMH','CRWV','ORCL'],asof:'2026-11-30',providers:Array(6).fill('YYYY'),
    rows:['19','20','23','24','25','30'].map((x,i)=>['2026-11-'+x,100+i,110-i,110+i,100-i])},
  signals:{derisk:{control:{market_date:'2026-11-30'}}}
});
test('daily and five-session changes use row endpoints and leave prices and scores untouched',()=>{
  const d=fixture(), before=JSON.stringify(d);
  const single=compareSessions(d,1),five=compareSessions(d,5);
  assert.equal(single.length,5);assert.equal(five.length,1);assert.equal(five[0].from,'2026-11-19');
  assert.equal(five[0].values[0].toFixed(2),'5.00');assert.equal(five[0].values[1].toFixed(2),'-4.55');
  assert.deepEqual(JSON.parse(JSON.stringify(five[0].splits)),[[0,1],[1,2],[2,3]]);
  assert.equal(before,JSON.stringify(d));
});
test('flat, opposite, unknown stay distinct and an unavailable quote never rolls the window backwards',()=>{
  const d=fixture(),m=d.marketDivergence;
  m.rows[5][1]=m.rows[0][1];m.rows[0][3]=null;m.providers[0]='YY-Y';
  const five=compareSessions(d,5)[0];
  assert.equal(five.values[2],null);assert.equal(five.values[0],0);assert.equal(five.splits.length,0);
  assert.equal(five.values[3].toFixed(2),'-5.00');
  for(const v of [0,NaN,'5',null,-3,Infinity]){
    m.rows[5][4]=v;assert.equal(compareSessions(d,5)[0].values[3],null);
  }
});
test('wrong series, stale dates, duplicate dates and invalid periods cannot become current spreads',()=>{
  for(const change of [m=>m.asof='2026-12-01',m=>m.rows.reverse(),m=>m.rows[1][0]=m.rows[0][0],m=>m.providers.pop(),m=>m.symbols.reverse(),m=>m.rows[0][0]='2026-02-30']){
    const d=fixture();change(d.marketDivergence);assert.equal(compareSessions(d,1).length,0);
  }
  assert.equal(compareSessions(fixture(),2).length,0);
});
test('published regular closes align to the date on the controls, including the 11/26 holiday and 11/27 early close',()=>{
  const data=read(), daily=compareSessions(data,1),five=compareSessions(data,5);
  assert.equal(daily.at(-1).to,data.signals.derisk.control.market_date);
  assert.equal(daily.find(r=>r.to==='2026-11-27').from,'2026-11-25');
  assert.equal(daily.find(r=>r.to==='2026-12-11').values[2].toFixed(2),'-7.24');
  const window=five.find(r=>r.to==='2026-12-15');
  assert.equal(window.from,'2026-12-08');assert.equal(window.values[3].toFixed(2),'11.46');
});
test('baseline stores a small allowlist, preserves zero, rejects corrupt and incomplete snapshots',()=>{
  const d=read(),s=d.signals; s.derisk.why='hidden';
  const v=monitorSnapshot(s,d.mainline.review.asof,null,'等待',0),json=JSON.stringify(v);
  assert.equal(monitorSaved(json).score,0);assert.equal(json.includes('hidden'),false);assert.ok(json.length<1000);
  assert.equal(monitorCompare(v,monitorSaved(json)).length,0);
  for(const raw of ['{','null','[]',JSON.stringify({...v,lights:[null]})]) assert.equal(monitorSaved(raw),null);
  delete s.tally.lamps['①'];assert.equal(monitorSnapshot(s,v.stamp,null,'等待',0),null);
});
test('visits compare real votes, separate confirmation and raw colors and keep the overall tier independent',()=>{
  const d=read(),a=monitorSnapshot(d.signals,d.mainline.review.asof,null,'等待',1);
  const b=JSON.parse(JSON.stringify(a));a.lights[0]=['grey','grey',1];b.lights[0]=['green','grey',3];
  a.floors[0]=2;b.floors[0]=1;
  const view=monitorCompare(a,b);
  assert.equal(view.length,2);assert.match(view[0][1],/2 档 → 1 档/);
  assert.match(view[1][1],/本期灰 → 绿，确认仍灰，有效票 1 → 3/);
});
