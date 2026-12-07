import { describe, expect, it, vi } from 'vitest';
import { buildCostReportAnalysis, costReportChapters } from '../src/modules/energy-efficiency/costReportAnalysis';
import type { CostMeasure, CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';
import * as ledger from '../src/mocks/dataManagementV11Store';
import { buildCostAiSnapshot } from '../src/pages/newPrototype/costAiSnapshot';
import { costWording, validateCostInterpretation } from '../server/balance-ai/costReport';
import { diagnoseCost } from '../server/balance-ai/costDiagnosis';
import { BalanceAiService } from '../server/balance-ai/service';

const energy = (name: string, unit: string, cost: number, quantity: number | null, priorCost: number, priorQuantity: number | null) =>
  ({ name, unit, current: { cost, quantity }, previous: { cost: priorCost, quantity: priorQuantity } });

const baseline: CostSnapshot = {
  period: '2026 年 10 月', baseline: '2026 年 9 月', scope: '测试企业', allocationGaps: [],
  currentStatus: 'closed', baselineStatus: 'closed',
  production: { current: 120, previous: 100, unit: 't', sourceIds: ['product-output'] },
  reportEvidence: { production: { comparable: true, basis: '两期同产品、同组织范围' } },
  rows: [energy('电力', 'kWh', 12, 110_000, 10, 100_000)],
};

const analyze = (input: CostSnapshot) => buildCostReportAnalysis(diagnoseCost(input));

describe('企业用能成本完整报告', () => {
  it('按需刷新同一成本分析的 AI 研判，规则回退不覆盖上次成功解读', async () => {
    const service = new BalanceAiService();
    try {
      const { analysisId } = service.diagnoseCost(baseline);
      const reply = { diagnosisId: analysisId, sources: [], toolsUsed: [] };
      const generate = vi.spyOn(service, 'answerIntelligently')
        .mockResolvedValueOnce({ ...reply, answer: '首次解读', mode: 'deepseek' })
        .mockResolvedValueOnce({ ...reply, answer: '新解读', mode: 'deepseek' })
        .mockResolvedValueOnce({ ...reply, answer: '规则回退', mode: 'local' });

      expect((await service.opening(analysisId)).answer).toBe('首次解读');
      expect((await service.opening(analysisId, undefined, undefined, true)).answer).toBe('新解读');
      await service.opening(analysisId, undefined, undefined, true);
      expect((await service.opening(analysisId)).answer).toBe('新解读');
      expect(generate).toHaveBeenCalledTimes(3);
    } finally {
      service.close();
    }
  });

  it('规模解释全部费用增支时判断单位产量成本稳定，并识别电耗下降', () => {
    const { production, title, energy, strategies } = analyze(baseline);
    expect(production.volume).toEqual({ current: 1000, previous: 1000, scale: 2, intensity: 0 });
    expect(title).toContain('生产规模扩大');
    expect(energy[0].intensityRate).toBeLessThan(0);
    expect(strategies[0].reason).toContain('单位产量用电量下降');
  });

  it('煤耗上升、平均综合成本下降时按单耗测算并核对两层分解闭合', () => {
    const input = { ...baseline, rows: [...baseline.rows, energy('原煤', 't', 13, 150, 10, 100)] };
    const { energy: findings, production, scenarios, strategies, split } = analyze(input);
    const coal = findings.find(({ row }) => row.name === '原煤')!;
    const volume = production.volume!;
    expect(volume.scale + volume.intensity).toBeCloseTo(5);
    expect(volume.current).toBeGreaterThan(volume.previous);
    expect(coal.effect!.scale + coal.effect!.intensity + coal.row.averageEffect!).toBeCloseTo(3);
    expect(coal.intensityRate).toBeCloseTo(25);
    expect(coal.averageRate).toBeLessThan(0);
    expect(split!.scale + split!.intensity).toBeCloseTo(diagnoseCost(input).attribution.volume);
    expect(strategies[0].title).toContain('燃料利用');
    const coalCases = scenarios.find((item) => item.energy === '原煤')!.cases;
    [1.5, 4.5, 7.5, 30].forEach((quantity, index) => expect(coalCases[index].quantity).toBeCloseTo(quantity));
    expect(coalCases.at(-1)!.amount).toBeCloseTo(2.6);
  });

  it('用量不变时识别平均综合成本增支，并使用实际提供的账单参数试算', () => {
    const input = { ...baseline, rows: [energy('电力', 'kWh', 12, 100_000, 10, 100_000)], reportEvidence: {
      ...baseline.reportEvidence, energyCosts: { 电力: { variableElectricityUnitCost: 0.8,
        peakShift: { quantity: 10_000, fromRate: 0.8, toRate: 0.3 }, demand: { reduction: 100, rate: 32, unit: 'kW' as const },
        capacity: { reduction: 200, rate: 22, unit: 'kVA' as const } } },
    } };
    const result = analyze(input);
    expect(result.energy[0].row.volumeEffect).toBe(0);
    expect(result.energy[0].row.averageEffect).toBeCloseTo(2);
    expect(result.scenarios[0].cases.map(({ amount }) => amount)).toEqual([0.08, 0.24, 0.4, 0.5, 0.32, 0.44]);
  });

  it('费用、用量或基期为零时保留零值并安全降级', () => {
    const result = analyze({ ...baseline, rows: [energy('电力', 'kWh', 0, null, 0, 0)], production: undefined });
    expect(result.production.volume).toBeNull();
    expect(result.energy).toHaveLength(0);
    expect(result.scenarios).toEqual([]);
    expect(result.contribution.net).toBe(0);
    expect(result.unitRate).toBeNull();
  });

  it('降级多产品、缺生产范围、未结束月份和未来月份', () => {
    const demo = buildCostAiSnapshot({ year: 2026, month: 10, period: 'month' }, '测试企业', new Date('2026-11-24T04:00:00Z'));
    expect(demo.reportEvidence?.production?.comparable).toBe(false);
    expect(demo.reportEvidence?.production?.basis).toContain('多个产品');
    expect(analyze(demo).production.volume).toBeNull();
    expect(analyze({ ...baseline, reportEvidence: undefined }).production.volume).toBeNull();
    for (const status of ['open', 'future'] as const) {
      const report = analyze({ ...baseline, currentStatus: status });
      expect(report.scenarios).toEqual([]);
      expect(report.strategies).toEqual([]);
      expect(report.production.volume).toBeNull();
    }
  });

  it('同一措施保留最新验证阶段，金额逐项计算且不叠加', () => {
    const verified: CostMeasure = { id: 'a', name: '试点', energy: '电力', stage: 'technical',
      source: '验收记录', period: baseline.period, quantity: 1000 };
    const estimated: CostMeasure = { ...verified, id: 'b', stage: 'estimated', gross: 5, implementationCost: 2,
      investment: 10, annualNet: 4, cycle: '待生产确认', impact: '需调整班次' };
    const realized: CostMeasure = { ...verified, stage: 'realized', gross: 4, implementationCost: 1 };
    const measures = analyze({ ...baseline, reportEvidence: { ...baseline.reportEvidence, measures: [verified, estimated, realized,
      { ...verified, id: 'other', period: 'other' }] } }).measures;
    expect(measures.map(({ id, stage, net, payback }) => ({ id, stage, net, payback }))).toEqual([
      { id: 'a', stage: 'realized', net: 3, payback: null }, { id: 'b', stage: 'estimated', net: 3, payback: 2.5 },
    ]);
    expect(analyze(baseline).measures).toEqual([]);
  });

  it('AI 只替换已校验的四章分析正文，非法数值仅降级对应章节，重复请求复用', async () => {
    const response = Object.fromEntries(costReportChapters.map((name) => [name, ['结合证据，{{E1.' + name + '.0}}']]));
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify({ ...response, potential: ['已兑现999万元。{{E1.potential.0}}'] }) } }] }));
    const service = new BalanceAiService({ apiKey: 'test', model: 'test' }, transport);
    const first = service.diagnoseCost(baseline);
    const second = service.diagnoseCost(baseline);
    try {
      const pending = service.costReport(first.analysisId);
      expect(service.costReport(first.analysisId)).toBe(pending);
      const generated = await pending;
      expect(generated.mode).toBe('deepseek');
      expect(generated.narrative.business[0]).toContain('产量变化对应费用变化 +2.00 万元');
      expect(generated.analysis).toEqual(analyze(baseline));
      const fallback = await service.costReport(second.analysisId);
      expect(fallback.mode).toBe('partial');
      expect(fallback.narrative.potential).toEqual(fallback.analysis.narrative.potential);
      expect(fallback.narrative.business).toEqual(generated.narrative.business);
      expect(fallback.chapters?.business?.repaired).toBe(false);
      expect(fallback.chapters?.potential?.source).toBe('rule');
    } finally { service.close(); }
  });
});

