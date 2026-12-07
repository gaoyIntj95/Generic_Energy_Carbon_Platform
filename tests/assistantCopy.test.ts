// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildHighlights } from '../server/balance-ai/diagnosis.ts';
import { diagnoseCost } from '../server/balance-ai/costDiagnosis.ts';
import { answerBudget, diagnoseBudget } from '../server/balance-ai/budgetDiagnosis.ts';
import type { BalanceFacts, BalanceIssue } from '../src/modules/energy-efficiency/balanceAiContract';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';
import type { BudgetInput } from '../src/modules/energy-efficiency/budgetAnalysis';

describe('三个助手中文表达', () => {
  it('能效诊断把变化关系写成完整句子，并保留原因待核实边界', () => {
    const facts: BalanceFacts = {
      period: { year: 2026, grain: 'month', month: 6 }, allocations: [],
      objects: [{ id: 'unit', name: '生产车间B', parent: '全企业', kind: '车间', evidence: [], gaps: [], consumption: [],
        intensity: { name: '单位产品综合能耗', unit: 'tce/t', denominatorName: '产量', productBased: true, sourceIds: [],
          months: [{ month: 5, output: 8000, energy: 420 }, { month: 6, output: 7400, energy: 425 }] } }],
    };
    const issue: BalanceIssue = { objectId: 'unit', object: '生产车间B', issue: '能效偏离', evidence: '指标偏离', action: '核对运行记录', status: '待核查', codes: ['BENCHMARK_DEVIATION'] };
    const finding = buildHighlights([issue], facts)[0];
    expect(finding.summary).toContain('的产量变化为');
    expect(finding.limitation).toContain('仍需运行数据验证');
  });

  it('成本归因和问答使用自然句式，明确暂时无法解释的金额', () => {
    const snapshot: CostSnapshot = { scope: '全企业', period: '2026年6月', baseline: '2026年5月', allocationGaps: [], rows: [
      { name: '电力', unit: 'kWh', current: { cost: 120, quantity: 1500000 }, previous: { cost: 100, quantity: 1400000 } },
    ] };
    const diagnosis = diagnoseCost(snapshot);
    expect(diagnosis.coverage).toContain('本期与2026年5月共有');
    expect(diagnosis.coverage).not.toContain('可比费用中');
  });

  it('预算问答区分预算剩余额度上限和经营控制目标', () => {
    const input: BudgetInput = { kind: 'energy', year: 2026, scope: '全企业', target: { value: 120600, version: 1 }, closedMonths: 10,
      actual: [7000, 7100, 7200, 7300, 7400, 7500, 7600, 7700, 7800, 7900, null, null],
      previous: [6800, 6900, 7000, 7100, 7200, 7300, 7400, 7500, 7600, 7700, 7800, 7900], comparable: true, excluded: [], energySeries: [], previousEnergySeries: [] };
    const diagnosis = diagnoseBudget(input);
    const answer = answerBudget({ current: input, units: [] }, diagnosis, '剩余月份每月能用多少？', []);
    expect(answer).toContain('数学上限，不是建议的月度用能目标');
    expect(answer).toContain('经营控制目标仍需结合');
  });
});
