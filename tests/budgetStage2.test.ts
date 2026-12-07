// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { answerBudget, diagnoseBudget, calculateBudgetScenario } from '../server/balance-ai/budgetDiagnosis';
import { generateBudgetReportNarrative, validateBudgetInterpretation } from '../server/balance-ai/budgetReport';
import { adoptBudgetCheck, buildBudgetProfessionalContext } from '../server/balance-ai/budgetProfessional';
import { budgetInsightContext, generateBudgetInsightNarrative, validateBudgetInsight } from '../server/balance-ai/budgetInsights';
import { BalanceAiService } from '../server/balance-ai/service';
import { DeepSeekAgent } from '../server/balance-ai/deepseek';
import { budgetForecastEvidence, calculateBudget, type BudgetInput } from '../src/modules/energy-efficiency/budgetAnalysis';

function energy(): Extract<BudgetInput, { kind: 'energy' }> {
  return { kind: 'energy', scope: '全企业', year: 2026, closedMonths: 6, target: { value: 1200, version: 1 },
    actual: Array(12).fill(90), previous: Array(12).fill(100), monthlyTargetValues: Array(12).fill(100),
    comparable: true, excluded: [], energySeries: [{ id: 'e', name: '电力', months: Array(12).fill(90) }],
    previousEnergySeries: [{ id: 'e', name: '电力', months: Array(12).fill(100) }],
    production: { unit: 't', products: 1, actual: Array(12).fill(110), previous: Array(12).fill(100) } };
}

