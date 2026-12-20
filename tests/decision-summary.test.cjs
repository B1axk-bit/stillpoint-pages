'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const source = html.slice(html.indexOf('  function riskControlView(dr){'),html.indexOf('  function riskControlNode(dr){')) +
  html.match(/  var LAMP = .*?;/)[0] + '\n' +
  html.slice(html.indexOf('  function decisionView(data){'),html.indexOf('  /* verdict */'));

function fixture() {
  const at = '2026-02-05T08:00:00+08:00';
  return {
    verdict: {stance:'等待', sub:'当期原文',chips:[],brief:{asof:at,basis:'有待核实的回款',change:'核实到账后复检',
      next:[{name:'示例',detail:'核实结算日',private:'hidden-value'}]}},
    mainline: {theme:'示例',score:77,review:{asof:at, review_complete:true}},
    header: {changes:{items:[],since:'前次'}},
    signals: { checks:[{n:'①',name:'示例灯',state:'red',trend:'变化'},{n:'②',name:'另一灯',state:'grey',trend:'观察'}],
      tally:{lamps:{'①':{raw:'amber',confirmed:'red',valid:3},'②':{raw:'grey',confirmed:'grey',valid:0,thin:true}}},
      derisk: {tier:2,legacy:{tier:0},control:{version:'test',status:'active',market_date:'2026-02-04',minimum_tier:2,
        reasons:[{id:'own',tier:1,label:'主题',source_path:'hidden-value'},{id:'multi_lamp_pressure',tier:2,release_condition:'按本期规则复核'}],
        downgrade:{allowed:false,clear_periods:0,required_periods:2},next_review_at:'2026-02-05T23:00:00Z'}}
    }
  };
}
function run(data) {
  const ids=new Map();
  function h(tag,props,...children){
    return {tag,props,children:children.flat(Infinity),appendChild(x){this.children.push(x);}};
  }
  const $=id=>{if(!ids.has(id))ids.set(id,h('div'));return ids.get(id);};
  const api=vm.runInNewContext(source+'\n({decisionView,renderDecision,lightLabel,checkTrend})',{D:data,h,$,add:(el,x)=>el.appendChild(x),Intl});
  const view=api.decisionView(data);
  api.renderDecision(view);
  function flatten(n){return n==null?'':typeof n==='object'?(n.textContent||'')+(n.children||[]).map(flatten).join(''):String(n);}
  return {view,api,read:id=>flatten($(id)),nodes:[...ids.values()]};
}
test('decision summary is bound to the completed review and renders supplied timing in Beijing',()=>{
  const d=fixture(), {read}=run(d);
  assert.match(read('v-stance'),/等待/);
  assert.equal(read('v-sub'),d.verdict.brief.basis);
  assert.equal(read('v-condition'),d.verdict.brief.change);
  assert.match(read('v-evidence'),/核实结算日/);
  assert.match(read('v-due'),/2026-02-06 07:00 北京时间/);
});
test('a stale, absent or partial brief cannot replace a newer narrative',()=>{
  for(const brief of [undefined,null,{}, {asof:'old',basis:'旧',change:'旧'}, {...fixture().verdict.brief,change:'  '}]){
    const d=fixture();d.verdict.brief=brief;const {read,view}=run(d);
    assert.equal(read('v-sub'),'当期原文');assert.equal(view.change,'');assert.equal(view.evidence.length,0);
  }
});
test('unfinished review and new ledger evidence each surface a warning and suppress the old brief',()=>{
  for (const state of [{review_complete:false},{has_new_ledger_evidence:true}]){
    const d=fixture();Object.assign(d.mainline.review,state);const {read}=run(d);
    assert.match(read('v-stance'),/待复检/);assert.match(read('v-condition'),/尚未完成/);
    assert.doesNotMatch(read('v-evidence'),/核实结算日/);
  }
});
test('same-session rendering does not advance confirmations or mutate input and never exports private fields',()=>{
  const d=fixture(), before=JSON.stringify(d);
  for(let i=0;i<2;i++){
    const {nodes,read}=run(d), text=read('decision-risk');
    for(const value of ['当前风险2 档','改善确认 0/2','三灯约束2 档','旧规则对照0 档','按本期规则复核','77','不代表胜率'])assert.ok(text.includes(value),value);
    assert.doesNotMatch(JSON.stringify(nodes),/hidden-value/);
  }
  assert.equal(JSON.stringify(d),before);
});
test('raw and confirmed colors can diverge without changing the effective tier',()=>{
  const d=fixture();d.signals.derisk.tier=3;d.mainline.score=0;
  const {view,nodes,read}=run(d);
  assert.equal(view.tier,3);assert.equal(view.score,0);assert.equal(view.explanation,'');
  assert.match(read('decision-risk'),/当前风险3 档/);
  assert.match(JSON.stringify(nodes),/本期黄灯，确认红灯，有效票 3/);
  assert.match(JSON.stringify(nodes),/有效票 0，有效票不足/);
});
test('grey lamp glossary handles missing colors and explains thin votes in search',()=>{
  const d=fixture(), {api}=run(d);
  assert.equal(api.lightLabel('grey'),'灰灯');
  for(const state of ['unknown','constructor',null,undefined]) assert.equal(api.lightLabel(state),'待核');
  assert.match(api.checkTrend(d.signals.checks[1]),/有效票不足/);
  assert.doesNotMatch(api.checkTrend(d.signals.checks[0]),/不足/);
});
test('missing tier and score are distinct from actual zero',()=>{
  const d=fixture();d.mainline.score=null;d.signals.derisk=null;
  const {read}=run(d);assert.match(read('decision-risk'),/当前风险待核/);
  assert.doesNotMatch(read('decision-risk'),/0 档|旧规则对照|改善确认|undefined|NaN/);
  d.signals.derisk={tier:0};assert.match(run(d).read('decision-risk'),/当前风险0 档/);
});
test('summary data is inert text, including next-evidence labels',()=>{
  const d=fixture();d.verdict.brief.next[0].name='<img src=x>';d.verdict.brief.change='<script>bad()</script>';
  const {read,nodes}=run(d);assert.match(read('v-evidence'),/<img src=x>/);assert.equal(read('v-condition'),d.verdict.brief.change);
  assert.doesNotMatch(JSON.stringify(nodes),/"tag":"(?:img|script)"/);
});
test('the installation menu has a unique keyboard target and the summary retains the supporting sections',()=>{
  for(const id of ['in-cl','verdict','decision','decision-next','decision-themes','decision-updates','ss','signals','mainline','agenda','paths']){
    assert.equal(html.split('id="'+id+'"').length,2,id);
  }
});
