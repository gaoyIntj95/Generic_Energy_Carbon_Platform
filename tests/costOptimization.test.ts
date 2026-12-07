// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { answerCost, diagnoseCost } from '../server/balance-ai/costDiagnosis';
import { costContribution, costOpportunities, costOverallJudgement, costRowJudgement, costStrategyQuestion } from '../src/modules/energy-efficiency/costOptimization';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';
import { buildAgentTools } from '../server/balance-ai/agentTools';

const snapshot = (): CostSnapshot => ({
  scope: '测试企业', period: '2026年10月', baseline: '2026年9月', currentStatus: 'closed', baselineStatus: 'closed', allocationGaps: [],
  reportEvidence: { production: { comparable: true, basis: "两期同产品同单位" } },
  production: { current: 120, previous: 100, unit: 't', sourceIds: ['production'] },
  rows: [
    { name: '电力', unit: 'kWh', current: { cost: 120, quantity: 1150 }, previous: { cost: 100, quantity: 1000 } },
    { name: '原煤', unit: 't', current: { cost: 70, quantity: 140 }, previous: { cost: 50, quantity: 100 } },
    { name: '蒸汽', unit: 't', current: { cost: 5, quantity: 50 }, previous: { cost: 15, quantity: 150 } },
  ],
});

describe('成本归因、优化机会与收益边界', () => {
  it('正向贡献以正增支合计作分母，减支与净变化分别保留', () => {
    const diagnosis = diagnoseCost(snapshot());
    const contribution = costContribution(diagnosis);
    expect(contribution.increase).toBe(40);
    expect(contribution.decrease).toBe(10);
    expect(contribution.net).toBe(30);
    expect(contribution.increases.map((row) => row.value / contribution.increase)).toEqual([.5, .5]);
    for (const row of diagnosis.rows) {
      expect(row.volumeEffect! + row.averageEffect! + row.unexplained!).toBeCloseTo(row.change!);
      expect(row.productionEffect!.scale + row.productionEffect!.intensity).toBeCloseTo(row.volumeEffect!);
    }
  });

  it('正常生产扩张不认定浪费，强度上升生成有条件的效率优化，排序不依赖增支额', () => {
    const diagnosis = diagnoseCost(snapshot());
    const opportunities = costOpportunities(diagnosis);
    expect(costRowJudgement(diagnosis.rows.find((row) => row.name === '电力')!, diagnosis)).toContain('暂不能据此认定能源浪费');
    expect(opportunities.map((item) => item.title)).toEqual(['原煤利用效率优化', '电力计费策略优化']);
    expect(opportunities.map((item) => item.priority)).toEqual(['优先评估', '条件性机会']);
    expect(opportunities.every((item) => item.benefit === null && item.status === '潜在优化方向')).toBe(true);
    expect(costOverallJudgement(diagnosis).title).toContain('优先关注原煤利用效率');
    const response = answerCost(snapshot(), diagnosis, '预计能够节省多少钱？', []);
    expect(response).toContain('待评估');
    expect(response).toContain('可比基线');
    expect(response).toContain('不能把费用增量');
  });

  it('归集缺口保留企业候选方向，阻断设备和单元的收益推断', () => {
    const input = { ...snapshot(), allocationIssues: [{ energy: '原煤', object: '二级单元', parent: '一级单元' }] };
    const diagnosis = diagnoseCost(input);
    const opportunity = costOpportunities(diagnosis)[0];
    expect(opportunity.title).toBe('原煤利用效率优化');
    expect(opportunity.constraint).toContain('单元分摊及收益测算暂缓');
    expect(diagnosis.strategies.some((item) => item.object === '企业原煤')).toBe(false);
  });

  it('专项问题带入范围和期间，答复从同轮台账说明措施条件与限制', () => {
    const input = snapshot(); const diagnosis = diagnoseCost(input); const opportunity = costOpportunities(diagnosis)[0];
    const question = costStrategyQuestion(opportunity, diagnosis, input.period, input.scope);
    expect(question).toContain('测试企业（企业费用）');
    expect(question).toContain('2026年9月');
    expect(question).toContain('如何验证节费效果');
    const answer = answerCost(input, diagnosis, question, []);
    expect(answer).toContain('原煤利用效率优化');
    expect(answer).toContain('煤质、热值及供热运行数据');
    expect(answer).toContain('潜在降本收益待评估');
    expect(answer).toContain('关联费用变化不是可节省金额');
    const tools = buildAgentTools({ kind: 'cost', snapshot: input, diagnosis }, question);
    const evidence = tools.find((tool) => tool.name === 'read_cost_strategies')!.run({}) as { opportunities: unknown[]; benefitStatus: string };
    expect(evidence.opportunities).toHaveLength(2);
    expect(evidence.benefitStatus).toContain('收益待评估');
  });

  it('未来期间只展示有依据的待验证方向，未结束、缺失与年度数据按各自条件处理', () => {
    const input = snapshot();
    const futureInput = { ...input, currentStatus: 'future' as const };
    const future = diagnoseCost(futureInput);
    const candidates = costOpportunities(future);
    expect(candidates.map((item) => item.title)).toEqual(['电力计费策略优化']);
    expect(candidates.every((item) => item.status === '待验证方向' && item.benefit === null)).toBe(true);
    expect(future.rows.every(row => row.productionEffect === null)).toBe(true);
    expect(costOverallJudgement(future).title).toContain('本期尚未开始');
    const answer = answerCost(futureInput, future, '哪些成本可以优化？', []);
    expect(answer).toContain('本期尚未开始');
    expect(answer).toContain('电力计费策略优化（待验证方向）');
    expect(answerCost(futureInput, future, '预计能省多少钱？', [])).toContain('收益待评估');
    const question = costStrategyQuestion(candidates[0], future, futureInput.period, futureInput.scope);
    expect(answerCost(futureInput, future, question, [])).toContain('期间结束后，需用完整实绩复核');
    const open = diagnoseCost({ ...input, currentStatus: 'open' });
    expect(costOverallJudgement(open).warning).toContain('不是完整周期实绩');
    expect(costOpportunities(open)[0].constraint).toContain('阶段性');
    const incomplete = diagnoseCost({ ...input, rows: input.rows.map((row, index) => index ? row : { ...row, previous: null }) });
    expect(incomplete.change).toBeNull();
    expect(costOverallJudgement(incomplete).title).toContain('暂不判断整体驱动因素');
    const noQuantity = diagnoseCost({ ...futureInput, rows: input.rows.map((row) => ({ ...row, current: { ...row.current, quantity: null } })) });
    expect(costOpportunities(noQuantity)).toHaveLength(0);
    expect(noQuantity.attribution.residual).toBe(30);
    const annual = diagnoseCost({ ...input, period: '2026年度', baseline: null, rows: input.rows.map((row) => ({ ...row, previous: null })) });
    expect(costOpportunities(annual)).toHaveLength(0);
    expect(costOverallJudgement(annual).title).toContain('补齐可比期间');
  });

  it('零值、全减支、无数据不产生虚构增支或收益', () => {
    const input = snapshot();
    const zero = diagnoseCost({ ...input, rows: [{ ...input.rows[0], current: { cost: 0, quantity: 0 }, previous: { cost: 0, quantity: 0 } }] });
    expect(zero.currentTotal).toBe(0); expect(zero.rate).toBeNull();
    expect(costContribution(zero).increases).toHaveLength(0); expect(costOpportunities(zero)).toHaveLength(0);
    const reduced = diagnoseCost({ ...input, rows: [input.rows[2]] });
    expect(costContribution(reduced).increase).toBe(0); expect(costContribution(reduced).net).toBe(-10);
    const empty = diagnoseCost({ ...input, rows: [] });
    expect(empty.currentTotal).toBeNull(); expect(costOpportunities(empty)).toHaveLength(0);
  });
});
