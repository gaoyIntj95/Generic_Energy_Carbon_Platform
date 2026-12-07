// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import { budgetJudgmentEvidence, generateBudgetJudgment } from '../server/balance-ai/budgetJudgment';
import { budgetPageFindings } from '../src/modules/energy-efficiency/budgetReview';
import type { BudgetInput } from '../src/modules/energy-efficiency/budgetAnalysis';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';

const baseline = { kind: 'baseline', pending: false } as const;
const months = (value: number) => Array<number>(12).fill(value);
// Engineering samples. Output and intensity plans refer to a particular approved budget version.
function energy(target: number): Extract<BudgetInput, { kind: 'energy' }> {
  return { kind: 'energy', year: 2026, scope: '工程样本', scopeId: 'sample', target: { value: target, version: 2 },
    closedMonths: 6, actual: months(100), previous: months(100), comparable: true, excluded: [],
    monthlyTargetValues: [...months(100).slice(0, 6), ...months((target - 600) / 6).slice(0, 6)],
    energySeries: [], previousEnergySeries: [] };
}
function planned() {
  const input = energy(1200);
  input.actual = months(110);
  input.production = { unit: 't', products: 1, basis: '产品甲', actual: months(105), previous: months(200),
    plan: { year: 2026, scopeId: 'sample', targetVersion: 2, unit: 't', basis: '产品甲', reference: '工程样本预算底稿 v2',
      output: months(100), intensity: months(0.9) } };
  return input;
}
const evidence = (input: BudgetInput) => budgetJudgmentEvidence(diagnoseBudget(input), baseline);
const signal = () => new AbortController().signal;
const explanation = '先核对追加订单对应的交付月份，再把已确认订单与该月用能记录对照。若订单尚未确认，保留原预算并分别复核需求。';

