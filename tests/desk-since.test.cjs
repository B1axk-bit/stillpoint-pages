'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto}=require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];

function setup(store=new Map()){
  const nodes=new Map(), handlers={};
  function el(key){
    if(!nodes.has(key)) nodes.set(key,{value:'',innerHTML:'',textContent:'',
      addEventListener:(t,f)=>{handlers[key+t]=f;},classList:{add(){},remove(){},contains(){return false;}},
      focus(){},scrollIntoView(){}});
    return nodes.get(key);
  }
  const saves=[];
  const ctx=vm.createContext({crypto:webcrypto,TextEncoder,URL,window:{addEventListener(){}},
    document:{querySelector:el,querySelectorAll:()=>[],getElementById:el,addEventListener:(k,v)=>{handlers[k]=v;}},
    localStorage:{getItem:key=>store.get(key)??null,setItem:(k,v)=>store.set(k,v)},
    saves,fetch(){throw Error('no network')}});
  const run=s=>vm.runInContext(s,ctx);
  run(source);
  run('canWrite=true;write=(...args)=>saves.push(args)');
  const load=(feed,stamp='2026-12-21 06:31')=>{
    ctx.feed=feed;ctx.stamp=stamp;
    return run('DATA={candidates:feed,points:{},candidatesGenerated:stamp};renderReview();loadVisit()');
  };
  const click=dataset=>handlers.click({target:{closest:key=>key==='button'?{dataset,classList:{contains(){return false;}}}:null}});
  return {load,run,click,saves,el,store,html:()=>el('#news-visit').innerHTML,body:()=>el('#groups').innerHTML,
    search:value=>handlers['#review-searchinput']({target:{value}})};
}
function row(id,status='待核实',extra={}) {
  return {id,status,date:'2026-12-18',source:'source',why:[],evidence:'article do not persist',suggest:{},...extra};
}
const original=row('sensitive-news-id');
const sample=[original,row('A','待确认',{suggest:{class:'幅度',cluster:'融资压力',toward:'支持'}}),
  row('B','待确认',{suggest:{class:'新独立',cluster:'订单实证',toward:'支持'}}),
  row('C','待确认',{suggest:{class:'幅度',cluster:'融资压力',toward:'失效'}}),
  row('D','待确认',{suggest:{class:'记忆'}}),row('E','待核实',{duplicate_of:original.id}),row('F','重复候选',{duplicate_of:original.id}),
  row('rule','待确认',{origin:'lamp'}),row('G','不计分线索')];

test('first complete visit stores only salted news ID digests and timestamps, re-export and lamp churn add none',async()=>{
  const h=setup();
  assert.equal(h.store.size,0);
  await h.load([original]);
  assert.match(h.el('#news-visit').textContent,/首次/);
  const before=[...h.store.values()][0];
  assert.doesNotMatch(before,/sensitive|article|source|待核/);
  assert.match(JSON.parse(before).keys[0],/^[0-9a-f]{32}$/);
  await h.load([{...original,prepared_at:'changed'},row('newLamp','待确认',{origin:'lamp'})]);
  assert.match(h.html(),/新增 0 条新闻/);
  assert.equal([...h.store.values()][0],before);
  h.run('GH.branch="other"');
  await h.load([original]);
  assert.equal(h.store.size,2);
  assert.notDeepEqual(JSON.parse([...h.store.values()][1]).keys,JSON.parse(before).keys);
});

