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
