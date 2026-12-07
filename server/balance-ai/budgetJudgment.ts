import { budgetProductionInsight, type BudgetEvidenceMetric } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { budgetAmount, budgetForecastEvidence, budgetPercent, budgetSigned, budgetTargetReviewRate, type BudgetDiagnosis, type BudgetInput, type BudgetJudgmentResult, type BudgetScenarioContext } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { budgetPageFindings, reviewAnnualBudget } from '../../src/modules/energy-efficiency/budgetReview.ts';
import { budgetInsightContext, validateBudgetInsight } from './budgetInsights.ts';
import { parseBudgetSelections } from './budgetProfessional.ts';
import type { DeepSeekAgent } from './deepseek.ts';

interface JudgmentTask {
  purpose: string;
  title: string;
  primary: string;
  evidence: string[];
  requiredGroups: string[][];
  limitation?: string;
  scenario?: 'production' | 'savings';
}

export function budgetJudgmentEvidence(d: BudgetDiagnosis, context: BudgetScenarioContext, units: BudgetInput[] = []) {
  const data = budgetInsightContext(d, context);
  const { facts } = data;
  const { budget: b } = d;
  const review = reviewAnnualBudget(d, context);
  const forecast = budgetForecastEvidence(d);
  const tasks: Record<string, JudgmentTask> = {};
  const unavailable: string[] = [];
  const limits: string[] = [];
  const { risks, actions } = budgetPageFindings(d, units);
  const existing = [...risks, ...actions].flatMap(item => [item.title, item.detail]);
  const amount = (v: number) => budgetAmount(v) + ' ' + b.unit;
  function offer(id: string, purpose: string, title: string, keys: string[], limitation?: string, scenario?: JudgmentTask['scenario']) {
    const evidence = keys.filter(key => Boolean(facts[key]));
    if (facts[keys[0]] && evidence.length >= 2) tasks[id] = { purpose, title, primary: keys[0], evidence,
      requiredGroups: [[keys[0]]], limitation, scenario };
  }
  if (forecast) facts.METHOD = forecast.label + '。' + forecast.method;
  if (context.pending) return { data, tasks, unavailable, limits: ['当前情景参数尚未完成试算。'], existing };
  if (d.kind === 'carbon') {
    if (facts.CARBON_COMPARISON) offer('boundary', '结合来源的同期变化确定优先核查事项', '同范围碳预算预测与主要排放来源',
      ['CARBON_COMPARISON','CARBON_SOURCES','SOURCE_CHANGE','ACTIVITY_BASIS','CARBON_TREND','ACTIVITY']);
    if (tasks.boundary && facts.CARBON_SOURCES) tasks.boundary.requiredGroups.push(['CARBON_SOURCES', 'SOURCE_CHANGE']);
    if (context.kind !== 'baseline' && review.scenario) offer('production', '根据当前情景核查活动量变化和因子适用条件',
      review.label + '下的排放变化', ['SCENARIO', 'SCENARIO_DRIVER', 'ACTIVITY_BASIS', 'CARBON_LIMIT', 'CARBON_COMPARISON']);
    if (facts.CARBON_LIMIT) {
      limits.push(facts.CARBON_LIMIT);
      const directions = [facts.CARBON_SOURCES && '按分项估算量选择应复核的活动记录', facts.OMISSIONS && '核对遗漏来源是否纳入预算',
        facts.CARBON_ALLOCATION && '判断年度分摊能否解释估算差额'].filter(Boolean);
      offer('boundary', directions.join('；') || '核查目标与估算覆盖范围', '排放估算与年度目标需要先对齐覆盖范围',
        ['CARBON_LIMIT', 'CARBON_DIFF', 'CARBON_TREND', 'CARBON_SOURCES', 'CARBON_ALLOCATION', 'ACTIVITY', 'OMISSIONS'], facts.CARBON_LIMIT);
      if (tasks.boundary && facts.CARBON_SOURCES) tasks.boundary.requiredGroups.push(tasks.boundary.evidence.filter(id =>
        ['CARBON_TREND', 'CARBON_SOURCES', 'CARBON_ALLOCATION'].includes(id)));
    }
  } else {
    const boundary = facts.ENERGY_SCOPE;
    if (boundary) limits.push(boundary);
    unavailable.push(d.planComparison ? '尚无经核实的未来生产计划。' : '尚无经核实的预算编制底稿和未来生产计划。');
    if (!d.planComparison) unavailable.push('缺少可匹配预算版本、期间及产品口径的计划产量或计划单位能耗，无法分解同期预算偏差。');
    if (!forecast?.interval) unavailable.push('本轮没有可用的全年预测区间。');
    if (!d.production) unavailable.push('快照缺少可比的同期产量和单位产品用能。');
    unavailable.push('快照未提供同产品、同期间和同统计范围的能效对标结果。');
    if (b.firstMissingMonth !== null || (!forecast && !b.complete) || !b.target) {
      limits.push(facts.MISSING || (!b.target ? '需先核实年度预算目标。' : '本轮缺少可用的全年预测。'));
    }
    if (context.kind === 'baseline' && b.target && d.previousAnnualEnergy && d.previousAnnualEnergy > 0
      && (review.large || (d.previousAnnualEnergy / b.target * 100 <= budgetTargetReviewRate && facts.YOY))) {
      const delta = (b.target / d.previousAnnualEnergy - 1) * 100;
      const title = '年度预算较上年实际用能' + (delta >= 0 ? '增加' : '减少') + budgetPercent(Math.abs(delta));
      facts.TARGET_HISTORY = title + '。年度预算 ' + amount(b.target) + '，上年同范围实绩 ' + amount(d.previousAnnualEnergy) + '。';
      offer('target', '对比目标增幅与实际经营趋势，指出编制时哪项经营假设需要验证', title, ['TARGET_HISTORY', 'BASELINE', 'YOY', 'ENERGY_SCOPE'], boundary || '需要预算编制底稿才能确认原定经营需求。',
        !boundary && d.modelForecast?.model === 'Chronos-2' && d.production && d.production.intensity > 0
          && d.modelForecast.runId && !d.forecastNotice ? 'production' : undefined);
    }
    if (d.previousComparable && b.used !== null && b.firstMissingMonth === null) {
      facts.ENERGY_CHANGE = d.cutoff + '用能 ' + amount(b.used) + '，上年同期 ' + amount(d.previousComparable.samePeriod)
        + '，同比变化 ' + budgetSigned(b.used - d.previousComparable.samePeriod) + ' tce。';
    }
    const p = d.planComparison;
    if (p && b.periodVariance !== null && b.periodVariance !== 0) {
      const factors = [['产量变化', p.scaleEffect], ['单位产量用能变化', p.intensityEffect], ['剩余未分解差额', p.residual]] as const;
      const sorted = [...factors].sort((a, c) => Math.abs(c[1]) - Math.abs(a[1]));
      facts.PLAN_EFFECTS = d.cutoff + '实际减同期预算 ' + amount(b.periodVariance) + '。按绝对影响排序，'
        + sorted.map(([name, value]) => name + ' ' + budgetSigned(value) + ' tce').join('，') + '。各月先按产量差乘计划单位能耗计算产量影响。'
        + '有实际产量的月份再比较实耗与按计划单位能耗折算的用能，其余差额单列。';
      facts.PLAN_BASIS = p.basis + '，依据「' + p.reference + '」。计划与实际产量分别为 ' + budgetAmount(p.plannedOutput) + '、'
        + budgetAmount(p.output) + ' ' + p.unit + '，相差 ' + budgetSigned(p.output - p.plannedOutput) + ' ' + p.unit
        + '。期间平均单位能耗分别为 ' + budgetAmount(p.planIntensity) + '、' + budgetAmount(p.actualIntensity) + ' tce/' + p.unit + '。';
      const title = Math.abs(sorted[0][1]) === Math.abs(sorted[1][1]) ? '同期预算偏差有多项同等影响的因素'
        : sorted[0][0] + '对同期偏差的绝对影响最大';
      offer('variance', '解释同期间计划差异、抵消项和未分解差额', title, ['PLAN_EFFECTS', 'PLAN_BASIS'], '按分月计划强度计算，账面分解不能证明设备或现场原因。');
    } else if (b.periodVariance && !p) {
      const missing = unavailable.find(line => line.includes('计划产量'))!;
      limits.push(missing);
      const positive = d.monthDeviations?.filter(row => row.variance > 0) ?? [];
      if (positive.length) {
        const max = Math.max(...positive.map(row => row.variance));
        const total = positive.reduce((sum, row) => sum + row.variance, 0);
        const peak = positive.filter(row => max - row.variance < 0.005);
        facts.MONTH_SHARE = peak.map(row => row.month + '月').join('、') + '合计占各月正向超偏总量的'
          + budgetPercent(peak.reduce((sum, row) => sum + row.variance, 0) / total * 100) + '。正向超偏共 ' + amount(total) + '，未扣除其他月份的结余。';
      }
      offer('months', '定位需要核查的月份，区分同期预算偏差和同比变化', '同期预算差额还缺少排产和单位能耗依据',
        ['PERIOD', 'MONTH_SHARE', 'POSITIVE', 'ENERGY_CHANGE', 'ENERGY', 'YOY'], missing);
    }
    const scenario = review.scenario;
    let rangeLimit: string | undefined;
    if (scenario?.kind === 'production') {
      const range = d.productionRange;
      if (range && range.unit === d.scenarioUnit) {
        const outside = scenario.months.filter(m => m.input < range.low || m.input > range.high);
        if (outside.length) rangeLimit = outside.map(m => m.month + '月计划产量 ' + budgetAmount(m.input) + ' ' + range.unit).join('、')
          + '超出可比历史月产量 ' + budgetAmount(range.low) + '—' + budgetAmount(range.high) + ' ' + range.unit + '，预测可靠性可能下降。';
      } else rangeLimit = '缺少完整可比的历史月产量，当前无法核实排产假设的适用范围。';
      if (rangeLimit) facts.PLAN_RANGE = rangeLimit;
    }
    if (forecast && !review.pending && review.remaining !== null && review.remaining > 0 && review.gap !== null && review.available !== null && (review.near || review.large || review.gap > 0)) {
      const gap = review.gap, remaining = review.remaining;
      const title = review.actualOver > 0 ? '即使剩余月份用能为零，仍超预算 ' + amount(review.actualOver)
        : gap > 0 ? '剩余月份预计用能需减少 ' + amount(gap) + '（' + budgetPercent(gap / remaining * 100) + '）才能达标'
        : '剩余月份预计用能增加 ' + budgetPercent(-gap / remaining * 100) + ' 即达到预算上限';
      const ratio = gap < 0 ? '剩余预算为剩余预测需求的 ' + budgetAmount(review.available / remaining) + ' 倍。' : '';
      const subject = scenario ? review.label + '下，' : '';
      const months = review.months.map(month => month.month + '月');
      facts.REMAINING_LIMIT = subject + title + '。剩余可用预算 ' + amount(review.available) + '，剩余月份预计用能 ' + amount(remaining) + '。' + ratio
        + (months.length ? '预测期间为' + months[0] + (months.length > 1 ? '至' + months.at(-1) : '') + '。' : '');
      if (scenario) facts.SCENARIO_COMPARE = (d.modelForecast ? '' : '历史同比预测：') + facts.BASELINE.split('。')[0] + '。' + facts.SCENARIO;
      offer('remaining', gap < 0 ? '解释剩余额度对当前经营用能的实际约束及何时需要调整' : '结合缺口判断可兑现措施的条件及核查顺序',
        subject + title + (ratio ? '。' + ratio : ''), ['REMAINING_LIMIT', scenario ? 'SCENARIO_COMPARE' : 'METHOD', 'PRESSURE', 'ENERGY_SCOPE'],
        [boundary, rangeLimit, gap > 0 && '措施可实现的节能量需单独核实。'].filter(Boolean).join(' ') || undefined, !boundary && gap > 0 ? 'savings' : undefined);
      if (scenario && tasks.remaining) {
        tasks.remaining.requiredGroups.push(['SCENARIO_COMPARE']);
        tasks.remaining.title = facts.SCENARIO_COMPARE + ' ' + facts.REMAINING_LIMIT;
      }
    }
    if (forecast?.interval && b.target && b.target >= forecast.interval.p10 && b.target <= forecast.interval.p90 && !boundary && context.kind === 'baseline'
      && (d.modelForecast?.statistic !== 'median' || forecast.interval.p50 === b.forecast)) {
      const q = forecast.interval;
      const title = b.target < q.p10 ? '年度预算低于预测区间下限' : b.target > q.p90 ? '年度预算高于预测区间上限' : '年度预算落在预测区间内';
      facts.INTERVAL = title + '。全年 P10 至 P90 为 ' + amount(q.p10) + ' 至 ' + amount(q.p90) + '，聚合依据为' + q.aggregation + '。';
      offer('uncertainty', '说明哪些预测变化会改变预算判断', title, ['INTERVAL', 'METHOD', 'TARGET'], boundary);
    }
    if (context.kind === 'production' && review.scenario) {
      offer('production', '分析已提交排产假设与原方案的差异', '按本次排产假设，全年预计用能较'
        + (review.scenario.reference ? '原计划' : '基准') + (review.scenario.delta < 0 ? '减少 ' : '增加 ') + amount(Math.abs(review.scenario.delta)),
        ['SCENARIO', 'PLAN_RANGE', 'SCENARIO_DRIVER'], rangeLimit || '用户提交的情景假设尚待生产计划确认。');
      if (tasks.production && facts.PLAN_RANGE) tasks.production.requiredGroups.push(['PLAN_RANGE']);
    }
    if (boundary || facts.MISSING) offer('coverage', '判断现有数据还能支持哪些决定，指出需要补哪笔记录',
      boundary ? '零折标品种影响预算比较范围' : '缺报月份限制可用预算判断',
      [boundary ? 'ENERGY_SCOPE' : 'MISSING', 'RECORDED', 'CUMULATIVE', 'ENERGY_CHANGE', 'TARGET'], boundary || facts.MISSING);
  }
  return { data, tasks, unavailable, limits, existing };
}

