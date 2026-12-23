'use strict';
// Synthetic fixtures shared by the offline VM and fully intercepted browser.
module.exports=function fixture(){
  const day='2024-04-03',at=day+'T19:50:30+08:00';
  const proposal={metric:'close',op:'gt',level:3210.25,horizon:5,text:'示例假设 <img src=x> 条件变化'};
  const votes=['data','fund','rates','macro','bear'].map((role,i)=>({role,at,call:['pass','yes','no','yes','no'][i],
    reason:['口径尚待核实。','价格与份额同步改善。','现金流尚待验证。','需求出现改善。','覆盖不足，预期可能过强。'][i],invalid:'若口径变化则重估。'}));
  const record={id:'SP-MOCK-A',source:'mac',kind:'pilot',day,at,topic:'同日量价能否相互印证？',model:'测试模型',baseline:'no',
    votes,call:'pass',summary:'先核对证据，再观察次日表现。',invalid:'若信号不能持续则撤回假设。',proposal,memory_used:['样例历史 <del>'],
    eligible:false,exclusion:'演练不计成绩',windows:[]};
  const pending={id:record.id,...proposal,status:'pending',target:null,value:null};
  const scores=[1,5,20].flatMap(horizon=>['data','fund','rates','macro','bear','lead','baseline'].map(role=>({
    role,horizon,total:0,hits:0,false_positive:0,false_negative:0,abstain:0,paired:0,improved:0,worsened:0})));
  return {schema:1,mode:'simulation_only',affects_score:false,affects_risk:false,affects_buy:false,as_of:day,
    reports:[record,{...record,id:'SP-MOCK-B',topic:'复查历史市场宽度 <script>',source:'cloud',kind:'cloud',model:'云端样例',
      votes:[{role:'price',reason:'广度不足'}],proposal:null,exclusion:'仅供参考'}],
    observations:[pending,{...pending,id:'SP-EXAMPLE',target:day,level:3000,value:3000,status:'missed'}],
    scores,memory:['继续核对投资者结构。','上次会审提出的假设仍需核验。']};
};

// Standalone synthetic record for prospective diagnostics. No archived/pilot rows enter the counts.
module.exports.focus=function focus(d,empty=false){
  d.focus={registered:0,late:0,pending:0,gap:0,complete:0,latest:null,
    reversal:{total:0,hits:0,paired:0,paired_hits:0,lead_hits:0,separate:0,separate_hits:0,separate_lead_hits:0},
    bear:{both:0,opposed:0,can_correct:0,would_harm:0,improved:0,worsened:0,missed:0,avoided:0,abstained:0}};
  if(empty)return d;
  d.receipts={owners:{},reports:{}};
  const cases=[
    ['2024-02-26','2024-03-04',1,'yes'], ['2024-02-27','2024-03-05',-1,'yes'],
    ['2024-03-04','2024-03-11',1,'no'], ['2024-03-05','2024-03-12',0,'no'],
    ['2024-03-11','2024-03-18',1,'pass'], ['2024-04-03','2024-04-12',null,'yes']
  ];
  for(const [day,due,move,call] of cases){
    const id='SP-SAMPLE-'+day,template=d.reports[0];
    const votes=template.votes.map(v=>({...v,call:v.role==='bear'?'yes':day==='2024-02-26'?'no':v.call,at:day+'T18:20:00+08:00'}));
    const windows=[1,5,20].map(horizon=>({horizon,date:horizon===5?due:null,
      status:horizon===5&&move!=null?'complete':'pending',return_pct:horizon===5?move:null}));
    d.reports.push({...template,id,kind:'signal',day,eligible:true,call,at:day+'T18:25:00+08:00',votes,windows,proposal:null,
      before:{at:day+'T18:00:00+08:00',asked_at:day+'T18:05:00+08:00',call:'no',sha256:'d'.repeat(64)}});
    d.receipts.owners[day]=id;d.receipts.reports[id]='a'.repeat(64);
  }
  Object.assign(d.focus,{registered:6,complete:5,pending:1,
    reversal:{total:5,hits:3,paired:4,paired_hits:3,lead_hits:2,separate:2,separate_hits:2,separate_lead_hits:1},
    bear:{both:5,opposed:5,can_correct:3,would_harm:2,improved:1,worsened:1,missed:1,avoided:1,abstained:1,solo:1,solo_hits:1},
    latest:{day:'2024-04-03',at:'2024-04-03T19:00:00+08:00',window:'pending',due:'2024-04-12',
      reversal:'no',before:'no',bear:'yes',lead:'yes',reason:''}});
  return d;
};
