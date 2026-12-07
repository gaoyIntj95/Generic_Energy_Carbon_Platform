import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BalanceAiService } from '../server/balance-ai/service';
import { balanceOpportunityQuestion } from '../src/modules/energy-efficiency/balanceAiContract';
import type { BalanceFacts, BalanceObjectFacts } from '../src/modules/energy-efficiency/balanceAiContract';

function unit(id: string, energy = 106, output = 102): BalanceObjectFacts {
  return { id, name: id, kind: '一级用能单元', parent: '企业', evidence: [], gaps: [], consumption: [],
    intensity: { name: '单位产品综合能耗', metricId: 'specific', unit: 'tce/t', denominatorName: '产量',
      productBased: true, sourceIds: [id+'-meter',id+'-output'], months: [
        { month: 1, energy: 100, output: 100 }, { month: 2, energy, output },
      ] } };
}
function analyze(...objects: BalanceObjectFacts[]) {
  const facts: BalanceFacts = { objects, period:{year:2026,month:2,grain:'month'},allocations:[] };
  const service = new BalanceAiService();
  const { diagnosis } = service.diagnose({ period:'测试期间', cutoff:'', attachmentIds:[], issues:[], facts });
  const analysis = diagnosis.analysis!;
  return { diagnosis, analysis, primary: analysis.themes.find(t=>t.id===analysis.primaryThemeId)! };
}

