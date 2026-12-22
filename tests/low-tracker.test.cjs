'use strict';
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const test=require('node:test'), assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const src=html.split('/* low tracker start */')[1].split('/* low tracker end */')[0];
const lowTracker=vm.runInNewContext(src+'\nlowTracker');
function fixture() {
  // Includes the US Thanksgiving holiday and Friday's early close.
  const dates=['23','24','25','27','30'].map(d=>'2026-11-'+d), asof=dates.at(-1);
  return {signals:{derisk:{control:{market_date:asof}}},
    marketLows:{asof,symbols:['SMH','CRWV','ORCL'],providers:['NNN','NNN','YYY','YYY','YYY'],
      rows:dates.map((d,i)=>[d,[10,9,8,8.5,9][i],20,30])},
    marketDivergence:{asof,symbols:['^GSPC','SMH','CRWV','ORCL'],providers:['CNNN','CNNN','YYYY','YYYY','YYYY'],
      rows:dates.map((d,i)=>[d,100,[11,10,8.9,10,11][i],20,31])}};
}
test('a strict lower low and a close exactly at the reference form a same-day recovery',()=>{
  const d=fixture(), before=JSON.stringify(d);
  const [a,b]=lowTracker(d,'2026-11-24');
  assert.equal(a.broken,true); assert.equal(a.distance,0);
  assert.equal(a.event.status,'recovered'); assert.equal(a.event.recoveredOn,a.date);
  assert.equal(a.event.streak,1); assert.equal(a.event.lostOn,null);
  assert.equal(b.broken,false); assert.equal(b.event,null);
  assert.equal(lowTracker(d,'2026-11-23')[0].broken,null);
  assert.equal(JSON.stringify(d),before);
});
test('a new break never moves an older anchor, and each rebound uses completed closes only',()=>{
  const d=fixture();
  const [a]=lowTracker(d,'2026-11-25');
  assert.equal(a.events.length,2);
  assert.equal(a.event.status,'pending'); assert.equal(a.event.recoveredOn,null);
  assert.equal(a.event.anchor,9); assert.equal(a.event.anchorProvider,'N');
  assert.equal(a.events[1].status,'lost'); assert.equal(a.events[1].lostOn,a.date);
  assert.equal(a.events[1].streak,0); assert.equal(a.events[1].anchor,10);
  const [z]=lowTracker(d);
  assert.equal(z.prevDate,'2026-11-27'); assert.equal(z.broken,false);
  assert.equal(z.event.recoveredOn,'2026-11-27'); assert.equal(z.event.streak,2);
  const prior=z.events[1];
  assert.equal(prior.recoveredOn,'2026-11-24'); assert.equal(prior.firstLostOn,'2026-11-25');
  assert.equal(prior.lastRecoveredOn,'2026-11-27'); assert.equal(prior.recoveries,2);
  assert.equal(prior.status,'recovered'); assert.equal(prior.streak,2);
  assert.equal(prior.distance.toFixed(2),'10.00'); assert.equal(z.distance.toFixed(2),'29.41');
});
test('missing and impossible values stay local and never bridge an unobserved session',()=>{
  for(const v of [null,0,-1,NaN,Infinity,'8',false,8.91]){
    const d=fixture(); d.marketLows.rows[2][1]=v;
    const [a,b]=lowTracker(d,'2026-11-25');
    assert.equal(a.low,null); assert.equal(a.broken,null); assert.equal(b.low,20);
    assert.equal(lowTracker(d,'2026-11-27')[0].prevLow,null);
  }
  const d=fixture(); d.marketDivergence.rows[3][2]=null;d.marketDivergence.providers[3]='Y-YY';
  const [a]=lowTracker(d,'2026-11-27');
  assert.equal(a.event.status,'unknown'); assert.equal(a.event.distance,null); assert.equal(a.close,null);
  assert.equal(lowTracker(d)[0].event.streak,1); assert.equal(lowTracker(d)[0].event.gap,true);
  d.marketLows.providers[0]='YNN';
  assert.equal(lowTracker(d,'2026-11-24')[0].broken,null);
});
test('a missing close breaks the streak but cannot prove a second recovery',()=>{
  const d=fixture();
  d.marketDivergence.rows[2][2]=null; d.marketDivergence.providers[2]='Y-YY';
  d.marketLows.rows[2][1]=null; d.marketLows.providers[2]='-YY';
  const [a]=lowTracker(d);
  assert.equal(a.event.recoveredOn,'2026-11-24'); assert.equal(a.event.lastRecoveredOn,'2026-11-24');
  assert.equal(a.event.recoveries,1); assert.equal(a.event.streak,2);
  assert.equal(a.event.gap,true); assert.equal(a.event.lostOn,null);
});
test('stale or unaligned snapshots cannot become live episodes',()=>{
  for(const mutate of [d=>delete d.marketLows,d=>delete d.marketDivergence,
      d=>d.signals.derisk.control.market_date='2026-12-01',d=>d.marketLows.symbols.reverse(),
      d=>d.marketDivergence.symbols.reverse(),d=>d.marketLows.providers.pop(),
      d=>d.marketLows.rows[1][0]='2026-11-23',d=>d.marketLows.rows[1][0]='2026-11-26',
      d=>d.marketLows.rows[2][0]=d.marketDivergence.rows[2][0]='2026-11-28']){
    const d=fixture();mutate(d);assert.equal(lowTracker(d).length,0);
  }
  assert.equal(lowTracker(fixture(),'2026-11-26').length,0);
});
test('published December observations retain original lows and omit future recoveries on replay',()=>{
  const d=JSON.parse(html.split('id="page-data">')[1].split('</script>')[0]);
  if (!d.marketLows) {
    assert.equal(lowTracker(d).length,0);
    assert.equal(lowTracker(d,'2026-12-18').length,0);
    return;
  }
  const [a,b,c]=lowTracker(d,'2026-12-18');
  assert.equal(a.prevLow.toFixed(6),'447.864014');assert.equal(b.prevLow.toFixed(6),'49.945000');
  assert.equal(c.prevLow.toFixed(6),'116.490997');
  assert.equal(a.event.date,'2026-12-15');assert.equal(a.event.streak,3);
  assert.equal(b.event.date,'2026-12-14');assert.equal(b.event.streak,4);
  assert.equal(c.event.date,'2026-12-11');assert.equal(c.event.streak,6);
  const [then]=lowTracker(d,'2026-12-15');
  assert.equal(then.event.status,'pending');assert.equal(then.event.recoveredOn,null);
  assert.equal(then.events[1].date,'2026-12-11');assert.equal(then.events[1].status,'lost');
  assert.equal(then.events[1].lostOn,'2026-12-15');assert.equal(a.events[1].lastRecoveredOn,'2026-12-16');
  assert.equal(lowTracker(d,'2026-11-19')[1].low,44.765);
});