it('重判保留原快照，独立缓存各版报告，重新分析使用新快照', async () => {
  const service = new BalanceAiService();
  const input = structuredClone(baseline);
  const first = service.diagnoseCost(input);
  input.rows[0].current.cost = 888;
  const second = service.retryCost(first.analysisId);
  expect(second.snapshotId).toBe(first.snapshotId);
  expect(second.revision).toBe(2);
  expect(second.analysisId).not.toBe(first.analysisId);
  expect(second.diagnosis).toEqual(first.diagnosis);
  expect(service.readCostVersion(first.analysisId).revision).toBe(1);
  const latest = service.diagnoseCost(input);
  expect(latest.snapshotId).not.toBe(first.snapshotId);
  expect(latest.diagnosis.currentTotal).toBe(888);
  expect(service.costReport(first.analysisId)).toBe(service.costReport(first.analysisId));
  expect(service.costReport(second.analysisId)).not.toBe(service.costReport(first.analysisId));
  expect(() => service.readCostVersion('budget-id')).toThrow();
});

it('分别保留增支120、减支110和净增10，零用量费用不计算平均成本', () => {
  const diagnosis = diagnoseCost({ ...baseline, rows: [
    energy('电力','kWh',220,0,100,1000), energy('原煤','t',10,20,120,30),
  ] });
  expect(diagnosis.change).toBe(10);
  expect(diagnosis.rows[0].currentAverage).toBeNull();
  expect(diagnosis.findings?.filter(f => f.group === 'impact').map(f => f.text).join(' ')).toMatch(/增支合计 120.00.*减支合计 110.00.*抵消.*10.00/);
  expect(() => validateCostInterpretation('可能需要核对，电价上涨导致增支。', diagnosis)).toThrow();
  expect(() => validateCostInterpretation('如果调整即可节省二十万元。', diagnosis)).toThrow();
  expect(() => validateCostInterpretation('目前不能判断采购电价上涨。', diagnosis)).not.toThrow();
  expect(() => validateCostInterpretation('请核对电价是否上涨。', diagnosis)).not.toThrow();
});

