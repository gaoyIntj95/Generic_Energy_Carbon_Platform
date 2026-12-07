// @vitest-environment node
import { expect, it } from 'vitest';
import { BalanceAiService } from '../server/balance-ai/service';
import type { BudgetSnapshot } from '../src/modules/energy-efficiency/budgetAnalysis';

const snapshot: BudgetSnapshot = { current: { kind: 'carbon', year: 2026, scope: '工程测试', closedMonths: 11,
  target: { value: 100, version: 1 }, annual: null, unavailable: '', monthly: {
    actual: Array(12).fill(100), previous: Array(12).fill(100), source: '工程活动', historySource: '同范围历史',
    coverage: 'energy-related', omissions: ['未覆盖来源'],
    annualSupplement: [{ name: '固定过程排放', value: 120, reference: '工程测试依据' }],
  } }, units: [] };

it('共同原计划和调整计划沿用碳规则计算，固定排放不随产量同比变化，基准保持不变', async () => {
  const service = new BalanceAiService();
  try {
    const round = service.diagnoseBudget(snapshot);
    const before = structuredClone(round.diagnosis.budget);
    const result = await service.simulateBudgetRequest(round.analysisId, 'production', [110], '工程测试计划',
      { intensity: 0.2, productionUnit: 't' }, [100]);
    const scenario = result.scenarios[0];
    expect(scenario.months[0].forecast).toBe(32);
    expect(scenario.reference?.months).toEqual([30]);
    expect(scenario.delta).toBe(2);
    expect(service.readBudgetVersion(round.analysisId).diagnosis.budget).toEqual(before);
    expect(before.gap).toBeNull();
    await expect(service.simulateBudgetRequest(round.analysisId, 'production', [0], '失败计划',
      { intensity: 0.2, productionUnit: 't' }, [100])).rejects.toThrow('停产');
    expect(service.readBudgetVersion(round.analysisId).diagnosis.scenarios).toEqual(result.scenarios);
  } finally { service.close(); }
});

it('没有碳强度不计算生产排放，措施只使用独立核定减排量', async () => {
  const service = new BalanceAiService();
  try {
    const round = service.diagnoseBudget(snapshot);
    await expect(service.simulateBudgetRequest(round.analysisId, 'production', [110], '工程测试计划', undefined, [100])).rejects.toThrow('碳排放情景参数');
    expect(service.readBudgetVersion(round.analysisId).diagnosis.scenarios).toEqual([]);
    const result = await service.simulateBudgetRequest(round.analysisId, 'savings', [10], '独立核定减排工程假设', undefined, undefined);
    expect(result.scenarios[0].delta).toBe(-10);
    expect(result.scenarios[0].carbon?.inputUnit).toBe('tCO₂e');
  } finally { service.close(); }
});
