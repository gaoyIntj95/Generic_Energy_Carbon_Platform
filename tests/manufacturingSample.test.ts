import { expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBalanceAiFacts } from '../src/pages/newPrototype/balanceAiFacts';
import { buildBalanceAiObjects } from '../src/pages/newPrototype/balanceAiWorkflow';
import { buildFlowAnalysisDataset } from '../src/mocks/energyFlowSelector';
import { getLatestReportedMonth } from '../src/mocks/energyAnalysisPeriod';
import { listV11EnergyRecords, listV11EnergyCosts, listV11ConversionOutputs } from '../src/mocks/dataManagementV11Store';
import { listBudgetTargets } from '../src/mocks/platformMockStore';
import { BalanceAiService } from '../server/balance-ai/service';

vi.hoisted(() => vi.stubEnv('VITE_MANUFACTURING_SAMPLE','1'));
const total = (v: number[]) => v.reduce((s,n)=>s+n,0);

it('独立样本台账、价格、预算及锅炉供用逐月闭合', () => {
  expect(getLatestReportedMonth(2026)).toBe(10);
  const records = listV11EnergyRecords();
  expect(records.every(r=>r.energyRecordId.startsWith('sample-'))).toBe(true);
  for (const c of listV11EnergyCosts()) {
    const purchase = records.find(r=>r.year===c.year && !r.energyUnitId && r.energyTypeId===c.energyTypeId)!;
    purchase.monthlyAmounts.forEach((v,i)=>expect(c.monthlyCosts[i]*10000).toBeCloseTo(v*(c.energyTypeId.endsWith('electricity') ? 0.76 : 3.25)));
  }
  for (const b of listBudgetTargets()) expect(b.targetValue).toBe(total(b.monthlyTargetValues!));
  for (const c of listV11ConversionOutputs()) {
    const steam = records.find(r=>r.year===c.year && r.scopeLevel==='一级用能单元' && r.energyTypeId===c.outputEnergyTypeId)!;
    expect(c.monthlyInternalAmounts).toEqual(steam.monthlyAmounts);
    expect(c.outputAmount).toBe(c.externalAmount+c.lossAmount!+total(steam.monthlyAmounts));
    expect(c.monthlyInputAmounts).toEqual(records.find(r=>r.energyRecordId===c.inputEnergyRecordId)?.monthlyAmounts);
    const count = c.year === 2025 ? 12 : 10;
    const annualFlow = buildFlowAnalysisDataset({year:c.year,grain:'year',month:12},'level1');
    const cumulative = new Map<string,number>();
    for (let month=1; month<=count; month++) {
      const flow = buildFlowAnalysisDataset({year:c.year,grain:'month',month},'level1');
      for (const row of flow.levelOneBalanceRows) {
        const expectedGap = row.energyTypeName==='电力' && c.year===2026 && month>=7 && month<=9 ? (month-6)*170000 : 0;
        expect(row.unallocatedAmount-row.overAllocatedAmount).toBeCloseTo(expectedGap,6);
        cumulative.set(row.energyTypeId,(cumulative.get(row.energyTypeId) ?? 0)+row.distributionAmount);
      }
    }
    for (const row of annualFlow.levelOneBalanceRows)
      expect(row.distributionAmount).toBeCloseTo(cumulative.get(row.energyTypeId) ?? 0,6);
  }
});

it('从数据管理 Store、能流与能效选择器生成同版本场景', () => {
  const service = new BalanceAiService();
  for (const [year,month] of [[2025,12],...[2,3,5,6,8,9,10,12].map(month=>[2026,month])]) {
    const period = {year, month, grain:month===12 ? 'year' as const : 'month' as const};
    const flow = buildFlowAnalysisDataset(period,'level1');
    const objects = buildBalanceAiObjects(year,period.grain,month);
    const facts = buildBalanceAiFacts(period, flow, objects, new Date('2026-11-01T12:00:00+08:00'));
    const {analysisId,diagnosis} = service.diagnose({facts,attachmentIds:[],issues:[],period:year+'年'+(month===12?'度':month+'月'),cutoff:'2026-10-31',organization:'制造企业演示样本'});
    const analysis = diagnosis.analysis!;
    const primary = analysis.themes.find(t=>t.id===analysis.primaryThemeId)!;
    expect(primary).toBeDefined();
    if (year===2026 && month===10) expect(diagnosis.findingCount).toBe(0);
    if (year===2026 && month===6) expect(diagnosis.highlights.flatMap(h=>h.reportFindings)).toContainEqual(expect.objectContaining({category:'benchmark'}));
    if (year===2026 && month===12) expect(diagnosis.annualComparison?.throughMonth).toBe(10);
    const topics = analysis.themes.filter(t=>analysis.topicIds.includes(t.id));
    const efficiencyKeys = topics.filter(t=>t.comparison || t.kind==='benchmark').map(t=>JSON.stringify([t.objectId,t.metricId,t.unit]));
    expect(new Set(efficiencyKeys).size).toBe(efficiencyKeys.length);
    for (const evidence of Object.values(analysis.topicEvidenceThemeIds ?? {}).flat())
      expect(analysis.themes.some(t=>t.id===evidence)).toBe(true);
    for (const t of analysis.themes) {
      if (t.decomposition) expect(t.decomposition.scale+t.decomposition.intensity).toBeCloseTo(t.decomposition.net,8);
      if (t.energyChanges) expect(total(t.energyChanges.map(e=>e.standardCoalChange))).toBeCloseTo(t.decomposition!.net,5);
    }
    const version = service.readDiagnosis(analysisId,0);
    expect(version.result.diagnosis.analysis).toEqual(analysis);
    if (process.env.EXPORT_MANUFACTURING === '1') {
      const dir = 'outputs/能效助手-第四阶段A加';
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir, (month===12?(year===2025?'2025年度':'年度'):month+'月')+'-基础版.json'),JSON.stringify(version,null,2));
      console.info(month,primary.conclusion,primary.kind,diagnosis.findingCount,diagnosis.observations?.length,
        analysis.topicIds.length,analysis.opportunityThemeIds.length);
    }
  }
},60000);
