'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const start = html.indexOf('  function currentComparison('), end = html.indexOf('  function makeSources(',start);
assert.ok(start>=0 && end>start);
const {currentComparison,changeKind,sourceWhen,sourceSubset,editionStamp} = vm.runInNewContext(
  html.slice(start,end)+'\n({currentComparison,changeKind,sourceWhen,sourceSubset,editionStamp})'
);

function sample(){
  const stamp = h=>'2028-03-02T'+h+':00:00+08:00';
  const before={date:'2028-02-29',state:'平',change:'维持',value:0};
  const comparison={generatedAt:stamp('18'),reviewedAt:stamp('17'),previousAt:stamp('06'),readAt:stamp('16'),
    market:'2028-03-01',since:'03/02早轮',size:3,displayed:1,votesSame:true,
    changes:[{name:'示例',shown:true,before,after:{...before,date:'2028-03-01'}}],
    excluded:[{name:'另一项',date:'2028-02-29',reasons:['缺项']}]};
  return {dataHealth:{generated_at:comparison.generatedAt,comparison},
    mainline:{review:{review_complete:true,has_new_ledger_evidence:false,asof:comparison.reviewedAt}},
    header:{changes:{since:comparison.since}},signals:{derisk:{control:{market_date:comparison.market}}}};
}

test('real zero, leap day, and date-only changes remain distinct from state and value changes',()=>{
  const x=sample(), c=x.dataHealth.comparison, row=c.changes[0];
  assert.equal(currentComparison(x),c);
  assert.equal(changeKind(row),'仅日期变化');
  row.after.change='上升';
  assert.equal(changeKind(row),'状态变化');
  row.after.value=-0.01;
  assert.equal(changeKind(row),'数值变化');
});
test('omit comparisons across mismatched review, health, baseline or market periods',()=>{
  for(const alter of [
    x=>delete x.dataHealth.comparison, x=>delete x.mainline.review.review_complete,
    x=>x.mainline.review.has_new_ledger_evidence=true, x=>x.dataHealth.generated_at+='1',
    x=>x.mainline.review.asof+='1', x=>x.header.changes.since='上周',
    x=>x.signals.derisk.control.market_date='2028-02-29'
  ]){
    const x=sample();alter(x);
    assert.equal(currentComparison(x),null);
  }
});
test('do not infer changes from unchanged rows, incomplete reads or invalid coverage',()=>{
  for(const alter of [
    c=>c.previousAt=c.readAt, c=>c.readAt='2028-03-03T01:00:00+08:00',
    c=>c.changes[0].after.date='2028-02-31',c=>c.changes[0].after=c.changes[0].before,
    c=>c.changes[0].after.value=null, c=>c.excluded[0].reasons=null,
    c=>c.size=1, c=>c.displayed=4,c=>c.votesSame='false'
  ]){
    const x=sample();alter(x.dataHealth.comparison);
    assert.equal(currentComparison(x),null);
  }
});
const am={id:'source_20280302_AM_read',date:'2028-03-01',name:'ABC 信用',status:'carried'};
const pm={...am,id:'source_20280302_PM_read',status:'partial'};
const old={id:'reference',date:'2028-02-29',name:'其他',links:[{label:'统计年报'}]};
const list=[pm,am,old];
test('edition follows the scheduled label even if the review was delayed',()=>{
  assert.equal(editionStamp('2028-03-02 周四早轮复核'),'source_20280302_AM_');
  assert.equal(editionStamp('时间待核'),'');
  assert.deepEqual(sourceSubset(list,editionStamp('2028-03-02 周四午轮复核'),'edition',''),[pm]);
  assert.equal(sourceSubset(list,'','edition','').length,0);
});
test('distinguish identical source names, retaining original source dates',()=>{
  assert.equal(sourceWhen(am),'2028-03-02 早轮复核');
  assert.equal(sourceWhen(pm),'2028-03-02 午轮复核');
  assert.equal(sourceWhen(old),old.date);
  assert.equal(sourceWhen({}),'日期待核');
  assert.deepEqual(sourceSubset(list,'','all',' ABC   早轮 2028-03-01 '),[am]);
});
test('gaps only use the explicit source status and search leaves all originals intact',()=>{
  const before=JSON.stringify(list);
  assert.deepEqual(sourceSubset(list,'','gap','abc'),[pm,am]);
  assert.deepEqual(sourceSubset(list,'','all','统计年报'),[old]);
  assert.equal(sourceSubset(list,'','all','没有这项').length,0);
  assert.equal(JSON.stringify(list),before);
});

test('manual source batches match only their own snapshot minute',()=>{
  const current={...am,id:'source_20280302_1353_fx'}, prior={...am,id:'source_20280302_1018_fx'};
  const key=editionStamp('2028-03-02 周四盘中 · 手动更新 13:53');
  assert.equal(key,'source_20280302_1353_');
  assert.equal(sourceWhen(current),'2028-03-02 13:53 手动快照');
  assert.deepEqual(sourceSubset([am,prior,current,pm],key,'edition',''),[current]);
  assert.equal(editionStamp('2028-03-02 手动更新 24:60'),'');
});