const chooseInstructions = '从 catalog 的键中选最多三个最能影响年度管控决定的任务。优先考虑会改变年末是否达标、重点月份或排放来源的证据。返回 {"read":["任务编号"]}。可以返回空数组。';
const writeInstructions = [
  '依据本轮取出的证据解释管理影响。每个被选任务按编号返回 null 或 {"analysis":"简短正文","evidenceIds":["主证据","佐证"]}。使用两至三项证据，requiredGroups 的每一组至少引用一项。',
  '输出最外层必须以任务编号为键，即使只有一个任务。程序已经展示差额、用量、排放量及比较期间。正文用“有超额风险”“余量较宽”“该来源同比增长”等关系解释行动，省略具体数字、比例和年月。碳侧区分来源总量排序与同比增量，仅在已列示或可比较来源中判断。边界待核时说明哪些活动记录值得先查，以及核对结果会怎样影响管理选择。只有重复建议时返回 null。',
  '每项用一段约60至100字，依次说清发现、管理影响和具体动作。保留会改变结论的限制，省去已展示的状态和通用说明。',
  '用能侧有情景对比时，指出哪个排产或单位产品用能假设需要先核对，以及什么变化值得重算。行动时点用“下次排产确定前”等业务节点表达。碳侧先区分目标覆盖范围与实际排放来源。范围待核时说明查哪份来源清单、补齐后能判断什么。范围可比时，再指出优先跟踪哪个来源及依据。收到格式或数值校验反馈时，重新写管理判断并去掉具体数字和期间。',
  '同范围预测可判断预计超额。部分覆盖按已给出的下限或范围限制解释。同比变化可用于确定核查顺序，不能单独归因预算偏差。仅引用所选证据中的量值。',
].join('\n');

