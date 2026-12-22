const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const row = (id,status='待确认',cls='噪声',extra={}) => ({
  id, status, date:'2025-01-01', source:'样本', evidence:'测试 '+id, why:[],
  suggest:{class:cls,toward:'支持',strength:'S',layer:'部署',cluster:'部署受阻'}, ...extra
});

function harness(candidates, decisions={}, synced=[]) {
  const nodes = new Map(), handlers = {}, writes = [];
  function node(key) {
    if (!nodes.has(key)) nodes.set(key,{
      innerHTML:'',textContent:'',classList:{add(){},remove(){}},
      addEventListener(type,fn){handlers[key+' '+type]=fn;},focus(){},scrollIntoView(){}
    });
    return nodes.get(key);
  }
  const data = {candidates,points:{'新独立|支持':{S:3}},lamps:[],version:'fixture',generated:'2025-01-01',
    themes:[{theme:'样本',score:77,alerts:[],derisk:{tier:1,why:[]}}]};
  const ctx=vm.createContext({
    URL, input:{data,decisions,synced},writes,
    document:{querySelector:node,querySelectorAll:()=>[],getElementById:id=>node('#'+id),addEventListener:(k,fn)=>{handlers[k]=fn;}},
    localStorage:{getItem(){return null;}}, window:{addEventListener(){},confirm(){return false;}},
    fetch(){throw new Error('network access is not allowed');}
  });
  const run=code=>vm.runInContext(code,ctx);
  run(script);
  run('DATA=input.data; decisions=input.decisions; synced=new Set(input.synced); write=(...args)=>writes.push(args);renderAll()');
  const click=dataset=>{
    const button={dataset,classList:{contains(){return false;}},closest:()=>null};
    handlers.click({target:{closest:key=>key==='button'?button:null}});
  };
  return {run, node, writes, data,click,search:value=>handlers['#review-search input']({target:{value}}),
    content:()=>node('#groups').innerHTML,overview:()=>node('#review-overview').innerHTML,
    groups:()=>JSON.parse(run('JSON.stringify(Object.fromEntries(Object.entries(reviewModel(DATA.candidates,decisions,synced).groups).map(([k,a])=>[k,a.map(c=>c.id)])))'))};
}

test('one destination per current ID, historical and manual decisions kept outside pending total',()=>{
  const feed=[row('A','待确认','新独立'),row('B','待确认','幅度'),row('C','待确认','记忆'),
    row('D'),row('E','待确认',''),row('F','待核实'),row('G','不计分线索'),row('H','重复候选'),
    row('I','已记过'),row('J'),row('K'),row('L','未识别'),row('A')];
  const before=JSON.stringify(feed);
  const h=harness(feed,{J:{action:'reject'},Z:{action:'confirm'},Y:{action:'add'}},['J','K']);
  assert.deepEqual(h.groups(),{score:['A','B'],memory:['C'],other:['D','E'],verify:['F'],clue:['G'],
    repeat:['H'],unknown:['L'],dup:['I'],done:['J','K'],history:['Z'],own:['Y']});
  assert.equal(h.node('#cnt-review').textContent,'9');
  assert.match(h.overview(),/本期 12 条，未决 9 条，其中待确认 5 条/);
  assert.match(h.content(),/data-g="score"/);
  h.click({group:'done'});
  assert.match(h.content(),/已驳回/);
  assert.equal(JSON.stringify(feed),before);
  assert.equal(h.writes.length,0);
});

test('search covers sources, missing evidence and IDs without narrowing the global badge or exposing bulk actions',()=>{
  const h=harness([row('A'),row('B','待核实','',{gap:'缺少原件',sources:[{title:'Company Update'}]}),row('C-203','重复候选')]);
  h.run('canWrite=true');
  h.search('COMPANY 原件');
  assert.match(h.content(),/data-g="verify"[\s\S]*?data-id="B"/);
  assert.match(h.overview(),/未决 1 \/ 3 条/);
  assert.equal(h.node('#cnt-review').textContent,'3');
  h.search('测试 C-203');
  assert.match(h.content(),/data-g="repeat"/);
  assert.doesNotMatch(h.content(),/data-bulk/);
  h.click({bulk:'repeat'});h.click({bulk:'noise'});
  assert.equal(h.writes.length,0);
  h.search('zzzz');
  assert.match(h.content(),/没有匹配/);
});

test('read-only and cancelled bulk commands write nothing; only original noise and other-topic suggestions are eligible',()=>{
  const h=harness([row('A'),row('B','待确认','他题'),row('C','待确认',''),row('D','待核实'),row('E','不计分线索'),row('F')],{F:{action:'confirm'}});
  assert.match(h.content(),/data-bulk="noise" data-count="2" disabled/);
  h.click({bulk:'noise'});h.click({bulk:'dup'});
  assert.equal(h.writes.length,0);
  h.run('canWrite=true;renderAll()');
  h.click({bulk:'noise',count:'2'});
  h.run('window.confirm=()=>true');
  h.click({bulk:'noise',count:'3'});
  assert.equal(h.writes.length,0);
  h.click({bulk:'noise',count:'2'});
  assert.deepEqual(h.writes.map(([id])=>id),['A','B']);
  assert.deepEqual(h.groups().other,['C']);
  assert.deepEqual(h.groups().verify,['D']);
  assert.deepEqual(h.groups().clue,['E']);
});

