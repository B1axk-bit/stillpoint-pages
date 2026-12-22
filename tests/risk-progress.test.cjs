'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const source = html.slice(html.indexOf('  function riskControlView(dr){'), html.indexOf('  function riskControlNode(dr){')) +
  html.slice(html.indexOf('/* risk progress start */'), html.indexOf('/* risk progress end */'));
function h(tag, props, ...children){
  return {tag, props, children:children.flat(Infinity),
    appendChild(x){this.children.push(x)}, replaceChildren(){this.children=[]}};
}
const render = vm.runInNewContext(source + '\nrenderRiskProgress', {h, Intl});
function flat(x){
  return x==null ? '' : typeof x==='object' ? x.children.map(flat).join('') : String(x);
}
function fixture(){
  const t = '2026-02-05T08:00:00+08:00', day = '2026-02-04';
  const p = {marketDate:day, evaluatedAt:t, reviewedAt:t, dates:{
    theme_structure:{triggeredOn:'2026-01-04',loweredOn:day,confirmedOn:[]},
    multi_lamp_pressure:{triggeredOn:'2026-01-05',loweredOn:null,confirmedOn:['2026-02-04']}
  }};
  const reasons = [
    {id:'theme_structure',tier:1,status:'release_pending',reason:'价格证据',release_condition:'复核低点'},
    {id:'multi_lamp_pressure',tier:2,status:'held_pending_review',reason:'三灯证据',release_condition:'复核有效票',private:'NOT-PUBLIC'}
  ];
  const control = {market:'US',market_date:day,evaluated_at:t,evidence_asof:t,reasons,
    downgrade:{clear_periods:0,required_periods:2}};
  return {mainline:{review:{asof:t,review_complete:true}},signals:{
    derisk:{tier:2,control},riskProgress:p,checks:[{n:'①',name:'踩踏'},{n:'②',name:'融资'}],
    tally:{lamps:{'①':{raw:'green',confirmed:'grey',valid:3,thin:false},
      '②':{raw:'grey',confirmed:'grey',valid:0,thin:true}}}
  }};
}
test('progress uses only original per-control dates and separates current from confirmed lamps',()=>{
  const data=fixture(), before=JSON.stringify(data), root=h('div');
  render(data,root);
  render(data,root);
  assert.equal(root.children.length,1);
  const text=flat(root), summary=flat(root.children[0].children[0]);
  assert.match(summary,/三灯约束 1\/2 期/);
  assert.match(summary,/价格约束 02\/04 已降至 1 档/);
  for (const value of ['本期绿 · 确认灰','有效票 0 · 有效票不足','已确认 2026-02-04',
                        '价格约束 · 1 档0/2 期','复核低点','复核有效票','触发 2026-01-05']){
    assert.ok(text.includes(value),value);
  }
  assert.doesNotMatch(text,/NOT-PUBLIC/);
  assert.equal(JSON.stringify(data),before);
});
test('a missing projection leaves the previous summary in place and a stale one cannot show progress',()=>{
  const root=h('div'), old=fixture();
  delete old.signals.riskProgress;
  render(old,root);
  assert.equal(flat(root),'');
  for(const mutate of [
    x=>x.signals.riskProgress.marketDate='2026-01-02',
    x=>x.signals.derisk.control.evaluated_at='2026-02-05T09:00:00+08:00',
    x=>x.mainline.review.has_new_ledger_evidence=true,
    x=>x.mainline.review.review_complete=false
  ]){
    const x=fixture(); mutate(x); render(x,root);
    assert.match(flat(root),/待复检/);
    assert.doesNotMatch(flat(root),/已降至|已确认/);
  }
});
test('unknown or duplicated dates are not confirmations, and counts are never inherited from another risk',()=>{
  for(const dates of [null, ['2026-02-03','2026-02-03'],['2026-02-05'],['2026-01-05'],['2026-02-30']]){
    const x=fixture(), root=h('div');
    x.signals.riskProgress.dates.multi_lamp_pressure.confirmedOn=dates;
    render(x,root);
    assert.match(flat(root),/三灯约束 期数待核/);
    assert.doesNotMatch(flat(root),/已确认/);
  }
});
test('a previous risk episode cannot announce a new reduction',()=>{
  const x=fixture(), root=h('div');
  x.signals.riskProgress.dates.theme_structure.triggeredOn='2026-02-03';
  x.signals.riskProgress.dates.theme_structure.loweredOn='2026-01-17';
  render(x,root);
  assert.doesNotMatch(flat(root),/2026-01-17|已降至/);
});

test('legacy standalone tier and the still-held floor are separate and unknown evidence is never a zero',()=>{
  const x=fixture(), root=h('div'), d=x.signals.derisk;
  d.legacy={tier:0};
  d.control.reasons.push({id:'legacy',label:'旧规则风险约束',tier:1,status:'held_pending_review',
    reason:'本期原判定',release_condition:'检查触发原因'});
  x.signals.riskProgress.dates.legacy={triggeredOn:'2026-01-02',loweredOn:null,confirmedOn:[]};
  render(x,root);
  assert.match(flat(root),/本期单独计算为 0 档。解除证据尚未确认，原约束仍保留 1 档。/);
  assert.match(flat(root),/检查触发原因/);
  delete d.legacy;
  render(x,root);
  assert.doesNotMatch(flat(root),/本期单独计算/);
  assert.match(flat(root),/本期原判定/);
});
