const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.resolve(__dirname,'../admin/index.html'),'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const fixture = (id, gap='',source_limit='') => ({
  id,gap,source_limit,date:'2026-01-01',source:'资料甲',evidence:'报道 '+id,status:'待核实',verification:'gap',
  suggest:{},why:[]
});

function setup(feed) {
  const handlers={},els=new Map(),actions=[];
  const node=key=>{
    if(!els.has(key))els.set(key,{addEventListener:(type,fn)=>{ handlers[key+':'+type]=fn; },
      focus(){},scrollIntoView(){},classList:{add(){},contains(){return false;}}});
    return els.get(key);
  };
  const ctx=vm.createContext({
    document:{getElementById:id=>node('#'+id),querySelector:node,querySelectorAll:()=>[],addEventListener:(key,fn)=>{handlers[key]=fn;}},
    URL,window:{addEventListener(){}},localStorage:{getItem(){return null;}},
    fetch(){throw new Error('offline only');}, feed,actions
  });
  const run=source=>vm.runInContext(source,ctx);
  run(script);
  run('DATA={candidates:feed,points:{}};write=(...args)=>actions.push(args);renderReview();');
  return {
    run,actions,main:()=>node('#groups').innerHTML,counts:()=>node('#review-overview').innerHTML,
    click:dataset=>handlers.click({target:{closest:k=>k==='button'?{dataset,classList:{contains(){return false;}},closest:()=>null}:null}}),
    search:value=>handlers['#review-search:input']({target:{value}})
  };
}

test('overlapping text matches use gap and source limit only, while each candidate keeps one ID',()=>{
  const rows=[fixture('A','原件403，日期待核','未能独立核对付款'),fixture('B','无可比样本'),fixture('C')];
  rows[2].evidence='旧标题提过正文和付款';
  const before=JSON.stringify(rows);
  const h=setup(rows);
  const counts=JSON.parse(h.run('JSON.stringify(Object.fromEntries(Object.entries(gapBuckets(feed)).map(([k,items])=>[k,items.map(x=>x.id)])))'));
  assert.deepEqual(counts,{all:['A','B','C'],body:['A'],date:['A'],compare:['A','B'],execution:['A'],other:['C']});
  h.click({gapFilter:'execution'});
  assert.match(h.main(),/口径限制中提到「付款」/);
  assert.match(h.main(),/data-id="A"/);
  assert.doesNotMatch(h.main(),/data-id="[BC]"|data-bulk|data-act="confirm"/);
  h.click({gapFilter:'other'});
  assert.match(h.main(),/data-id="C"/);
  assert.match(h.counts(),/未决 3 条/);
  assert.equal(JSON.stringify(rows),before);
  assert.equal(h.actions.length,0);
});

test('gap filters reset pagination, work within search, and never hide a direct related link',()=>{
  const h=setup([...Array.from({length:10},(_,i)=>fixture('item'+i,'日期未明')),fixture('other','缺原文')]);
  h.click({gapFilter:'date'});h.click({page:'1'});
  assert.match(h.main(),/data-id="item9"/);
  h.click({gapFilter:'body'});
  assert.equal(h.run('desk.page'),0);
  h.search('item9');
  assert.match(h.main(),/data-gap-filter="body" aria-pressed="true"/);
  assert.match(h.main(),/没有匹配/);
  h.click({gapFilter:'date'});
  assert.match(h.main(),/data-id="item9"/);
  assert.match(h.counts(),/未决 1 \/ 11/);
  h.run('showRelated("other")');
  assert.match(h.main(),/data-id="other"/);
  assert.match(h.main(),/data-gap-filter="all" aria-pressed="true"/);
  assert.equal(h.actions.length,0);
});

test('duplicate notes quote conditions and negation and keep every report and its original controls',()=>{
  const r=(key,note)=>({...fixture(key,'',note),status:'重复候选',verification:'news_body',duplicate_of:'main'});
  const a='与此前相同，没有新增付款。',b='若新增合同，再复核。';
  const rows=[r('A',a),r('B',a),r('C',b),r('D','新增评论 <img src=x>，尚待核实。')];
  const h=setup(rows);
  assert.match(h.main(),/3 段预填摘录/);
  const notePanel=h.main().split('class="event-notes"')[1].split('</div>')[0];
  assert.equal(notePanel.split(a).length-1,1);
  assert.ok(notePanel.includes(b));
  assert.match(notePanel,/&lt;img src=x&gt;/);
  assert.doesNotMatch(h.main(),/<img/);
  assert.equal((h.main().match(/data-delta-id=/g)||[]).length,3);
  assert.equal((h.main().match(/data-id=/g)||[]).length,4);
  assert.equal((h.main().match(/data-act="edit"/g)||[]).length,4);
  assert.equal(h.actions.length,0);
});

test('titles, gaps, dates, and score notes do not establish an increment',()=>{
  const note='新增订单待核。';
  const rows=[{verification:'title_only'},{verification:'gap'},{verification:'news_body',gap:'全文未取'},
    {verification:'primary',source_limit:'无新增建议分。'},{verification:'primary',source_limit:'前一日与本次日期不同。'}]
    .map((x,i)=>({...fixture(String(i),'',note),status:'重复候选',duplicate_of:'outside',...x}));
  const h=setup(rows);
  assert.match(h.main(),/未提取到相关原句/);
  assert.match(h.main(),/3 条仅标题或来源待补/);
  assert.doesNotMatch(h.main(),/data-delta-id|class="event-notes"/);
  assert.equal(h.actions.length,0);
});

test('missing parent bridges to a recorded historical ID on an exact file match only',()=>{
  const h=setup([{...fixture('child'),status:'重复候选',duplicate_of:'absent'}]);
  h.run("DATA.candidatesSha='a'.repeat(40); decisions.older={cid:'older',date:'2026-01-01',action:'confirm',source:'示例'}");
  h.run("DATA.reviewLinks=reviewLinks({text:JSON.stringify({version:1,candidatesSha:DATA.candidatesSha,links:{absent:'older'}})})");
  assert.match(h.run("relatedHTML('absent')"),/data-related="older"/);
  h.run('renderReview()');
  assert.match(h.main(),/往期复核/);
  assert.match(h.run("relatedHTML('child')"),/data-related="child"/);
  assert.equal(h.run("resolveRelated('constructor')"),'');
  h.run("DATA.candidatesSha='b'.repeat(40)");
  assert.equal(h.run("resolveRelated('absent')"),'');
  h.run("DATA.candidatesSha='a'.repeat(40);delete decisions.older");
  assert.equal(h.run("resolveRelated('absent')"),'');
  assert.equal(h.run("reviewLinks({text:'invalid'})"),null);
  assert.deepEqual(h.actions,[]);
});
