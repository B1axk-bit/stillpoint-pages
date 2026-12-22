'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const src=html.split('/* monitor: models */')[1].split('  function compareSessions')[0]+
          html.split('/* chain model */')[1].split('/* chain presentation */')[0];
const view=vm.runInNewContext(src+'\nchainView');
function fixture(){
  const asof='2026-09-02T16:30:00+08:00',previousAsOf='2026-09-02T06:30:00+08:00';
  return {timeline:{entries:[{batch_slot:'20260902-16',snap:asof}]},
    mainline:{theme:'美股 AI',review:{asof,review_complete:true,has_new_ledger_evidence:false}},
    source_history:[{batch_slot:'20260902-16',prior_verdict:{brief:{asof:previousAsOf}}}],
    supplyChain:{asof,previousAsOf,items:['orders','deployment','collections','financing'].map((id,i)=>({
      id,subject:'X',title:'标题',label:['订单','部署','回款','融资'][i],date:'2026-08-14',
      evidence:'依据',counter:'限制',question:'问题',updated:i===1||i===2,
      sources:[{date:'2026-08-14',label:'公告',url:'https://www.sec.gov/Archives/edgar/data/'+[1,2,2,3][i]+'/report.htm'}]
    }))}};
}
test('one newly reviewed primary filing can support two stages without double counting',()=>{
 const d=fixture(), before=JSON.stringify(d), result=view(d);
 assert.equal(result.count,1);
 assert.equal(result.shared[1][0],'回款');
 assert.equal(result.shared[2][0],'部署');
 assert.equal(result.items[1].date,'2026-08-14');
 assert.equal(before,JSON.stringify(d));
 d.supplyChain.items.forEach(x=>x.updated=false);
 assert.equal(view(d).count,0);
});
test('chain is hidden after an unreviewed change, stale comparison, other theme or incomplete stage',()=>{
 for(const f of [x=>delete x.supplyChain,x=>x.mainline.review.review_complete=false,x=>x.mainline.review.has_new_ledger_evidence=true,
    x=>x.mainline.theme='其他',x=>x.timeline.entries[0].snap='2026-09-03T06:00:00+08:00',x=>x.source_history[0].batch_slot='wrong',
    x=>x.supplyChain.previousAsOf=x.supplyChain.asof,x=>x.supplyChain.items.reverse(),x=>x.supplyChain.items.pop(),
    x=>x.supplyChain.items[0].counter='',x=>x.supplyChain.items[1].sources=[],x=>x.supplyChain.items[1].sources[0].url='javascript:void(0)',
    x=>x.supplyChain.items[0].sources[0].date='2027-09-01']){
   const d=fixture();f(d);assert.equal(view(d),null);
 }
});
test('the published chain only renders on the reviewed edition, with the four ordered observation stages',()=>{
 const data=JSON.parse(html.split('id="page-data">')[1].split('</script>')[0]);
 if(!data.supplyChain){assert.equal(view(data),null);return;}
 assert.equal(view(data).items.map(x=>x.label).join('→'),'订单→部署→回款→融资');
 assert.equal(view(data).asof,data.mainline.review.asof);
});