it('同期仅取共同有效月份，完整年度补录可比较，月度同比保留历史零值限制', () => {
  const current = { energyCostId: 'y26', year: 2026, energyTypeId: 'v11-energy-electricity', monthlyCosts: Array(12).fill(10) as number[], annualCost: 120 };
  const previous = { ...current, energyCostId: 'y25', year: 2025, monthlyCosts: Array(12).fill(8) as number[], annualCost: 96 };
  previous.monthlyCosts[3] = 0;
  const types = ledger.listV11EnergyTypes(2026);
  const mocks = [
    vi.spyOn(ledger, 'listV11EnergyRecords').mockReturnValue([]),
    vi.spyOn(ledger, 'listV11EnergyTypes').mockReturnValue(types),
    vi.spyOn(ledger, 'listV11EnergyCosts').mockReturnValue([current, previous]),
  ];
  try {
    const selection = { year: 2026, month: 6, period: 'year' as const };
    const date = new Date('2026-07-10T04:00:00Z');
    const partial = buildCostAiSnapshot(selection, '企业', date);
    expect(partial.matchedMonths).toEqual([1,2,3,5,6]);
    expect(partial.recordedTotal).toBe(60);
    expect(diagnoseCost(partial).change).toBe(10);
    const full = buildCostAiSnapshot(selection, '企业', new Date('2027-01-05T04:00:00Z'));
    expect(diagnoseCost(full).change).toBe(24);
    const monthly = buildCostAiSnapshot({ ...selection, period: 'month', month: 4, compareYear: true }, '企业', date);
    expect(monthly.baseline).toBe('2025 年 4 月');
    expect(monthly.rows[0].previous?.cost).toBeNull();
    current.monthlyCosts[3] = 0;
    expect(buildCostAiSnapshot({ ...selection, month: 4, period: 'month' }, '企业', date).rows[0].current.costState).toBe('unknown');
    Object.assign(current, { monthlyReportedMonths: Array(12).fill(true) });
    expect(buildCostAiSnapshot({ ...selection, month: 4, period: 'month' }, '企业', date).rows[0].current.cost).toBe(0);
  } finally {
    mocks.forEach(mock => mock.mockRestore());
  }
});