describe('预算研判阶段四 · 离线规则及契约', () => {
  it('S01 企业演示快照使用有效方法，工程样本还原目标较上年变化', () => {
    const real = buildBudgetInput('energy', 2026, '全企业', null, new Date('2026-12-04T09:00:00+08:00'));
    const d = diagnoseBudget(real);
    const { data, tasks, existing } = budgetJudgmentEvidence(d, baseline);
    expect(data.facts.METHOD).toContain('规则预测');
    expect(data.facts.METHOD).not.toContain('Chronos');
    expect(tasks.target).toBeDefined();
    expect(tasks.target.scenario).toBeUndefined();
    expect(existing).toContain(budgetPageFindings(d, []).risks[0].title);
    expect(evidence(energy(1800)).tasks.target.title).toContain('增加50.0%');
  });
  it('S02 预计缺口相对剩余需求计算，已发生超额单独说明', () => {
    expect(evidence(energy(1080)).tasks.remaining.title).toContain('120 tce（20.0%）');
    expect(evidence(energy(500)).tasks.remaining.title).toContain('仍超预算 100 tce');
  });
  it('S03 临界增量以剩余预测为分母，年度区间须有同年度同单位依据', () => {
    const input = energy(1240);
    expect(evidence(input).tasks.remaining.title).toContain('6.7%');
    const model = { model: '工程模型', yearEnd: 1200, runId: 'offline', method: '离线区间样本',
      annualInterval: { year: 2026, unit: 'tce', aggregation: '工程年度分位数', p10: 1100, p50: 1200, p90: 1300 } };
    expect(budgetJudgmentEvidence(diagnoseBudget(input, [], model), baseline).tasks.uncertainty.title).toContain('区间内');
    model.annualInterval.year--;
    expect(budgetJudgmentEvidence(diagnoseBudget(input, [], model), baseline).tasks.uncertainty).toBeUndefined();
  });
  it('S04 同预算版本分月分解，保留未分解差额并与同期预算偏差对账', () => {
    const d = diagnoseBudget(planned());
    const p = d.planComparison!;
    expect(p).toMatchObject({ plannedOutput: 600, output: 630, scaleEffect: 27, intensityEffect: 93, residual: -60 });
    expect(p.scaleEffect + p.intensityEffect + p.residual).toBe(d.budget.periodVariance);
    expect(budgetJudgmentEvidence(d, baseline).tasks.variance.title).toContain('单位产量用能变化');
  });
  it('S05 缺计划或对象、版本、年度、单位、期间不符时不使用上年产量代替', () => {
    const input = planned();
    const plan = input.production!.plan!;
    for (const patch of [{ scopeId: 'other' }, { year: 2025 }, { targetVersion: 1 }, { unit: '件' },
      { basis: '其他产品' }, { reference: '' }, { output: [null, ...months(100).slice(1)] }]) {
      input.production!.plan = { ...plan, ...patch };
      expect(diagnoseBudget(input).planComparison).toBeUndefined();
    }
    delete input.production!.plan;
    expect(evidence(input).limits.join('')).toContain('无法分解同期预算偏差');
  });
  it('S06 停产月的已用能计入未分解差额，按绝对影响排序并保留抵消方向', () => {
    const input = planned();
    input.production!.actual[0] = 0;
    const d = diagnoseBudget(input);
    const p = d.planComparison!;
    expect(p.residual).toBe(50);
    expect(p.scaleEffect + p.intensityEffect + p.residual).toBe(60);
    expect(evidence(input).data.facts.PLAN_EFFECTS).toContain('-67.5');
  });
  it('S07 碳估算受限，正式差额为空且无措施入口', async () => {
    const carbon = buildBudgetInput('carbon', 2026, '全企业', null, new Date('2026-12-04T09:00:00+08:00'), true);
    const d = diagnoseBudget(carbon);
    expect(d.budget.gap).toBeNull();
    const model = { writeReport: vi.fn().mockResolvedValue('{"boundary":null}') };
    expect(await generateBudgetJudgment(d, baseline, [], model, signal())).toMatchObject({ state: 'limited', items: [{ origin: 'rule' }] });
    expect(budgetJudgmentEvidence(d, baseline).tasks.boundary.scenario).toBeUndefined();
  });
  it('S08 正常执行可以零条，空任务无需调用模型', async () => {
    const model = { writeReport: vi.fn() };
    const result = await generateBudgetJudgment(diagnoseBudget(energy(1320)), baseline, [], model, signal());
    expect(result).toMatchObject({ state: 'no-increment', items: [] });
    expect(model.writeReport).not.toHaveBeenCalled();
  });
  it('S09 缺月时保留已录记录，不生成剩余预算、调整幅度或试算', () => {
    const input = energy(1200);
    input.actual[2] = null;
    const row = evidence(input);
    expect(row.tasks.remaining).toBeUndefined();
    expect(row.data.facts.METHOD).toBeUndefined();
    expect(row.tasks.coverage.scenario).toBeUndefined();
    expect(row.data.facts.RECORDED).toContain('500 tce');
  });
  it('S10 单项失败只重试该项，其他项保留；全部失败时返回错误', async () => {
    const d = diagnoseBudget(energy(1800));
    const bad = { evidenceIds: ['REMAINING_LIMIT', 'METHOD'], analysis: '已实现节能百分之九十，核查预算后即可动用。' };
    const model = { writeReport: vi.fn().mockResolvedValueOnce('{"read":["target","remaining"]}')
      .mockResolvedValueOnce(JSON.stringify({ target: { evidenceIds: ['TARGET_HISTORY', 'BASELINE'], analysis: explanation }, remaining: bad }))
      .mockResolvedValueOnce(JSON.stringify({ remaining: bad })) };
    const result = await generateBudgetJudgment(d, baseline, [], model, signal());
    expect(result).toMatchObject({ state: 'accepted', rejected: 1 });
    expect(result.items.flatMap(item => item.supplement || (item.origin === 'ai' ? item.analysis : []))).toEqual([explanation]);
    expect(Object.keys(model.writeReport.mock.calls[2][1].tasks)).toEqual(['remaining']);
    expect(model.writeReport.mock.calls[2][1].facts.TARGET_HISTORY).toBeUndefined();
    const broken = { writeReport: vi.fn().mockRejectedValue(new Error('离线模拟服务失败')) };
    expect((await generateBudgetJudgment(d, baseline, [], broken, signal())).aiFailure).toContain('服务失败');
    const invalid = { writeReport: vi.fn().mockResolvedValueOnce('{"read":["remaining"]}').mockResolvedValue(JSON.stringify({ remaining: bad })) };
    expect((await generateBudgetJudgment(d, baseline, [], invalid, signal())).aiFailure).toContain('未通过校验');
  });
  it('拦截重复行动、无计划归因、杜撰数字及缺证时推荐试算', async () => {
    const input = planned();
    delete input.production!.plan;
    const d = diagnoseBudget(input);
    const data = budgetJudgmentEvidence(d, baseline);
    for (const analysis of [data.existing.find(text => text.length >= 24)!,
      '核对月度台账后可以确认，本期预算差额源于产量下降。请相应减少剩余月份预算。',
      '本轮月度预算偏差为六十吨。先核对排产计划和同期的台账。',
      '建议立即试算新增产能带来的节能效果，并核对生产和能源计量数据。']) {
      const model = { writeReport: vi.fn().mockResolvedValueOnce('{"read":["months"]}')
        .mockResolvedValue(JSON.stringify({ months: { analysis, evidenceIds: ['PERIOD', 'MONTH_SHARE'] } })) };
      const result = await generateBudgetJudgment(d, baseline, [], model, signal());
      expect(result.aiFailure).toContain('校验');
      expect(result.items.every(item => item.origin === 'rule' && !item.supplement)).toBe(true);
    }
  });
  it('提交后的排产假设单独标注，基准研判不采纳另一情景', () => {
    const d = diagnoseBudget(energy(1200));
    d.scenarios.push({ kind: 'production', source: '离线假设', months: [{ month: 7, input: 200, forecast: 220 }],
      delta: 120, gap: 120, yearEnd: 1320 });
    expect(budgetJudgmentEvidence(d, baseline).tasks.production).toBeUndefined();
    expect(budgetJudgmentEvidence(d, { kind: 'production', pending: false }).tasks.production.title).toContain('120 tce');
  });
});