test('new-only counts preserve source decisions, history, gap and search scopes, and prohibit bulk writes', async()=>{
  const h=setup();
  await h.load([original]);await h.load(sample);
  assert.match(h.html(),/新增 7 条新闻/);
  assert.match(h.html(),/可能改分 3.*待核实 1.*仅记忆 1.*重复 1/);
  assert.match(h.html(),/订单实证 支持 1 \/ 反证 0.*融资压力 支持 1 \/ 反证 1/);
  h.click({visit:'filter'});
  assert.match(h.body(),/data-id="A"/);
  h.click({group:'verify'});
  assert.match(h.body(),/data-id="E"/);
  assert.doesNotMatch(h.body(),/data-id="sensitive-news-id"/);
  h.click({group:'repeat'});h.click({bulk:'repeat'});
  assert.doesNotMatch(h.body(),/data-bulk/);
  h.search('sensitive-news-id');
  assert.match(h.el('#review-overview').innerHTML,/未决 2 \/ 7/);
  h.click({visit:'filter'});
  assert.match(h.el('#review-overview').innerHTML,/未决 3 \/ 9/);
  assert.deepEqual(h.saves,[]);
});

test('reopening retains unread changes until explicit mark; stale sessions cannot overwrite it',async()=>{
  const h=setup(),second=setup(h.store);
  await h.load([original]);await h.load(sample);await second.load(sample);
  assert.match(second.html(),/新增 7 条新闻/);
  h.click({visit:'mark'});
  const raw=[...h.store.values()][0];
  second.click({visit:'mark'});
  assert.match(second.el('#news-visit').textContent,/未写入/);
  assert.equal([...h.store.values()][0],raw);
  await h.load(sample);
  assert.match(h.html(),/新增 0 条新闻/);
  assert.deepEqual(h.saves,[]);
});

test('withdrawn records returning later and already decided items never re-enter the new pending queue', async()=>{
  const h=setup();
  await h.load([original]);
  await h.load([row('next')]);h.click({visit:'mark'});
  h.run('decisions={A:{action:"reject"}}');
  await h.load(sample);
  h.click({visit:'filter'});
  assert.match(h.html(),/可能改分 2/);
  h.click({group:'verify'});
  assert.doesNotMatch(h.body(),/data-id="sensitive-news-id"/);
  assert.equal(h.run('decisions.A.action'),'reject');
});

test('failed, empty, duplicate, rolled back and missing storage data never advance a checkpoint',async()=>{
  const h=setup();
  await h.load([]);await h.load([original,original]);
  h.run("ghComputation.status='failed'");await h.load(sample);
  assert.equal(h.store.size,0);
  h.run("ghComputation.status='ready'");
  await h.load([original]);const raw=[...h.store.values()][0];
  await h.load(sample,'2026-12-20 06:31');
  assert.match(h.el('#news-visit').textContent,/无法比对/);
  assert.equal([...h.store.values()][0],raw);
  h.run('localStorage.getItem=()=>{throw Error()}');
  await h.load(sample);
  assert.match(h.el('#news-visit').textContent,/无法比对/);
  h.click({group:"verify"});
  assert.match(h.body(),/data-id="sensitive-news-id"/);
});

test('same-batch polling preserves the first visit notice until storage or candidates change',async()=>{
  const h=setup();
  await h.run('DATA={candidates:[{id:"first"}],candidatesSha:"a",candidatesGenerated:"2026-12-21 06:31"};loadVisit()');
  const before=[...h.store.values()][0];
  await h.run('DATA={...DATA,candidates:[{id:"first"}]};loadVisit()');
  assert.equal(h.run('newsVisit.at==null && newsVisit.source===DATA.candidates'),true);
  assert.equal([...h.store.values()][0],before);
  await h.run('DATA={...DATA,candidatesSha:"b",candidates:[{id:"first"},{id:"second"}]};loadVisit()');
  assert.match(h.html(),/新增 1 条新闻/);
  const other=setup();
  await other.run('DATA={candidates:[{id:"first"}],candidatesSha:"a",candidatesGenerated:"2026-12-21 06:31"};loadVisit()');
  const [key,raw]=[...other.store][0];
  other.store.set(key,JSON.stringify({...JSON.parse(raw),at:1}));
  await other.run('loadVisit()');
  assert.equal(other.run('newsVisit.at'),1);
  assert.deepEqual(other.saves,[]);
});