describe('独立分析主题', () => {
  it('折标差额巧合相等但两期总量边界不同，禁止归因和据此生成措施', () => {
    const object = unit('车间',106,95);
    object.consumption = [{name:'电力',unit:'kWh',energyTypeId:'electricity',sourceIds:['meter'],
      months:[94,100].map((value,index)=>({month:index+1,physicalAmount:value*100,standardCoalAmount:value,closed:true,deviation:null}))}];
    const item = analyze(object).analysis.themes.find(t=>t.kind==='decomposition')!;
    expect(item.decomposition?.net).toBe(6);
    expect(item.energyChanges).toBeUndefined();
    expect(item.opportunity).toBeUndefined();
    expect(item.explanation).not.toContain('来自');
  });
  it('零正式异常也可用同向非零贡献解释净变化', () => {
    const { primary, diagnosis } = analyze(unit('甲'));
    expect(diagnosis.findingCount).toBe(0);
    expect(primary.decomposition?.scale).toBe(2);
    expect(primary.decomposition?.intensity).toBeCloseTo(4);
    expect(primary.decomposition?.net).toBe(6);
  });
  it('轻微恶化缺少专项证据时只记录观察', () => {
    const { analysis, diagnosis } = analyze(unit('轻微变化', 100.01, 100));
    expect(diagnosis.findingCount).toBe(0);
    expect(diagnosis.observations).toHaveLength(1);
    expect(analysis.optimizationOpportunities).toEqual([]);
  });
  it('大量轻微变化保留观察，只有找到专项证据的候选才占机会名额', () => {
    const lightChanges = Array.from({ length: 24 }, (_, i) => unit(`跟踪单元-${i}`, 100.01, 100));
    const documentedGaps = Array.from({ length: 5 }, (_, i) => {
      const object = unit(`对标单元-${i}`, 103 + i, 100);
      object.benchmarks = [{ id: 'specific', name: object.intensity!.name, unit: 'tce/t', actual: (103 + i) / 100,
        target: 1, direction: 'low', sourceIds: [object.id + '-target'] }];
      return object;
    });
    const { analysis, diagnosis } = analyze(...lightChanges, ...documentedGaps);
    expect(diagnosis.findingCount).toBe(0);
    expect(diagnosis.observations?.filter(item => item.object.startsWith('跟踪单元'))).toHaveLength(24);
    expect(analysis.optimizationOpportunities?.map(item => item.title.split(' · ')[0]))
      .toEqual(['对标单元-4', '对标单元-3', '对标单元-2', '对标单元-1', '对标单元-0']);
  });
  it('S07B 的 24 个微小变动有闭合分项也只保留观察', () => {
    const fixture = JSON.parse(readFileSync('outputs/20261127-balance-stage5/inputs/S07B.json', 'utf8'));
    const service = new BalanceAiService();
    const { diagnosis } = service.diagnose(fixture);
    expect(diagnosis.observations).toHaveLength(24);
    expect(diagnosis.analysis?.optimizationOpportunities).toEqual([]);
    service.close();
  });

  it.each([
    { name: '大规模低比例', base: 10000, after: 10020, output: 100, expected: true, impact: 20 },
    { name: '总量高而强度影响小', base: 10000, after: 10202, output: 102, expected: false, impact: 2 },
    { name: '绝对影响临界', base: 10000, after: 10005, output: 100, expected: true, impact: 5 },
  ])('$name 依据强度贡献筛选', ({ name, base, after, output, expected, impact }) => {
    const object = unit(name, after, output);
    object.intensity!.months[0].energy = base;
    object.consumption = [{ name: '电力', unit: 'kWh', energyTypeId: 'electricity', sourceIds: ['meter'],
      months: [base, after].map((value, index) => ({ month: index + 1, physicalAmount: value * 100,
        standardCoalAmount: value, closed: true, deviation: null })) }];
    const { analysis } = analyze(object);
    const theme = analysis.themes.find(entry => entry.kind === 'decomposition')!;
    expect(theme.metrics[2].value).toBeLessThan(1);
    expect(theme.decomposition?.intensity).toBeCloseTo(impact);
    expect(analysis.optimizationOpportunities?.length).toBe(expected ? 1 : 0);
  });
  it('同指标改善且未达目标，保留未过异常阈值的目标差距', () => {
    const o = unit('乙',99,100);
    o.benchmarks = [{ id:'specific',name:o.intensity!.name,unit:'tce/t',actual:.99,target:.96,direction:'low',sourceIds:['target'] }];
    const { primary, analysis, diagnosis } = analyze(o);
    expect(primary.kind).toBe('benchmark');
    expect(primary.metrics[2].value).toBeCloseTo(3.125);
    expect(diagnosis.findingCount).toBe(0);
    expect(analysis.themes.find(t=>t.basis==='previous-month')?.metrics[2].value).toBeCloseTo(-1);
    expect(analysis.optimizationOpportunities).toHaveLength(1);
    const opportunity = analysis.optimizationOpportunities![0];
    expect(opportunity.themeId).toBe(primary.id);
    expect(opportunity.evidenceThemeIds).toHaveLength(2);
    expect(opportunity.targetScenario?.amount).toBeCloseTo(3);
  });
  it.each([12, 10])('年度达标差额只使用 1 到 %i 月完整且同范围的读数', through => {
    const object = unit('装配车间');
    const months = Array.from({ length: through }, (_, index) => ({ month: index + 1, energy: 110, output: 100 }));
    object.intensity = { ...object.intensity!, months, annualBaseline: { throughMonth: through,
      months: months.map(point => ({ ...point, energy: 100 })), sourceIds: ['前年台账'] } };
    object.benchmarks = [{ id: 'specific', name: object.intensity.name, unit: 'tce/t', actual: 1.1,
      target: 1, direction: 'low', sourceIds: ['target'], annualCoverage: { throughMonth: through, targetApplicable: true } }];
    const service = new BalanceAiService();
    const facts: BalanceFacts = { period: { year: 2026, grain: 'year', month: 12 }, periodState: through === 12 ? 'closed' : 'open',
      annualThroughMonth: through, allocations: [], objects: [object] };
    const analyzeYear = () => service.diagnose({ period: '2026 年度', cutoff: '', issues: [], attachmentIds: [], facts }).diagnosis;
    const complete = analyzeYear();
    expect(complete.annualComparison?.throughMonth).toBe(through);
    expect(complete.analysis?.optimizationOpportunities?.[0].targetScenario?.amount).toBeCloseTo(10 * through);
    expect(complete.analysis?.optimizationOpportunities?.[0].targetScenario?.periodLabel).toBe(`2026 年 1—${through} 月`);
    delete object.benchmarks[0].annualCoverage;
    const unchecked = analyzeYear();
    expect(unchecked.analysis?.themes.some(theme => theme.kind === 'benchmark')).toBe(false);
    expect(unchecked.review?.gaps.some(gap => gap.label.includes('对标依据待核对'))).toBe(true);
    object.benchmarks[0].annualCoverage = { throughMonth: through, targetApplicable: true };
    object.intensity.months = months.filter(point => point.month !== 5);
    const missing = analyzeYear();
    expect(missing.annualComparison).toBeUndefined();
    expect(missing.analysis?.optimizationOpportunities?.[0].targetScenario).toBeUndefined();
    expect(missing.review?.gaps).toContainEqual({ label: '装配车间 · 单位产品综合能耗年度比较暂不可用', action: '核对 2026 年 5 月的用能和业务量台账。' });
    service.close();
  });
  it('定向研判按同一快照给出证据和复测方法，分配差额独立核查', async () => {
    const scenario = archived('六月-输入').snapshot;
    const service = new BalanceAiService();
    const response = service.diagnose({ ...scenario, attachmentIds: [] });
    const analysis = response.diagnosis.analysis!;
    const opportunity = analysis.optimizationOpportunities!.find(item => item.title.includes('生产车间B'))!;
    expect(opportunity).toBeDefined();
    expect(opportunity.targetScenario).toBeUndefined();
    expect(analysis.allocationReviewThemeIds?.some(id => analysis.themes.find(t => t.id === id)?.metric === '电力')).toBe(true);
    expect(analysis.optimizationOpportunities?.every(item => !analysis.allocationReviewThemeIds?.includes(item.themeId))).toBe(true);
    const reply = await service.answerIntelligently(response.analysisId, balanceOpportunityQuestion(opportunity));
    expect(reply.mode).toBe('local');
    expect(reply.answer).toContain('生产车间B');
    expect(reply.answer).toContain(opportunity.evaluation);
    expect(reply.answer).toContain('环比');
    expect(reply.answer).not.toContain('来源记录');
    expect(reply.sources?.map(source => source.label)).toEqual(expect.arrayContaining([
      expect.stringContaining('生产车间B · 能源消费与运营台账 · 2026年6月较2026年5月'),
    ]));
    expect(analysis.optimizationOpportunities?.some(item => item.title.includes('动力中心'))).toBe(false);
    expect(response.diagnosis.highlights.some(item => item.object === '动力中心'
      && item.reportFindings?.some(finding => finding.title === '蒸汽消费偏高'))).toBe(true);
  });
  it('口径缺口只阻断受影响的单元', () => {
    const bad = unit('受阻');
    bad.blockers = [{metricId:'specific',reason:'缺基期分母'}];
    const {primary,diagnosis} = analyze(bad,unit('可比'));
    expect(primary.objectId).toBe('可比');
    expect(diagnosis.highlights[0].objectId).toBe('受阻');
  });
  it('同类比较及并列选择可重复，与对象顺序无关', () => {
    const a=unit('A',110), b=unit('B'), c=unit('C',110);
    expect(analyze(a,b,c).analysis).toEqual(analyze(c,b,a).analysis);
    expect(analyze(c,b,a).primary.objectId).toBe('A');
  });
  it('上月边界变更时使用可比上年同月，保留原边界发现', () => {
    const o=unit('车间');
    o.intensity!.months[0].basisVersion='old';
    o.intensity!.months[1].basisVersion='current';
    o.intensity!.annualBaseline={throughMonth:2,months:[{month:2,energy:90,output:100,basisVersion:'current'}],sourceIds:['baseline']};
    const { primary, diagnosis }=analyze(o);
    expect(primary.basis).toBe('prior-year');
    expect(primary.decomposition?.net).toBe(16);
    expect(primary.energyChanges).toBeUndefined();
    expect(primary.sourceIds).toContain('baseline');
    expect(diagnosis.highlights[0].reportFindings?.[0].category).toBe('boundary');
  });
  it('不同单位同层竞争时，放大实物量不改变选题', () => {
    const a = unit('A');
    const b = unit('B');
    delete b.intensity;
    b.consumption = [{ energyTypeId: 'water', name: '水', unit: 'm³', sourceIds: ['meter'],
      months: [1,2].map(month => ({ month, closed: true, physicalAmount: 1000 + month,
        standardCoalAmount: null, deviation: null })) }];
    expect(analyze(b,a).primary.objectId).toBe('A');
    b.consumption[0].months[1].physicalAmount = 1000000;
    expect(analyze(a,b).primary.objectId).toBe('A');
  });
});