it('共享成本事实校验区分核查假设、费用分解、期间与兑现收益', () => {
  const diagnosis = diagnoseCost({ ...baseline, reportEvidence: {production:{comparable:false,basis:'产品范围不同'}},
    coverageNote:'共同可比月份为1、2月。' });
  for (const valid of ['目前不能判断是否存在电价上涨。','因此不能直接归为电价上调。','建议核查合同价格是否调整。','若合同单价上调，可能增加采购成本。','判定条件：若结算电度单价上调且用电结构未变，采购电价上涨成立。','缺少产量不影响费用与用量分解。']) {
    expect(() => validateCostInterpretation(valid,diagnosis),valid).not.toThrow();
  }
  for (const invalid of ['电价上涨导致费用增加。','经核实合同单价上涨。','固定费用和计费参数的影响在现有证据中为零。','说明费用上升并非单价或计费参数变化所致。','企业能源优化已实现2万元节省收益。','原料数据说明能效恶化。','缺少产量导致量价分解失效。','全年成本增加5万元。','电力用量变化影响为14元。','电力基期费用为12万元。']) {
    expect(() => validateCostInterpretation(invalid,diagnosis),invalid).toThrow();
  }
});

it('增支归因只支持核查方向，历史真实报告中的潜力断言应被拦截', () => {
  const diagnosis = diagnoseCost(baseline);
  for (const statement of ['因此节约空间应聚焦用量管理而非价格谈判。','节约空间集中在用量侧。','新增用量可以直接压减。','用量增长意味着能源浪费。']) {
    expect(() => validateCostInterpretation(statement, diagnosis)).toThrow();
  }
  for (const statement of ['用量增加是主要增支因素，建议优先核查用量增长的合理性。','若存在非生产性用能增长，可进一步评估优化空间。','不能据此认定节约空间集中在用量侧。']) {
    expect(() => validateCostInterpretation(statement, diagnosis)).not.toThrow();
  }
});

it('根据生产证据区分待确认与已确认的口径差异', () => {
  const d = diagnoseCost(baseline);
  const statement = '两期产品构成与产量范围不可比。';
  d.reportEvidence = {production:{comparable:false,basis:'无法确认两期产品构成及产量范围是否可比。'}};
  expect(costWording(statement,d)).toContain('尚无法确认');
  d.reportEvidence.production!.basis = '两期统计产品不同，已经核实。';
  expect(costWording(statement,d)).toBe(statement);
});