test('repeat families follow direct references, retain history and do not merge unrelated missing links',()=>{
  const repeat=(id,ref)=>row(id,'重复候选','噪声',{duplicate_of:ref,event_key:'same'});
  const h=harness([repeat('A','X'),repeat('B','X'),repeat('C','D'),repeat('D','Z'),
    repeat('E','missing'),repeat('F'),repeat('G'),row('X')],{Z:{action:'confirm',evidence:'往期'}});
  h.click({group:'repeat'});
  const rendered=h.content();
  assert.equal((rendered.match(/<details class="event"/g)||[]).length,6);
  assert.match(rendered,/2 条重复报道 · 1 个已注明来源/);
  assert.match(rendered,/查看主条 X/);
  assert.match(rendered,/查看关联报道 D/);
  assert.match(rendered,/往期复核/);
  assert.match(rendered,/主条 missing 不在/);
  assert.doesNotMatch(rendered,/data-related="missing"/);
  h.run("showRelated('Z')");
  assert.match(h.content(),/data-g="history"[\s\S]*data-id="Z"/);
  assert.equal(h.writes.length,0);
});

test('navigation reaches a reference outside the page and paging never changes the evidence or scores',()=>{
  const h=harness(Array.from({length:19},(_,i)=>row('s'+i,'待确认','新独立')));
  const before=JSON.stringify(h.data);
  assert.equal((h.content().match(/data-id=/g)||[]).length,8);
  h.click({page:'1'}); assert.match(h.content(),/data-id="s8"/);
  h.run("showRelated('s17')");
  assert.match(h.content(),/data-id="s17"/);
  assert.equal((h.content().match(/data-id=/g)||[]).length,3);
  assert.match(h.content(),/\+3/);
  assert.equal(JSON.stringify(h.data),before);
  assert.equal(h.writes.length,0);
});

test('an older category stays selected only for its own row; summary, evidence and links remain inert',()=>{
  const c=row('C','待确认','新独立',{brief:{zh:'公开摘要'},evidence:'另一个事实 <script>',original_url:'javascript:alert(1)',
    sources:[{title:'<img src=x>',url:'javascript:bad()'}]});
  c.suggest.cluster='样本旧分类';
  const h=harness([c]);
  assert.match(h.content(),/公开摘要[\s\S]*另一个事实 &lt;script&gt;/);
  assert.match(h.content(),/<option selected>样本旧分类<\/option>/);
  assert.doesNotMatch(h.content(),/<script>|<img |javascript:/);
  assert.doesNotMatch(h.run('editorHTML({})'),/样本旧分类/);
});

test('sync panel opens for saving, errors and pending recalculations without changing the current score',()=>{
  const h=harness([row('A')]);
  for (const state of ['pending','failed','saved']) {
    h.node('#review-tools').open=false;
    h.run("ghSaves.set('A',{state:'"+state+"',id:'A',data:{action:'confirm'}});renderAll()");
    assert.equal(h.node('#review-tools').open,true);
    assert.equal(h.data.themes[0].score,77);
    assert.equal(h.data.themes[0].derisk.tier,1);
  }
  assert.equal(h.writes.length,0);
});

test('case cards show the original review window, privacy marker and title without opening the body',()=>{
  const h=harness([]);
  h.run("DATA.cases={updated:'fixture',cases:[{no:1,date:'2025-01-01',title:'标题<例>',private:true,review:'未来窗口待核',body:'正文'}],extra:[]};renderCases()");
  const [summary,body]=h.node('#cases').innerHTML.split('</summary>');
  assert.match(summary,/含持仓/);
  assert.match(summary,/case-title">标题&lt;例&gt;/);
  assert.match(summary,/case-review">[\s\S]*未来窗口待核/);
  assert.doesNotMatch(summary,/<table>/);
  assert.match(body,/正文/);
});

test('private panels start hidden even while the active tab is selected', () => {
  assert.match(html, /<div class="wrap locked" id="app">/);
  assert.match(html, /#app\.locked \.tabs,\s*#app\.locked \.pane\s*\{display:none\}/);
  assert.match(html, /function start\(\)\s*\{\s*\$\("#app"\)\.classList\.remove\("locked"\)/);
});

test('a hidden change still invalidates a draft when the card markup is identical',()=>{
  const h=harness([row('A')]);
  h.run('canWrite=true;renderAll();reviewDrafts.set("A",{base:JSON.stringify(DATA.candidates[0])})');
  const panel=h.node('#groups'),markup=panel.innerHTML;
  let replacements=0;
  Object.defineProperty(panel,'innerHTML',{get:()=>markup,set:html=>{assert.equal(html,markup);replacements++;}});
  h.run('renderAll()');
  assert.equal(replacements,0);
  assert.equal(h.run('reviewDrafts.size'),1);
  h.data.candidates[0].revision=2;
  h.run('renderAll()');
  assert.equal(replacements,1);
  assert.equal(h.run('reviewDrafts.size'),0);
  assert.deepEqual(h.writes,[]);
});