function evidenceMetrics(d: BudgetDiagnosis, context: BudgetScenarioContext) {
  const review = reviewAnnualBudget(d, context);
  const { budget } = d;
  const year = d.year + '年度';
  const cutoff = year + ' · ' + d.cutoff;
  const remainingMonths = review.months.length ? year + ' · ' + review.months[0].month + '—' + review.months.at(-1)?.month + '月' : year;
  const metrics: Record<string, BudgetEvidenceMetric[]> = {};
  const add = (id: string, label: string, value: number | null | undefined, unit: string, period: string, benchmark?: string, object = d.scope) => {
    if (value != null && Number.isFinite(value)) (metrics[id] ??= []).push({label, object, value, unit, period, benchmark});
  };
  add('TARGET', '年度预算目标', budget.target, budget.unit, year);
  add('CUMULATIVE', '累计量', budget.used, budget.unit, cutoff);
  add('BASELINE', '基准全年预计', budget.yearEnd, budget.unit, year);
  add('BASE_GAP', '基准预算差额', budget.gap, budget.unit, year, '年度目标');
  add('PERIOD', '同期预算偏差', budget.periodVariance, budget.unit, cutoff, '同期累计目标');
  add('REMAINING_LIMIT', '剩余可用预算', review.available, budget.unit, remainingMonths);
  add('REMAINING_LIMIT', '剩余预计用能', review.remaining, budget.unit, remainingMonths);
  if (review.gap !== null && review.remaining && review.actualOver === 0) {
    add('REMAINING_LIMIT', review.gap > 0 ? '达到年度目标所需减幅' : '触及年度目标所需增幅',
      Math.abs(review.gap) / review.remaining * 100, '%', remainingMonths, '相对剩余月份预计用能');
  }
  if (budget.target && d.previousAnnualEnergy) {
    add('TARGET_HISTORY', '年度预算较上年实际增长', (budget.target / d.previousAnnualEnergy - 1) * 100, '%', year, '上年同范围全年实绩');
  }
  const yoy = budgetProductionInsight(d.production);
  add('YOY', '产量同比变化', yoy?.outputRate, '%', cutoff, '上年同期');
  add('YOY', '用能同比变化', yoy?.energyRate, '%', cutoff, '上年同期');
  add('YOY', '单位产量用能同比变化', yoy?.intensityRate, '%', cutoff, '上年同期');
  add('CARBON_COMPARISON', '预计碳预算差额', review.gap, budget.unit, year, '同范围年度目标');
  add('CARBON_DIFF', '预计超额下限', review.estimatedDifference, budget.unit, year, '同范围年度目标');
  for (const row of d.carbonMonthly?.activities ?? []) {
    add('CARBON_SOURCES', '排放同比变化', row.current - row.previous, 'tCO₂e', cutoff, '上年同期同因子', row.name);
  }
  add('SCENARIO', '情景全年预计', review.scenario?.yearEnd, budget.unit, year, review.label);
  add('SCENARIO', '情景变化量', review.scenario?.delta, budget.unit, year, review.scenario?.reference ? '原计划预测' : '基准预测');
  return metrics;
}

