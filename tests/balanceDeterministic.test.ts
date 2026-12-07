import { describe, expect, it } from 'vitest';
import { evaluateBalance } from '../server/balance-ai/rules';
import type { BalanceAllocation, BalanceFacts, BalanceIntensity } from '../src/modules/energy-efficiency/balanceAiContract';

function sample(values: number[]): BalanceFacts {
  const metric: BalanceIntensity = { name:'单位产品能耗',metricId:'specific',unit:'tce/t',denominatorName:'产量',productBased:true,sourceIds:['meter','output'],
    months:values.map((energy,index)=>({month:index+1,energy,output:100})) };
  return {period:{year:2026,grain:'month',month:values.length},periodState:'closed',allocations:[],objects:[{
    id:'A',name:'车间甲',kind:'一级用能单元',parent:'企业',consumption:[],evidence:[],gaps:[],intensity:metric,
  }]};
}

describe('确定性诊断独立样本',()=>{
  it.each([
    [[100,101,110.09],0,4],[[100,108,116.64],1,3],[[100,100,115],1,2],[[100,100,85],0,4],
  ] as const)('强度准入 %j',(values,count,level)=>{
    const result=evaluateBalance(sample([...values]));
    expect(result.findingCount).toBe(count);
    expect((result.highlights[0]?.reportFindings?.[0] ?? result.observations[0].finding).level).toBe(level);
  });
  it('跨年一月只使用同口径的有效十二月',()=>{
    const facts=sample([115]);
    const metric=facts.objects[0].intensity!;
    metric.annualBaseline={throughMonth:12,months:[{month:12,energy:100,output:100}],sourceIds:['last-year']};
    expect(evaluateBalance(facts).highlights[0].reportFindings?.[0].metrics?.[2].value).toBeCloseTo(15);
    metric.annualBaseline.months[0].output=0;
    expect(evaluateBalance(facts).findingCount).toBe(0);
    delete metric.annualBaseline;
    expect(evaluateBalance(facts).findingCount).toBe(0);
  });
  it('年度同品种同方向合并，多个能源和相反方向分别保留，缺报与填零分开',()=>{
    const facts=sample([]);
    facts.period={year:2026,grain:'year',month:12};
    facts.objects[0].consumption=['蒸汽','天然气'].map(name=>({name,energyTypeId:name,unit:'GJ',sourceIds:[name],
      months:[0,10,20,20,null].map((v,i)=>({month:i+1,closed:true,standardCoalAmount:v,physicalAmount:v,deviation:null}))}));
    const r=evaluateBalance(facts);
    expect(r.highlights).toHaveLength(1);
    expect(r.findingCount).toBe(4);
    expect(r.highlights[0].reportFindings?.map(f=>f.affectedMonths)).toEqual(expect.arrayContaining([[1,2],[3,4]]));
  });
  it('分配分别保留两个方向，只有连续三个月才标持续扩大',()=>{
    const facts=sample([]);
    facts.period.month=3;
    const row=(gap:number,id:string):BalanceAllocation=>({energyTypeId:id,name:id,unit:'GJ',distributed:100,unallocated:Math.max(gap,0),
      overAllocated:Math.max(-gap,0),unallocatedTce:Math.max(gap,0),overAllocatedTce:Math.max(-gap,0),externalOutput:0,confirmedLoss:0,sourceIds:[id]});
    facts.allocations=[1,2,3].map(month=>({month,rows:[row(month,'热力'),row(-month,'蒸汽')]}));
    expect(evaluateBalance(facts).observations).toHaveLength(2);
    facts.analysisRules={allocationPercent:1};
    let r=evaluateBalance(facts);
    expect(r.findingCount).toBe(2);
    expect(r.highlights[0].reportFindings?.every(f=>f.judgement.includes('增至'))).toBe(true);
    facts.allocations.splice(1,1);
    r=evaluateBalance(facts);
    expect(r.highlights[0].reportFindings?.some(f=>f.judgement.includes('增至'))).toBe(false);
  });
  it('反向变化门槛须显式配置，天然气建议使用本品种',()=>{
    const facts=sample([100,101]);
    const obj=facts.objects[0];
    obj.intensity!.months[1].output=95;
    obj.consumption=[{name:'天然气',energyTypeId:'gas',unit:'Nm³',sourceIds:['gas'],months:[100,101].map((v,i)=>({month:i+1,closed:true,physicalAmount:v,standardCoalAmount:v,deviation:null}))}];
    expect(evaluateBalance(facts).findingCount).toBe(0);
    facts.analysisRules={reverseChange:{outputDropPercent:4,energyRisePercent:0.5}};
    const result=evaluateBalance(facts);
    expect(result.findingCount).toBe(1);
    expect(JSON.stringify(result.highlights)).not.toMatch(/电价|班次用电|班次电耗/);
  });
  it('已记录的计量边界变化阻断环比，保留独立有效的目标',()=>{
    const facts=sample([100,130]);
    const metric=facts.objects[0].intensity!;
    metric.months[0].basisVersion='旧计量范围';
    metric.months[1].basisVersion='新计量范围';
    const result=evaluateBalance(facts);
    expect(result.highlights[0].reportFindings?.map(f=>f.category)).toEqual(['boundary']);
    expect(result.highlights[0].reportFindings?.[0].judgement).toContain('环比');
    expect(result.observations).toHaveLength(0);
  });
  it('保留本期与上月的分项单耗，但不自动推荐历史参照月',()=>{
    const facts=sample([100,101,130]);
    const obj=facts.objects[0];
    obj.intensity!.months[2].output=80;
    obj.consumption=[{name:'天然气',energyTypeId:'gas',unit:'Nm³',sourceIds:['gas'],months:[100,101,130].map((amount,index)=>({
      month:index+1,closed:true,physicalAmount:amount,standardCoalAmount:amount,deviation:null,
    }))}];
    const analysis = evaluateBalance(facts).highlights[0].reportFindings?.[0].analysis;
    expect(analysis).toHaveLength(1);
    expect(analysis?.[0]).toContain('单位产品天然气用量从');
  });
  it('对标与强度独立、P1抑制受阻指标，稳定排序保留长对象名及所有目标',()=>{
    const facts=sample([100,85]);
    const obj=facts.objects[0];
    obj.name='生产用能单元'.repeat(25);
    obj.benchmarks=Array.from({length:20},(_,i)=>({id:'electric-'+i,name:'电耗'+i,unit:'kWh/t',actual:120,target:100,direction:'low',sourceIds:['target']}));
    const before=evaluateBalance(facts);
    expect(before.findingCount).toBe(20);
    expect(before.observations[0].finding.title).toContain('改善');
    expect(before.highlights[0].reportFindings?.every(f=>!f.decomposition)).toBe(true);
    obj.benchmarks.reverse();
    expect(evaluateBalance(facts)).toEqual(before);
    obj.blockers=[{metricId:'electric-1',reason:'产品计量边界发生变化'}];
    const after=evaluateBalance(facts);
    expect(after.highlights[0].reportFindings?.[0].level).toBe(1);
    expect(after.findingCount).toBe(20);
  });
});