function archived(name: string) {
  return JSON.parse(readFileSync(resolve('outputs/20261125-balance-release',name+'.json'),'utf8'));
}
describe('冻结输入经服务入口复验', () => {
  it.each([
    ['六月',1,3,'decomposition'],['年度',2,2,'decomposition'],['多项发现',4,0,'benchmark'],
    ['无异常',0,0,'consumption'],['强度',1,0,'decomposition'],['局部不足',1,0,'consumption'],['数据不足',0,0,undefined],
  ] as const)('%s', async (scene,count,observations,kind) => {
    const snapshot=archived(scene+'-输入').snapshot;
    const service=new BalanceAiService();
    const {analysisId,diagnosis}=service.diagnose({...snapshot,attachmentIds:[]});
    expect(diagnosis.findingCount).toBe(count);
    expect(diagnosis.observations).toHaveLength(observations);
    const analysis=diagnosis.analysis!;
    if (scene === '数据不足') expect(analysis.optimizationOpportunities).toEqual([]);
    const primary=analysis.themes.find(t=>t.id===analysis.primaryThemeId);
    expect(primary?.kind).toBe(kind);
    if (['六月','年度','多项发现'].includes(scene)) {
      const old=archived(scene+'-验收2').result.diagnosis as typeof diagnosis;
      const ids=(d:typeof diagnosis)=>d.highlights.map(h=>[h.objectId,h.reportFindings?.map(f=>[f.findingId,f.level,f.priority])]);
      expect(ids(diagnosis)).toEqual(ids(old));
      expect(diagnosis.primaryFindingId).toEqual(old.primaryFindingId);
      expect(diagnosis.observations?.map(o=>o.finding.findingId)).toEqual(old.observations?.filter(o => scene !== '年度' || o.finding.category !== 'allocation').map(o=>o.finding.findingId));
      expect(old.analysis).toBeUndefined();
    }
    if (scene==='六月') {
      expect(primary?.object).toBe('生产车间B');
      expect(primary?.basis).toBe('previous-month');
      expect(primary?.primaryChart).toBe('bars');
      expect(primary?.energyChanges?.find(e=>e.name==='电力')?.current).toBe(3188980);
      expect(primary?.bars?.rows.map(r=>r.value.toFixed(2))).toEqual(['-31.52','36.37','4.85']);
      expect(primary?.findingIds).toEqual([]);
      expect(primary?.observationIds).toEqual([]);
      expect(analysis.themes.some(theme => theme.basis === 'prior-year' && theme.observationIds.length > 0)).toBe(true);
      expect(analysis.opportunityThemeIds).toContain(primary?.id);
    }
    await service.runDiagnosis(analysisId);
    expect(service.readDiagnosis(analysisId,0).result.diagnosis.analysis).toEqual(analysis);
    expect(service.readDiagnosis(analysisId).result.revision).toBe(0);
  });
});