export async function generateBudgetJudgment(d: BudgetDiagnosis, context: BudgetScenarioContext, units: BudgetInput[],
  model: Pick<DeepSeekAgent, 'writeReport'> | undefined, signal: AbortSignal): Promise<BudgetJudgmentResult> {
  const evidence = budgetJudgmentEvidence(d, context, units);
  const { facts } = evidence.data;
  const metrics = evidenceMetrics(d, context);
  const rules = new Map<string, BudgetJudgmentResult['items'][number]>();
  function rule(id: string, title: string, keys: string[], body: string) {
    const sources = keys.filter(key => facts[key]).map(key => ({ id: key, label: facts[key], metrics: metrics[key] }));
    const fresh = sources.filter(source => !evidence.existing.some(line => line.includes(source.label)));
    if (!fresh.length) return;
    if (evidence.existing.some(line => line.includes(body))) return;
    rules.set(id, { origin: 'rule', title, analysis: body, sources });
  }
  const review = reviewAnnualBudget(d, context);
  const p = d.planComparison;
  if (facts.PLAN_EFFECTS && p && d.budget.periodVariance !== null) {
    const parts = [['产量变化', p.scaleEffect], ['单位产品能耗变化', p.intensityEffect], ['未分解差额', p.residual]] as const;
    const title = '同期实际用能较预算' + (d.budget.periodVariance > 0 ? '增加 ' : '减少 ') + budgetAmount(Math.abs(d.budget.periodVariance)) + ' tce';
    rule('variance', title, ['PLAN_EFFECTS', 'PLAN_BASIS'], parts.map(([label, value]) => label + ' ' + budgetSigned(value) + ' tce').join('，')
      + '，合计 ' + budgetSigned(d.budget.periodVariance) + ' tce。计划单位能耗为 ' + budgetAmount(p.planIntensity) + ' tce/' + p.unit
      + '，实际为 ' + budgetAmount(p.actualIntensity) + ' tce/' + p.unit + '。请核对单位能耗变化月份的生产记录，并查明剩余差额。');
  }
  if (evidence.tasks.remaining && review.remaining !== null && review.available !== null && review.gap !== null) {
    const amount = (value: number) => budgetAmount(value) + ' ' + d.budget.unit;
    const { available, remaining, gap } = review;
    const method = '当前预测';
    const period = review.months.length === 1 ? review.months[0].month + '月' : '剩余月份';
    const subject = review.scenario ? review.label : method;
    const title = review.actualOver > 0 ? '已用能超过年度预算' : gap > 0 ? subject + '下需压减' + budgetPercent(gap / remaining * 100) + '才能达标'
      : facts.ENERGY_SCOPE ? '折标范围影响剩余预算判断' : gap === 0 ? '预计用能刚好达到年度预算' : '按当前预测，剩余用能低于预算上限';
    const condition = facts.ENERGY_SCOPE ? facts.ENERGY_SCOPE.split('。')[0] + '。按已计入的能源范围，' : '';
    const comparison = review.scenario ? facts.SCENARIO_COMPARE.split('。')[0] + '。本次情景较' + (review.scenario.reference ? '原计划' : '基准') + '变化 '
      + budgetSigned(review.scenario.delta) + ' ' + d.budget.unit + '。' : '';
    const impact = review.actualOver > 0 ? '即使后续用能为零，已超出的 ' + amount(review.actualOver) + ' 也无法抵消。'
      : gap > 0 ? '达标需较该预测减少 ' + amount(gap) + '（' + budgetPercent(gap / remaining * 100) + '）。措施能否满足这一要求仍需核实。'
      : gap === 0 ? '新增需求将使全年用能超过预算。'
      : period + '用能达到预测值的 ' + budgetAmount(available / remaining) + ' 倍才会触及上限。'
        + (facts.ENERGY_SCOPE ? '请核实预算范围和适用折标系数后再判断实际余量。' : '按此预测，无需为预算达标额外压减用能。');
    rule('remaining', title, ['REMAINING_LIMIT', review.scenario ? 'SCENARIO_COMPARE' : 'METHOD', 'ENERGY_SCOPE'],
      condition + comparison + subject + '下，' + period + '预计用能 ' + amount(remaining) + '，可用预算 ' + amount(available) + '。' + impact);
  }
  const pressure = evidence.data.pressure;
  const focused = pressure && (pressure.peak.length < review.months.length || review.months.length === 1) ? facts.PRESSURE : '';
  if (facts.PLAN_RANGE || focused) {
    const title = focused ? '优先核查' + pressure!.peak.map(row => row.month + '月').join('、') + '的预计用能' : '排产计划的预测适用范围需核实';
    rule('production', title, [...(focused ? ['PRESSURE'] : []), 'PLAN_RANGE', 'SCENARIO_DRIVER'],
      [focused, facts.PLAN_RANGE, '请核对相应月份的排产安排、设备生产能力及单位产品能耗。'].filter(Boolean).join(' '));
  }
  if (evidence.tasks.target && !facts.ENERGY_SCOPE && facts.YOY) {
    rule('target', evidence.tasks.target.title, ['TARGET_HISTORY', 'YOY'], facts.YOY.replace('同范围同比参照。', '与上年同期相比，').split('。')[0] + '。建议对照年初生产计划与实际完成情况，为下一年度预算编制提供依据。');
  }
  if (evidence.tasks.boundary) {
    const largest = [...(d.carbonMonthly?.activities ?? [])].filter(row => row.current > 0).sort((a, b) => (b.current-b.previous) - (a.current-a.previous))[0];
    const increase = largest && largest.current > largest.previous ? largest : undefined;
    const title = increase ? increase.name + '排放增长值得优先核查' : d.budget.gap !== null && d.budget.gap > 0 ? '提前核对全年碳预算缺口' : '优先补齐影响碳预算判断的来源';
    const action = increase ? increase.name + '在同因子可比来源中同比增量较大。建议将该来源列入剩余月份的排放跟踪。'
      : d.budget.gap !== null && d.budget.gap > 0 ? '优先核对剩余月份的生产计划及主要能源需求，并按来源测算可落实的减排量。'
        : '核对目标编制时采用的来源清单和月度活动量，优先补齐影响年度判断的缺项。';
    rule('boundary', title, ['CARBON_COMPARISON','CARBON_TREND','CARBON_SOURCES','CARBON_DIFF','CARBON_LIMIT'], action);
  }
  let result: BudgetJudgmentResult;
  try {
    const displayed = [...rules.values()].flatMap(item => [item.title, item.analysis]);
    result = await generateSupplement(d, context, { ...evidence, existing: [...evidence.existing, ...displayed] }, model, signal);
  } catch (error) {
    if (signal.aborted || (!rules.size && model)) throw error;
    result = { state: evidence.limits.length ? 'limited' : rules.size ? 'accepted' : 'failed', items: [], limitations: evidence.limits,
      rejected: 0, aiFailure: error instanceof Error ? error.message : '生成失败' };
  }
  const extra = result.items.filter(item => {
    const entry = Object.entries(evidence.tasks).find(([, task]) => task.title === item.title);
    const core = entry && rules.get(entry[0]);
    if (!core) return true;
    // Preserve the analyst's own decision sentences. The quantitative premise
    // already appears immediately above them in the same article.
    const sentences = item.analysis.match(/[^。；]+[。；]?/g) ?? [];
    const increment = sentences.filter(line => !(/\d/.test(line) && /剩余(?:可用)?预算|触及预算上限|才触顶|试算全年|同比产量/.test(line)
      && !/说明|因此|意味着|核实|确认|优先|应|约束/.test(line)));
    core.supplement = increment.join('') || undefined;
    core.scenario = item.scenario;
    if (core.supplement) core.supplementEvidence = item.sources.map(source => source.id);
    core.sources.push(...item.sources.filter(source => !core.sources.some(other => other.id === source.id)));
    return false;
  });
  if (context.kind !== 'baseline' && rules.has('variance')) {
    const variance = rules.get('variance')!;
    rules.delete('variance');
    rules.set('variance', variance);
  }
  const limit = Math.max(0, 3 - rules.size);
  result.items = [...rules.values(), ...extra.slice(0, limit)];
  if (rules.size && result.state === 'no-increment') result.state = 'accepted';
  return result;
}