describe('预算阶段2场景', () => {
  it('碳预算受限研判在配置模型后实际调用AI并保留证据引用', async () => {
    const analysis = '建议先将预算底稿列明的排放来源与当前能源台账逐项对照。若边界不同，应先分清新增来源与缺报来源，再决定需要补充哪些核算记录。';
    const writeReport = vi.spyOn(DeepSeekAgent.prototype, 'writeReport')
      .mockResolvedValueOnce(JSON.stringify({ read: ['boundary'] }))
      .mockResolvedValue(JSON.stringify({ boundary: { evidenceIds: ['CARBON_LIMIT', 'ACTIVITY'], analysis } }));
    const service = new BalanceAiService({ apiKey: 'test', model: 'test' });
    try {
      const round = service.diagnoseBudget({ current: { ...energy(), kind: 'carbon', annual: null, unavailable: '', monthly: {
        actual: Array(12).fill(120), previous: Array(12).fill(100), source: '能源活动', historySource: '同边界历史',
        omissions: ['未覆盖工艺'], coverage: 'energy-related',
      } }, units: [] });
      const reply = await service.opening(round.analysisId);
      expect(writeReport).toHaveBeenCalledTimes(2);
      expect(reply.mode).toBe('deepseek');
      expect(reply.answer).toContain(analysis);
      expect(reply.sources?.map(source => source.id)).toEqual(expect.arrayContaining(['ACTIVITY', 'CARBON_LIMIT']));
      expect(round.diagnosis.budget.gap).toBeNull();
    } finally { service.close(); writeReport.mockRestore(); }
  });
  it('预测来源与本轮结果匹配，仅展示同年度同单位且有聚合依据的有效区间', () => {
    const diagnosis = diagnoseBudget(energy());
    expect(budgetForecastEvidence(diagnosis)).toMatchObject({ label: '规则预测', interval: undefined });
    const annualInterval = { year: 2026, unit: 'tce', aggregation: '测试年度服务', p10: 980, p50: 1080, p90: 1180 };
    const model = { model: '测试模型', runId: 'test-run', yearEnd: 1080, method: '测试条件预测', annualInterval };
    expect(budgetForecastEvidence({ ...diagnosis, modelForecast: model })?.interval).toEqual(annualInterval);
    for (const patch of [{ p90: 900 }, { p50: NaN }, { unit: 'kg' }, { aggregation: '' }, { year: 2025 }]) {
      expect(budgetForecastEvidence({ ...diagnosis, modelForecast: { ...model, annualInterval: { ...annualInterval, ...patch } } })?.interval).toBeUndefined();
    }
    expect(budgetForecastEvidence({ ...diagnosis, modelForecast: { ...model, yearEnd: 1200 } })).toBeUndefined();
  });
  it('B01、B02 当前正常，后续集中排产可改变年末判断', () => {
    const diagnosis = diagnoseBudget(energy());
    expect(diagnosis.budget).toMatchObject({ used: 540, cumulativeBudget: 600, forecast: 1080, balance: 660 });
    const plan = calculateBudgetScenario(diagnosis, 'production', [100, 100, 100, 100, 100, 600], '已提供的分月排产');
    expect(plan.gap).toBeGreaterThan(0);
    expect(diagnosis.budget.gap).toBe(-120);
  });
  it('B03、B06 不均匀分配改变同期判断，可比产量只解释同比变化', () => {
    const input = energy();
    input.monthlyTargetValues = [...Array(6).fill(80), ...Array(6).fill(120)];
    const diagnosis = diagnoseBudget(input);
    expect(diagnosis.budget).toMatchObject({ periodVariance: 60, periodExecutionRate: 112.5, forecast: 1080 });
    expect(diagnosis.production!.scaleEffect).toBeGreaterThan(0);
    expect(diagnosis.production!.intensityEffect).toBeLessThan(0);
    expect(diagnosis.concerns.map(row => row.title)).toContain('同期预算执行超偏');
  });
  it('B04、B08 年末缺口与实际可实现措施分别处理', () => {
    const diagnosis = diagnoseBudget({ ...energy(), target: { value: 1000, version: 2 }, production: undefined });
    expect(diagnosis.budget).toMatchObject({ used: 540, forecast: 1080, gap: 80, balance: 460 });
    expect(diagnosis.scenarioUnit).toBeNull();
    expect(diagnosis.concerns.map(row => row.title)).toContain('预测年度超预算');
    for (const text of ['已超年度预算', '预算缺口就是节能潜力', '新增一项诊断发现', '累计实际为1080 tce']) {
      expect(() => validateBudgetInterpretation(text, diagnosis)).toThrow();
    }
  });
  it('B05 真实零保留，缺月截断；没有预测仍可确认已发生超额', () => {
    const input = energy();
    input.actual.splice(0, 4, 90, 0, 90, null);
    const diagnosis = diagnoseBudget({ ...input, target: { value: 100, version: 1 } });
    expect(diagnosis.budget).toMatchObject({ used: 180, firstMissingMonth: 4, forecast: null, periodVariance: null });
    expect(diagnosis.concerns.map(row => row.title)).toEqual(expect.arrayContaining(['年度预算已超出', '数据不足，暂无法研判']));
    expect(calculateBudget({ ...energy(), previous: Array(12).fill(0) }).forecast).toBeNull();
    expect(calculateBudget({ ...energy(), closedMonths: 12 })).toMatchObject({ forecast: null, yearEnd: 1080 });
  });
  it('B07 碳预算范围未明时仅保留参考比例', () => {
    const input = energy();
    const result = diagnoseBudget({ ...input, kind: 'carbon', annual: null, unavailable: '', monthly: {
      actual: Array(12).fill(120), previous: Array(12).fill(100), source: '能源活动', historySource: '同边界历史',
      omissions: ['未覆盖工艺'], coverage: 'energy-related' } });
    expect(result.budget).toMatchObject({ estimatedGap: null, gap: null, periodVariance: null, carbonRate: {kind:'reference', rate:120} });
    expect(calculateBudget(input).gap).toBe(-120);
    expect(() => validateBudgetInterpretation('正式核算已完成', result)).toThrow();
    for (const text of ['正式预算执行率为120%', '预计预算执行率为120%', '估算差额就是正式超额', '已构成正式预算超额']) {
      expect(() => validateBudgetInterpretation(text, result)).toThrow();
    }
    expect(() => validateBudgetInterpretation('覆盖估算高于目标，差额不作为正式超额认定依据。建议核对排放源与预算口径。', result)).not.toThrow();
    expect(budgetInsightContext(result, { kind: 'baseline', pending: false }).tasks.execution).toBeDefined();
  });
  it('零预算分母、部分分配和零实绩分别保留', () => {
    const input = energy();
    expect(calculateBudget({ ...input, monthlyTargetValues: [...Array(6).fill(0), ...Array(6).fill(200)] }))
      .toMatchObject({ periodExecutionRate: null, periodVariance: 540 });
    expect(calculateBudget({ ...input, monthlyTargetValues: [null, ...Array(11).fill(100)] }).monthlyTargetState).toBe('incomplete');
    expect(calculateBudget({ ...input, monthlyTargetValues: undefined }).monthlyTargetState).toBe('missing');
    expect(calculateBudget({ ...input, actual: Array(12).fill(0) }).usedRate).toBe(0);
  });
  it('断月后的记录仍可证明年度至少超额，不形成可用余额', () => {
    const current = { ...energy(), target: { value: 350, version: 1 } };
    current.actual.splice(0, 6, 90, 0, 90, null, 100, 110);
    const diagnosis = diagnoseBudget(current);
    expect(diagnosis.budget).toMatchObject({ used: 180, recorded: 390, actualOver: 40, available: null, balance: null, forecast: null });
    expect(diagnosis.concerns.find(row => row.title === '年度预算已超出')?.detail).toContain('至少超过年度预算 40 tce');
    expect(diagnosis.limitations.join('')).toContain('全部已记录月份合计为 390 tce');
    expect(() => validateBudgetInterpretation('剩余可用预算为 170 tce。', diagnosis)).toThrow();
  });
  it('按问题选择偏差方向，同名单元仍保留不同身份', () => {
    const current = energy();
    current.actual = [60, 130, 90, 90, 90, 90, ...Array(6).fill(null)];
    current.monthlyTargetValues = [200, 0, 50, 50, 50, 130, ...Array(6).fill(120)];
    const unit = { ...energy(), scope: '动力车间', scopeId: 'unit-a', monthlyTargetValues: [...Array(6).fill(80), ...Array(6).fill(120)] };
    const units = [unit, { ...unit, scopeId: 'unit-b', actual: Array(12).fill(100) }, unit];
    const diagnosis = diagnoseBudget(current, units);
    expect(new Set(diagnosis.concerns.filter(row => row.title === '动力车间同期预算执行超偏').map(row => row.id)).size).toBe(2);
    expect(answerBudget({ current, units }, diagnosis, '同期预算偏差集中在哪些月份？', [])).toContain('绝对偏差最大的月份为 1 月');
    expect(answerBudget({ current, units }, diagnosis, '同期预算偏差中应优先查哪个月的超偏？', [])).toContain('超偏最大的月份为 2 月');
  });
  it('拦截实际响应中的错标情景、单位、同比归因和碳实绩表述', () => {
    const diagnosis = diagnoseBudget(energy());
    diagnosis.scenarios.push(calculateBudgetScenario(diagnosis, 'production', [100, 100, 100, 100, 100, 600], '草案待确认'));
    const context = { kind: 'production', pending: false } as const;
    expect(() => validateBudgetInterpretation('基准预测年末用能1,440 tce。', diagnosis, context)).toThrow();
    expect(() => validateBudgetInterpretation('十二月单月计划投入600 tce。', diagnosis, context)).toThrow();
    expect(() => validateBudgetInterpretation('用能低于计划主要来自单位能耗下降。', diagnosis)).toThrow();
    expect(() => validateBudgetInterpretation('基准预测年末用能1,080 tce。生产计划情景全年约1,440 tce。', diagnosis, context)).not.toThrow();
  });
  it('同期间单元按超偏量排序并去重，历史修订隔离调用方修改', () => {
    const unit = { ...energy(), scope: '甲', monthlyTargetValues: [...Array(6).fill(80), ...Array(6).fill(120)] };
    const input = { current: energy(), units: [unit, { ...unit, scope: '乙', actual: Array(12).fill(100) }, unit] };
    const service = new BalanceAiService();
    try {
      const prior = service.diagnoseBudget(input);
      expect(prior.diagnosis.concerns.filter(row => row.title.endsWith('超偏')).map(row => row.title)).toEqual(['乙同期预算执行超偏', '甲同期预算执行超偏']);
      input.current.actual.fill(0);
      prior.diagnosis.budget.used = 1;
      const next = service.retryBudget(prior.analysisId);
      expect(next).toMatchObject({ snapshotId: prior.snapshotId, revision: 2 });
      expect(next.analysisId).not.toBe(prior.analysisId);
      expect(service.readBudgetVersion(prior.analysisId).diagnosis.budget.used).toBe(540);
      expect(next.diagnosis.budget.used).toBe(540);
    } finally { service.close(); }
  });
  it('定向修正保留通过章节，错误段落使用程序正文', async () => {
    const writeReport = vi.fn().mockResolvedValueOnce(JSON.stringify({ execution: 'budget-basis',
      forecast: '年度预算已超出，依据{{E1.yearEnd}}。', control: 'demand-check', strategy: 'yoy-basis' }))
      .mockResolvedValueOnce(JSON.stringify({ execution: '非法覆盖', forecast: 'baseline-update', control: '预计节省999吨。' }));
    const narrative = await generateBudgetReportNarrative(diagnoseBudget(energy()), { kind: 'baseline', pending: false }, { writeReport } as unknown as DeepSeekAgent);
    expect(writeReport.mock.calls[1][0]).toContain('仅生成这些章节：forecast、control');
    expect(narrative.execution?.[0]).toContain('分月目标版本');
    expect(narrative.forecast?.[0]).toContain('确认后的分月排产');
    expect(narrative.control).toBeUndefined();
  });
  it('证据绑定情景及单位，缺少超偏证据时不能选超偏核查', () => {
    const diagnosis = diagnoseBudget(energy());
    diagnosis.scenarios.push(calculateBudgetScenario(diagnosis, 'production', [100, 100, 100, 100, 100, 600], '集中排产草案'));
    const active = buildBudgetProfessionalContext(diagnosis, { kind: 'production', pending: false });
    expect(active.facts.BASELINE).toContain('历史基准全年用能试算 1,080 tce');
    expect(active.facts.SCENARIO).toContain('生产计划情景全年试算约 1,440 tce');
    expect(active.facts.SCENARIO_DRIVER).toContain('12月，计划产量 600 t');
    expect(() => adoptBudgetCheck('period-months', active.candidates.execution)).toThrow();
    const pending = buildBudgetProfessionalContext(diagnosis, { kind: 'production', pending: true });
    expect(pending.facts.SCENARIO).toBeUndefined();
    expect(pending.candidates.forecast.map(check => check.id)).toEqual(['scenario-pending']);
  });
  it('偏差并列时保留全部期间，缺月后没有可用预算检查项', () => {
    const current = energy();
    current.monthlyTargetValues = [...Array(6).fill(80), ...Array(6).fill(120)];
    const context = { kind: 'baseline', pending: false } as const;
    const tied = buildBudgetProfessionalContext(diagnoseBudget(current), context);
    expect(tied.facts.POSITIVE).toContain('1月、2月、3月、4月、5月、6月');
    expect(tied.candidates.execution[0].action).toContain('1月、2月、3月、4月、5月、6月');
    expect(adoptBudgetCheck(['period-months'], tied.candidates.execution)?.id).toBe('period-months');
    expect(() => adoptBudgetCheck(['period-months', 'period-month-1'], tied.candidates.execution)).toThrow();
    current.actual.splice(0, 6, 90, 0, 90, null, 100, 110);
    current.target = { value: 350, version: 1 };
    const missing = buildBudgetProfessionalContext(diagnoseBudget(current), context);
    expect(missing.facts.CUMULATIVE).toContain('连续用能累计 180 tce');
    expect(missing.facts.RECORDED).toContain('至少超出年度目标 40 tce');
    expect(missing.facts.MISSING).toContain('可用预算待核实');
    expect(() => adoptBudgetCheck('demand-check', missing.candidates.control)).toThrow();
  });
  it('从现有预算和所选情景计算压力差距、净缺口贡献和适用强度', () => {
    const diagnosis = diagnoseBudget(energy());
    diagnosis.scenarios.push(calculateBudgetScenario(diagnosis, 'production', [100, 100, 100, 100, 100, 600], '集中排产草案'));
    const context = { kind: 'production', pending: false } as const;
    const result = budgetInsightContext(diagnosis, context);
    expect(result.facts.PRESSURE).toContain('12月预测 490.91 tce，参考额度 360 tce，差距 130.91 tce');
    expect(result.facts.PRESSURE).toContain('54.5%');
    expect(result.facts.INTENSITY_LIMIT).toContain('0.6 tce/t');
    expect(budgetInsightContext(diagnosis, { ...context, pending: true }).facts.PRESSURE).toBeUndefined();
    const task = result.tasks.control!;
    const proposal = { evidenceIds: ['PRESSURE', 'INTENSITY_LIMIT'], analysis: '若集中排产无法移期，应先用计划产品对应的实测工况核对强度。复核后再判断措施是否需覆盖排产高峰。' };
    expect(validateBudgetInsight(proposal, task, result, diagnosis, context)?.analysis).toBe(proposal.analysis);
    expect(() => validateBudgetInsight({ ...proposal, analysis: '优先核查不存在的正向超偏时期，随后再评估剩余需求及实施方案。' }, task, result, diagnosis, context)).toThrow();
    expect(() => validateBudgetInsight({ ...proposal, analysis: '计划用量600 tce，已经具备约定的压减指标和年内实施条件。' }, task, result, diagnosis, context)).toThrow();
    expect(() => validateBudgetInsight({ ...proposal, evidenceIds: ['BASELINE', 'INTENSITY_LIMIT'] }, task, result, diagnosis, context)).toThrow();
    expect(() => validateBudgetInsight(proposal, task, result, diagnosis, context, [proposal.analysis])).toThrow();
  });
  it('只修正未通过的分析章节，保留真实专业增量及空章回退', async () => {
    const diagnosis = diagnoseBudget(energy());
    const context = { kind: 'baseline', pending: false } as const;
    const execution = { evidenceIds: ['YOY', 'PERIOD'], analysis: '可把产品组合差异作为效率线索的核查项，优先取同规格任务的开停机记录。若负荷条件不同，再分组复核单位用能。' };
    const forecast = { evidenceIds: ['BASELINE', 'YOY'], analysis: '应核查后续排产是否延续同期产品结构。若高负荷产品占比变化，历史季节分布须按明确的生产计划重新校验。' };
    const writeReport = vi.fn().mockResolvedValueOnce(JSON.stringify({ execution, forecast: '基准用量999 tce', strategy: null }))
      .mockResolvedValueOnce(JSON.stringify({ forecast }));
    const events: unknown[] = [];
    const narrative = await generateBudgetInsightNarrative(diagnosis, context, { writeReport } as unknown as DeepSeekAgent, event => events.push(event));
    expect(narrative.execution).toEqual([execution.analysis]);
    expect(narrative.forecast).toEqual([forecast.analysis]);
    expect(narrative.strategy).toBeUndefined();
    expect(Object.keys(writeReport.mock.calls[1][1].tasks)).toEqual(['forecast']);
    expect(events).toContainEqual(expect.objectContaining({ chapter: 'forecast', attempt: 2, evidenceIds: ['BASELINE', 'YOY'] }));
  });
});