async function generateSupplement(d: BudgetDiagnosis, context: BudgetScenarioContext,
  evidence: ReturnType<typeof budgetJudgmentEvidence>, model: Pick<DeepSeekAgent, 'writeReport'> | undefined,
  signal: AbortSignal): Promise<BudgetJudgmentResult> {
  const { data, tasks, limits, unavailable, existing } = evidence;
  const metrics = evidenceMetrics(d, context);
  const result: BudgetJudgmentResult = { state: limits.length ? 'limited' : 'no-increment', items: [], limitations: limits, rejected: 0 };
  const priority = [...(context.kind === 'baseline' ? ['variance', 'remaining', 'production'] : ['remaining', 'production', 'variance']),
    'boundary', 'target', 'uncertainty', 'coverage', 'months'];
  let ids = priority.filter(id => Object.hasOwn(tasks, id));
  if (!ids.length) {
    if (limits.length) result.state = 'insufficient';
    return result;
  }
  if (!model) throw new Error('AI分析服务尚未启用。');
  const scope = { kind: d.kind, scope: d.scope, year: d.year, cutoff: d.cutoff, targetVersion: d.targetVersion, scenario: context.kind };
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  if (ids.length > 1) {
    const catalog = Object.fromEntries(ids.map(id => [id, { purpose: tasks[id].purpose, finding: tasks[id].title }]));
    const choice = parseBudgetSelections(await model.writeReport(chooseInstructions, { ...scope, catalog, existing, unavailable }, deadline));
    if (Object.keys(choice).length !== 1 || !Array.isArray(choice.read) || choice.read.length > 3
      || new Set(choice.read).size !== choice.read.length || choice.read.some(id => typeof id !== 'string' || !Object.hasOwn(tasks, id))) {
      throw new Error('研判取证请求与本轮资料目录不符。');
    }
    ids = ids.filter(id => (choice.read as string[]).includes(id));
  }
  const used = [...existing, ...d.recommendations, ...Object.values(data.baseNarrative).flat()];
  let feedback: Record<string, string> = {};
  for (let attempt = 0; attempt < 2 && ids.length; attempt++) {
    const selected = Object.fromEntries(ids.map(id => [id, tasks[id]]));
    const evidenceIds = [...new Set(ids.flatMap(id => tasks[id].evidence))];
    let rows: Record<string, unknown>;
    try {
      rows = parseBudgetSelections(await model.writeReport(writeInstructions, { ...scope, tasks: selected, existing, unavailable,
        boundaries: d.kind === 'carbon' ? [data.facts.NO_PERIOD, data.facts.CARBON_LIMIT,
          '同因子同比只能支持核查顺序。按预测需求分配的月度参考额度不能说明哪个月造成年度超额。'].filter(Boolean) : undefined,
        facts: Object.fromEntries(evidenceIds.map(id => [id, data.facts[id]])), feedback }, deadline));
    } catch (error) {
      if (attempt === 0 && !deadline.aborted && (error instanceof SyntaxError
        || (error instanceof Error && error.message === '模型未返回完整报告。'))) {
        feedback = Object.fromEntries(ids.map(id => [id, '上次输出不完整。仅返回指定 JSON。正文只写一项管理判断，不重复数值。']));
        ids = ids.slice(0, 1);
        continue;
      }
      if (!result.items.length) throw error;
      result.rejected = ids.length;
      result.aiFailure = error instanceof Error ? error.message : '生成失败';
      break;
    }
    feedback = {};
    for (const id of ids) {
      const task = tasks[id];
      try {
        const proposal = validateBudgetInsight(rows[id], { ...task, checks: [] }, data, d, context, used, true);
        if (!proposal) continue;
        const text = proposal.analysis;
        if (factsAlreadyComparable(data.facts, text)) {
          throw new Error('本轮预算范围已确认一致。请区分预计超出目标与已发生超额，不要将目标范围写为待核。');
        }
        if ((!d.planComparison && /更可能(?:来自|源于|是因为)|(?:批准预算|下达用能额度)前/.test(text) && d.budget.actual.length > 0)
          || /(?:不能|无法|尚未|未能).{0,10}核实[^。；]{0,16}(?:条件不成立|无法达标|必然超额)/.test(text)
          || /增幅.{0,8}(?:高于|低于|超过).{0,8}(?:全年预测量|历史基准试算)(?!增幅)/.test(text)
          || (d.budget.conditional && /(?:不构成|没有|不存在).{0,5}用能约束/.test(text) && !/按(?:当前|现有|已纳入).{0,10}(?:范围|口径)/.test(text))
          || (id === 'months' && d.budget.periodVariance !== null && /差额.{0,12}(?:不能作为预算执行结论|无法成立)/.test(text))) {
          throw new Error('判断的期间、比较口径或确定程度超出当前证据。');
        }
        if (id === 'production' && proposal.evidenceIds.includes('SCENARIO_DRIVER') && /(?:差异|变化).{0,6}(?:主要|大部分|多数).{0,8}(?:落在|集中在|来自)/.test(text)) {
          throw new Error('最大差异月份只能定位核查顺序，当前依据未提供其占全年情景变化的比例。');
        }
        const direction = reviewDirection(proposal.analysis);
        if (direction && used.some(previous => reviewDirection(previous) === direction)
          && !/若|如果|只有|取决于|否则|一旦|意味着|足以|即使|优先于/.test(proposal.analysis)) {
          throw new Error('同一管理核查已出现，请说明改变决定的新增条件或返回 null。');
        }
        // The quantitative comparison belongs to the cited snapshot. Do not let
        // free prose assign the selected scenario's gap to a different forecast.
        if (context.kind !== 'baseline' && ['remaining', 'production'].includes(id)
          && /(?:缺口|超额|需压减).{0,16}(?:由|源于|来自|依据|按).{0,8}(?:规则预测|同比|基准|历史)|(?:历史同比|历史基准|基准预测)[^，。；]{0,14}(?:产生|得出|出现|导致)(?:的)?(?:缺口|超额)|(?:按|据)历史同比[^。；，]{0,20}(?:需压减|预计超额)/.test(proposal.analysis)) {
          throw new Error('此处只解释所选情景的执行条件，基准方法与差额由已绑定的对照证据展示。');
        }
        if (id === 'remaining' && tasks.target && /编制底稿|年初.{0,6}扩产|预算编制假设/.test(proposal.analysis)
          && !/约束|压减|追加|触及|触顶|增量|控制上限/.test(proposal.analysis)) throw new Error('本条重复预算编制核查，须说明剩余额度对用能安排的影响，或返回 null。');
        const clauses = proposal.analysis.split(/[。，；]/).filter(line => !/^(?:尚未|无法|不能|不足以|不代表|未确认|待核|不得)/.test(line)).join('。');
        if (/主要(?:由于|因为|归因)|导致了|证实了|造成了|已经节能|节能成果显著|已实现节能|预算编制过高|预算明显不合理|已确定.{0,10}原因|预算已(?:超额|超支)|已超出碳预算|余量.{0,10}(?:说明|证明|体现).{0,8}节能/.test(clauses)
          || !proposal.evidenceIds.includes('PLAN_EFFECTS') && /(?:产量|产能|能效|单耗|设备).{0,14}(?:导致|造成|解释了)|(?:偏差|差额|能耗变化).{0,12}(?:源于|来自|是由|归因于)/.test(clauses)
          || !forecastClaimAllowed(proposal.analysis, d)
          || /(?:建议|推荐|启动|立即).{0,6}(?:试算|模拟)/.test(clauses) && !task.scenario
          || !/核|比对|对照|如果|若|当|优先|先查|分开|分别|补齐|追溯|确认|抵消|受限|复算|匹配|取决于|约束|后续排产/.test(proposal.analysis)
          || /精细化管理|优化预算目标适配性|数值缓冲空间|基准路径依赖|加强管理力度/.test(clauses)) {
          throw new Error('正文含无依据的归因、试算或空泛建议。');
        }
        used.push(proposal.analysis);
        result.items.push({ origin: 'ai', title: task.title, analysis: proposal.analysis,
          sources: proposal.evidenceIds.map(key => ({ id: key, label: data.facts[key], metrics: metrics[key] })), limitation: task.limitation,
          scenario: task.scenario && /排产|生产计划|节能措施|削减|压减/.test(proposal.analysis) ? task.scenario : undefined });
      } catch (error) {
        feedback[id] = error instanceof Error ? error.message : '研判校验失败。';
      }
    }
    ids = Object.keys(feedback);
    result.rejected = ids.length;
  }
  if (result.rejected && !result.items.length) result.aiFailure = '本轮研判未通过校验。' + Object.values(feedback).join(' ');
  if (result.aiFailure && result.state === 'no-increment') result.state = 'failed';
  if (result.items.length && !limits.length) result.state = 'accepted';
  return result;
}

function forecastClaimAllowed(text: string, d: BudgetDiagnosis) {
  if (!budgetForecastEvidence(d) && /预计(?:年末|全年).{0,12}(?:超|达标|结余)|可(?:用|动用)预算充足/.test(text)) return false;
  if (d.kind === 'carbon' && !d.annual && /已超(?:出)?(?:年度|碳排放|碳)?预算|正式(?:超额|超排)已确认/.test(text)) return false;
  return !/(?:预测|估算).{0,12}(?:确认为|就是|等同于|证实).{0,8}(?:实绩|实际发生|实际用能)/.test(text);
}

function factsAlreadyComparable(facts: Record<string,string>, text: string) {
  return Boolean(facts.CARBON_COMPARISON && /(?:口径|边界|范围)(?:尚|仍)?(?:待核|待确认|未确认|未对齐)/.test(text));
}

function reviewDirection(text: string) {
  if (!/核|对照|比对|确认|复查/.test(text)) return;
  if (/编制底稿|编制依据|编制假设|年初.{0,5}计划/.test(text)) return '预算编制';
  if (/折标系数|折标参数|零折标/.test(text)) return '折标口径';
  if (/排放源|排放来源/.test(text) && /边界|覆盖/.test(text)) return '核算边界';
}
