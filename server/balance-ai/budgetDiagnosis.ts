import { sourceSummary } from '../../src/modules/energy-efficiency/carbonSourceForecast.ts';
import { budgetActualConclusion, budgetAmount, budgetPercent, budgetScenarioAdvice, budgetScenarioConclusion, budgetScenarioLabel, budgetScopeKey, budgetSigned, budgetTargetReviewRate, calculateBudget, type BudgetDiagnosis, type BudgetInput, type BudgetModelForecast, type BudgetProductionComparison, type BudgetScenario, type BudgetScenarioContext, type BudgetSnapshot } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';
import { buildBudgetReportAnalysis } from '../../src/modules/energy-efficiency/budgetReportAnalysis.ts';
import { budgetDeviationReview, budgetManagementActions, budgetQuestionPrefix, budgetReviewQuestions, budgetScenarioParameterReview, budgetUnitCoverage, reviewAnnualBudget } from '../../src/modules/energy-efficiency/budgetReview.ts';

function compareEnergySources(input: BudgetInput, months: number): BudgetDiagnosis['drivers'] {
  if (input.kind !== 'energy' || !input.comparable || !months) return [];
  const periodTotal = (series: (number | null)[]) => {
    const values = series.slice(0, months);
    if (values.length !== months || values.some((value) => value === null)) return null;
    return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  };
  const rows = input.energySeries.flatMap((item) => {
    const baseline = input.previousEnergySeries.find((series) => series.id === item.id);
    const actual = periodTotal(item.months);
    const previous = baseline ? periodTotal(baseline.months) : null;
    return actual === null || previous === null ? [] : [{ name: item.name, actual, previous, change: actual - previous }];
  });
  if (rows.length !== input.energySeries.length || rows.length !== input.previousEnergySeries.length) return [];
  const actual = periodTotal(input.actual);
  const previous = periodTotal(input.previous);
  if (actual === null || previous === null
    || Math.abs(rows.reduce((sum, row) => sum + row.actual, 0) - actual) > 0.00001
    || Math.abs(rows.reduce((sum, row) => sum + row.previous, 0) - previous) > 0.00001) return [];
  return rows.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
}

function compareProduction(input: BudgetInput, months: number, actualEnergy: number, previousEnergy: number): BudgetProductionComparison | null {
  if (input.kind !== 'energy' || !input.production || !months) return null;
  const { actual: current, previous: baseline, unit, products, basis = '同范围产品产量' } = input.production;
  const totals = [current, baseline].map((values) => values.slice(0, months));
  if (totals.some((values) => values.length !== months || values.some((value) => value === null))) return null;
  const [actual, previous] = totals.map((values) => values.reduce<number>((sum, value) => sum + (value ?? 0), 0));
  if (!actual || !previous) return null;
  const previousIntensity = previousEnergy / previous;
  const intensity = actualEnergy / actual;
  return { unit, basis, products, actual, previous, intensity, previousIntensity,
    scaleEffect: (actual - previous) * previousIntensity,
    intensityEffect: actual * (intensity - previousIntensity) };
}

const amount = (value: number, unit = 'tce') => budgetAmount(value) + ' ' + unit;

export function budgetProductionText(row: BudgetProductionComparison) {
  const change = (row.actual / row.previous - 1) * 100;
  return row.basis + ' ' + budgetAmount(row.previous) + ' → ' + amount(row.actual, row.unit) + '（' + budgetSigned(change) + '%）。'
    + '这两期用能变化中，产量变化贡献 ' + budgetSigned(row.scaleEffect) + ' tce，单位产量用能变化贡献 ' + budgetSigned(row.intensityEffect) + ' tce。';
}

function compareCarbonActivities(monthly: NonNullable<Extract<BudgetInput, { kind: 'carbon' }>['monthly']>, coveredMonths: number) {
  const sources = monthly.activitySources;
  if (!sources?.length || !coveredMonths || !monthly.historySource.trim() || new Set(sources.map(row => row.id)).size !== sources.length) return undefined;
  const period = (values: (number | null)[]) => {
    const rows = values.slice(0, coveredMonths);
    return rows.length === coveredMonths && rows.every((value): value is number => value !== null)
      ? rows.reduce((sum, value) => sum + value, 0) : null;
  };
  const activities = sources.flatMap(row => {
    const current = period(row.actual), previous = period(row.previous);
    if (current === null || previous === null) return [];
    const basis = row.activity;
    const now = basis && period(basis.actual), prior = basis && period(basis.previous);
    const reconciled = basis && now != null && prior != null && basis.unit && basis.factorVersion && Number.isFinite(basis.rate)
      && Math.abs(now * basis.rate - current) < 0.005 && Math.abs(prior * basis.rate - previous) < 0.005;
    return [{ id: row.id, name: row.name, current, previous, ...(reconciled && {
      activity: { current: now, previous: prior, unit: basis.unit, rate: basis.rate, factorVersion: basis.factorVersion },
    }) }];
  });
  if (activities.length !== sources.length) return undefined;
  const matchesTotal = (amount: number, reference: number | null) => reference !== null && Math.abs(amount - reference) < Math.max(1, reference) * 1e-9;
  return matchesTotal(activities.reduce((sum, row) => sum + row.current, 0), period(monthly.actual))
    && matchesTotal(activities.reduce((sum, row) => sum + row.previous, 0), period(monthly.previous))
    ? activities.sort((a, b) => b.current - a.current || a.id.localeCompare(b.id)) : undefined;
}

function compareBudgetPlan(input: BudgetInput, budget: ReturnType<typeof calculateBudget>): BudgetDiagnosis['planComparison'] {
  if (input.kind !== 'energy' || budget.conditional || budget.periodVariance === null || budget.used === null
    || budget.firstMissingMonth !== null || !input.production?.plan) return;
  const { plan, unit, basis, actual } = input.production;
  if (!basis || !plan.reference?.trim() || plan.basis !== basis || plan.unit !== unit || plan.year !== input.year
    || plan.targetVersion !== input.target?.version || !input.scopeId || plan.scopeId !== input.scopeId) return;
  let output = 0, plannedOutput = 0, plannedEnergy = 0, scaleEffect = 0, intensityEffect = 0;
  for (let month = 0; month < budget.actual.length; month++) {
    const p = plan.output?.[month], i = plan.intensity?.[month], a = actual[month];
    if (p == null || i == null || a == null || ![p, i, a].every(v => Number.isFinite(v) && v >= 0)) return;
    output += a;
    plannedOutput += p;
    plannedEnergy += p * i;
    scaleEffect += (a - p) * i;
    if (a > 0) intensityEffect += budget.actual[month] - a * i;
  }
  if (!plannedOutput || !output) return;
  return { output, plannedOutput, unit, basis, reference: plan.reference, planIntensity: plannedEnergy / plannedOutput,
    actualIntensity: budget.used / output, scaleEffect, intensityEffect, residual: budget.periodVariance - scaleEffect - intensityEffect };
}

export function productionHistoryRange(input: BudgetInput) {
  if (input.kind !== 'energy' || !input.comparable || !input.production || !input.closedMonths) return;
  const { actual, previous, unit } = input.production;
  const values = [...previous, ...actual.slice(0, input.closedMonths)];
  if (!unit || previous.length !== 12 || values.length !== 12 + input.closedMonths
    || !values.every((v): v is number => v !== null && Number.isFinite(v) && v >= 0)) return;
  return { low: Math.min(...values), high: Math.max(...values), unit };
}

export function diagnoseBudget(input: BudgetInput, units: BudgetInput[] = [], modelForecast?: BudgetModelForecast): BudgetDiagnosis {
  const budget = calculateBudget(input, modelForecast);
  const { actualOver, gap, used, complete, unit, forecast, status, actual, scale, firstMissingMonth, forecastRate, conditional } = budget;
  const monthDeviations = input.kind === 'energy' && budget.periodVariance !== null
    ? actual.map((value, index) => ({ month: index + 1, variance: value - input.monthlyTargetValues![index]! })) : [];
  const monthly = input.kind === 'carbon' && !input.annual ? input.monthly : undefined;
  const carbonIssues: string[] = [];
  if (input.kind === 'carbon' && monthly && !complete && forecast === null) {
    const missingActual = monthly.actual.slice(0, input.closedMonths ?? 0).flatMap((value, index) => value === null ? [index + 1] : []);
    const missingPrevious = monthly.previous.flatMap((value, index) => value === null ? [index + 1] : []);
    if (missingActual.length) carbonIssues.push(`${input.year}年${missingActual.join('、')}月缺少月度排放实绩。累计仅统计从1月起连续有数据的月份。`);
    if (!missingActual.length && actual.length < 3) carbonIssues.push('至少需要本年连续三个月的月度排放实绩。');
    if (missingPrevious.length) carbonIssues.push(`${input.year - 1}年${missingPrevious.join('、')}月缺少可比排放实绩。`);
    if (!missingPrevious.length && !missingActual.length && actual.length >= 3 && actual.length < 12 && forecast === null) {
      carbonIssues.push('本年或上年同期累计为零，当前资料无法用同期比例推算剩余月份。');
    }
  }
  const pollutant = input.kind === 'carbon' ? '排放' : '用能';
  const cutoff = input.kind === 'carbon' && input.annual ? '全年核算'
    : actual.length ? '截至' + actual.length + '月' : input.kind === 'carbon' ? '暂无可用于比较的排放实绩' : '暂无连续月度实绩';
  const compareText = gap === null || budget.target === 0 ? '' : gap === 0 ? '，与目标持平'
    : (gap > 0 ? '，高于目标 ' : '，低于目标 ') + amount(Math.abs(gap), unit);
  const conditions = input.kind === 'energy' && conditional ? '在当前折标口径下，' : '';
  const summary = forecast !== null ? conditions + '全年基准试算约 ' + amount(forecast, unit) + compareText + '。'
    : complete && used !== null ? conditions + '全年实绩 ' + amount(used, unit) + compareText + '。'
    : input.kind === 'carbon' ? monthly ? (used === null ? '' : cutoff + '覆盖来源累计排放估算 ' + amount(used, unit) + '。')
      + (actual.length === 12 ? '' : '暂不具备全年预测条件。') : input.unavailable : used !== null
      ? conditions + cutoff + '累计用能 ' + amount(used) + '，补齐后续数据后才能预测全年用能。' : cutoff + '，补齐数据后才能预测全年用能。';

  const concerns: BudgetDiagnosis['concerns'] = [];
  const limitations: string[] = [];
  const recommendations: string[] = [];
  if (input.kind === 'carbon') {
    limitations.push(...budget.sourceIssues);
    if (monthly) {
      if (budget.sources.length) limitations.push(sourceSummary(budget.sources));
      limitations.push(...carbonIssues, ...monthly.omissions, input.physical ? '按能源活动来源估算范围1燃烧和范围2购入能源。' : '范围1燃烧及范围2购入电力和热力按企业能源台账估算。已登记的过程及逸散排放按年度量均分至每月。未接入的来源不计入。');
      if (!modelForecast && forecast !== null) limitations.push('推算沿用上年剩余月份的排放分布。生产计划、能源结构或因子口径变化后，应重新评估。');
    } else if (!complete) {
      limitations.push('剩余月份预测需要同组织边界和排放源范围的本年、上年月度实绩，以及适用核算方法和因子依据。');
      recommendations.push('核对月度排放记录，补充已核验的排放量及来源。');
    }
  } else {
    if (firstMissingMonth !== null) limitations.push(firstMissingMonth + '月缺少完整能源消费记录。'
      + (used === null ? '暂无连续期间累计。' : '缺口前连续累计为 ' + amount(used) + '。')
      + (budget.recorded === null ? '' : '全部已记录月份合计为 ' + amount(budget.recorded) + '。')
      + '截至分析期的完整累计和真实可用预算暂无法确定。');
    if (!input.closedMonths) limitations.push('年度暂无已结束月份。');
    if (modelForecast) limitations.push(modelForecast.method);
    else if (scale !== null) limitations.push('基准试算假设后续月份沿用上年的季节分布。实际用能还会受到生产计划、产品结构和运行条件影响。');
    else if (!complete && firstMissingMonth === null && input.closedMonths) limitations.push('试算需要本年至少三个月连续实绩、上年完整月度记录及一致的品种、单位和折标配置。');
  }
  if (conditional && input.kind === 'energy') {
    const text = input.excluded.join('、') + '已有消费记录，但当前折标系数为零，尚未计入预算总量。请先核对年度预算是否包含这些品种及适用系数，再评价预算执行情况。';
    concerns.push({ title: '折标与预算口径待核对', detail: text });
    limitations.push(text);
  }
  if (budget.monthlyTargetState === 'incomplete') {
    concerns.push({ title: '月度预算配置不完整', detail: '当前月度预算未覆盖全年 12 个月，暂不计算同期预算执行率和累计预算偏差。' });
    limitations.push('月度预算配置不完整，当前只使用年度目标和实际数据。');
  } else if (budget.monthlyTargetState === 'inconsistent') {
    concerns.push({ title: '月度预算与年度目标不一致', detail: '月度预算合计与年度目标不一致，暂不将月度分配用于正式执行判断。' });
    limitations.push('月度预算合计与年度目标不一致，当前只使用年度目标和实际数据。');
  } else if (!complete && budget.target !== 0 && budget.periodVariance !== null && budget.periodVariance > 0) {
    concerns.push({ title: '同期预算执行超偏', detail: '累计实际高于截至当前期间的月度预算分配 ' + amount(budget.periodVariance, unit) + '，不等同于年度预算已超出。' });
  }
  if (budget.target !== 0 && actualOver !== null) {
    concerns.push({ title: '年度预算已超出', detail: '已记录实绩至少超过年度预算 ' + amount(actualOver, unit) + '。'
      + (firstMissingMonth !== null ? '仍需补齐缺月后核实最终超出量。' : '') });
  } else if (budget.target !== 0 && budget.forecast !== null && budget.gap !== null && budget.gap > 0) {
    concerns.push({ title: '预测年度超预算', detail: '按当前预测方法，年末预测高于年度预算 ' + amount(budget.gap, unit) + '，该结果依赖预测条件和假设。' });
  }
  if (!budget.target || (!complete && forecast === null)) {
    concerns.push({ title: '数据不足，暂无法研判', detail: !budget.target ? '先核实年度目标，再判断预算差额。' : '全年预测依据不足。' + limitations.join(' ') });
  }
  if (budget.target === 0) recommendations.push('请预算负责人确认零目标的适用性。比例及月均额度暂不计算。');
  else if (actualOver !== null) {
    recommendations.push('已记录实绩至少超过目标 ' + amount(actualOver, unit) + '。请核对未结月份的生产安排及追加用能需求。');
    if (firstMissingMonth !== null) recommendations.push('补齐 ' + firstMissingMonth + ' 月记录，再核实超额量。');
  } else if (budget.target === null) recommendations.push('配置同范围的年度目标后比较年末差额。');
  else if (firstMissingMonth !== null) recommendations.push('补齐 ' + firstMissingMonth + ' 月同范围的' + (input.kind === 'carbon' ? '排放实绩' : '消费记录') + '，再更新预测。');
  else if (forecast !== null && gap !== null && gap > 0) {
    recommendations.push('按基准试算，剩余月份还需要减少 ' + amount(gap, unit) + ' 才能达到年度目标。请先核实剩余生产计划，再判断' + (input.kind === 'carbon' ? '降碳' : '节能') + '措施是否可执行。');
  } else if (status === '预计接近预算') {
    const threshold = input.target?.warningThreshold ?? 0.95;
    concerns.push({ title: '基准试算接近预算', detail: '试算执行率达到 ' + budgetPercent(threshold * 100) + ' 的预算预警线。' });
    recommendations.push('按月更新实绩和生产计划，重新测算' + pollutant + '增减对年末余量的影响。');
  } else if (forecastRate !== null && forecastRate <= budgetTargetReviewRate && gap !== null) {
    concerns.push({ title: '年度目标与基准试算差距较大', detail: '试算执行率为 ' + budgetPercent(forecastRate) + '。请核对目标编制依据、年度生产计划及统计范围。' });
    recommendations.push('复核年度目标的编制依据和剩余生产安排，再用计划产量和' + (input.kind === 'carbon' ? '排放强度' : '单位能耗') + '确定经营控制目标。');
  } else if (forecast !== null) recommendations.push('根据生产计划和' + (input.kind === 'carbon' ? '排放强度' : '单位能耗') + '确定经营控制目标，并在月度结账后更新预测。');
  if (conditional) recommendations.unshift('优先核对年度预算的能源品种边界及零折标配置，确认后再评价余量。');

  const eligibleUnits = units.filter(row => row.kind === input.kind && row.year === input.year && budgetScopeKey(row) !== budgetScopeKey(input));
  const uniqueUnits = [...new Map(eligibleUnits.map(row => [budgetScopeKey(row), row])).values()];
  const unitDeviations = uniqueUnits
    .map(row => ({ id: budgetScopeKey(row), scope: row.scope, budget: calculateBudget(row) }))
    .filter(row => row.budget.actual.length === actual.length && (row.budget.periodVariance ?? 0) > 0)
    .sort((a, b) => b.budget.periodVariance! - a.budget.periodVariance! || a.scope.localeCompare(b.scope, 'zh-CN') || a.id.localeCompare(b.id));
  for (const row of unitDeviations) {
    const title = row.scope + '同期预算执行超偏';
    concerns.push({ id: JSON.stringify([input.kind, input.year, row.id, '同期预算执行超偏']), title,
      detail: cutoff + '，该单元累计实际高于其独立分月预算 ' + amount(row.budget.periodVariance!, unit) + '。核查该单元排产和能源品种记录。' });
  }

  const method = input.physical ? '分品种实物量同比规则预测，分别按折标系数和已匹配排放因子汇总。' : modelForecast?.method ?? (scale === null ? '' : monthly
    ? '按本年与上年同期能源相关排放累计比 ' + scale.toFixed(4) + ' 缩放上年剩余月份，再叠加本年度过程和逸散排放的每月分摊估计。'
    : '沿用 ' + (input.year - 1) + ' 年同范围剩余各月用量，按本年与上年 1–' + actual.length
      + ' 月累计用量比 ' + scale.toFixed(4) + ' 缩放，再加上本年已用量。');
  const drivers = compareEnergySources(input, actual.length);
  const driver = drivers[0];
  const primaryDriverUnits = driver && Math.abs(driver.change) >= 0.005 ? uniqueUnits.flatMap((item) => {
    const unitDriver = compareEnergySources(item, actual.length).find((row) => row.name === driver.name);
    if (!unitDriver || unitDriver.change * driver.change <= 0 || !driver.actual
      || unitDriver.actual > driver.actual || unitDriver.previous > driver.previous) return [];
    return [{ scope: item.scope, change: unitDriver.change, share: unitDriver.actual / driver.actual * 100,
      production: compareProduction(item, actual.length, unitDriver.actual, unitDriver.previous) }];
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)) : [];
  if (driver && Math.abs(driver.change) >= 0.005) {
    const lead = primaryDriverUnits[0];
    concerns.push({ title: driver.name + '用能同比变化最大',
      detail: cutoff + '，' + input.scope + driver.name + '用能 ' + amount(driver.previous) + ' → ' + amount(driver.actual)
        + '，同比变化 ' + budgetSigned(driver.change) + ' tce。'
        + (lead ? lead.scope + '的台账用量占企业该品种本期记录的 ' + budgetPercent(lead.share) + '。'
          + (lead.production ? budgetProductionText(lead.production) + (lead.production.products > 1 ? ' 同期合计多产品产量，需核对产品结构变化。' : '')
            : '该单元的同期产量数据还不完整。') : '当前缺少可对照的单元记录。') });
  }
  const production = drivers.length && used !== null
    ? compareProduction(input, actual.length, used, drivers.reduce((sum, row) => sum + row.previous, 0)) : null;
  if (production && primaryDriverUnits.some((row) => row.production?.unit === production.unit && row.production.actual > production.actual)) {
    limitations.push('企业产品产量与部分单元产品产量来自各自台账，数值无法直接汇总。企业情景使用企业产量口径，单元变化单独分析。');
  }
  const previous = input.kind === 'energy' ? input.comparable ? input.previous : undefined
    : monthly?.historySource.trim() ? monthly.previous : undefined;
  const priorWindow = previous?.slice(0, actual.length);
  const previousComparable = priorWindow && priorWindow.length === actual.length && priorWindow.length
    && priorWindow.every((value): value is number => value !== null) ? {
      samePeriod: priorWindow.reduce((total, value) => total + value, 0),
      remaining: scale !== null ? previous!.slice(actual.length).reduce<number>((total, value) => total + (value ?? 0), 0) : null,
      basis: monthly ? '能源活动排放（采用本轮因子，不含年度分摊）' : '可比能源消费折标量',
    } : undefined;
  return {
    budget, kind: input.kind, year: input.year, scope: input.scope, targetVersion: input.target?.version ?? null, warningThreshold: input.target?.warningThreshold,
    physical: input.physical, modelForecast, planComparison: compareBudgetPlan(input, budget), productionRange: productionHistoryRange(input),
    previousAnnualEnergy: input.kind === 'energy' && input.comparable && input.previous.length === 12
      && input.previous.every((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
      ? input.previous.reduce((a, b) => a + b, 0) : undefined,
    annual: input.kind === 'carbon' ? input.annual : null, cutoff, monthDeviations, method, previousComparable, drivers, primaryDriverUnits, production,
    carbonMonthly: monthly && { source: monthly.source, historySource: monthly.historySource, issues: carbonIssues,
      omissions: monthly.omissions, annualSupplement: monthly.annualSupplement, activities: compareCarbonActivities({ ...monthly, activitySources: input.physical
        ? monthly.activitySources?.filter(row => budget.coveredSourceIds.includes(row.id)) : monthly.activitySources }, actual.length) },
    concerns: concerns.map(item => ({ ...item, id: item.id ?? JSON.stringify([input.kind, input.year, budgetScopeKey(input), item.title]) })), scenarioUnit: production?.unit ?? null, scenarios: [], summary, recommendations, limitations,
  };
}

function carbonScenarioForecast(diagnosis: BudgetDiagnosis, kind: BudgetScenario['kind'], values: number[], parameters: unknown) {
  const { budget, carbonMonthly } = diagnosis;
  if (!carbonMonthly) throw new Error('先形成碳预算基准预测，再计算情景。');
  if (kind === 'savings') {
    if (parameters !== undefined) throw new Error('请刷新页面，按 tCO₂e 填写分月预计净减排量。');
    if (!values.some((value) => value > 0)) throw new Error('至少填写一个月大于零的预计净减排量。');
    const forecasts = values.map((value, index) => {
      const baseline = budget.forecastMonths[index];
      if (value > baseline) throw new Error((budget.actual.length + index + 1) + '月净减排量不能超过当月基准排放。');
      return baseline - value;
    });
    return { forecasts, basis: { inputUnit: budget.unit, description: '各月预计排放为基准排放减去措施预计净减排量。' } };
  }
  if (typeof parameters !== 'object' || !parameters) throw new Error('请填写碳排放情景参数。');
  const { intensity, productionUnit } = parameters as Record<string, unknown>;
  if (typeof intensity !== 'number' || !Number.isFinite(intensity) || intensity <= 0
    || typeof productionUnit !== 'string' || !productionUnit.trim() || productionUnit.length > 30) {
    throw new Error('请填写同一产量口径的单位和有效的能源排放强度。');
  }
  if (values.some((value) => value === 0)) throw new Error('停产月份需单独核算基础排放，当前生产计划情景的各月产量须大于零。');
  const fixedMonthly = (carbonMonthly.annualSupplement ?? []).reduce((sum, item) => sum + item.value, 0) / 12;
  return { forecasts: values.map((value) => value * intensity + fixedMonthly),
    basis: { inputUnit: productionUnit.trim(), intensity, description: '按计划产量 × 能源排放强度 ' + intensity + ' tCO₂e/' + productionUnit.trim()
      + '，加当月过程和逸散排放分摊估计。' } };
}

export function calculateBudgetScenario(diagnosis: BudgetDiagnosis, kind: BudgetScenario['kind'], values: unknown, source: unknown, carbonParameters?: unknown): BudgetScenario {
  const { budget, production } = diagnosis;
  if (budget.forecast === null || budget.used === null) throw new Error(diagnosis.kind === 'carbon' ? '先形成碳预算基准预测，再计算情景。' : '形成能源预算基准试算后可比较情景。');
  if (typeof source !== 'string' || !source.trim() || source.length > 300) throw new Error('请填写计划或措施依据，最多 300 字。');
  if (!Array.isArray(values) || values.length !== budget.monthsLeft
    || values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) throw new Error('请逐月填写有效数值，零值也需明确填写。');
  const carbon = diagnosis.kind === 'carbon' ? carbonScenarioForecast(diagnosis, kind, values, carbonParameters) : undefined;
  if (!carbon) {
    if (kind === 'production' && !production) throw new Error('当前缺少同口径的产量和用能强度，暂时不能进行生产计划情景试算。');
    if (kind === 'production' && values.some((value) => value === 0)) throw new Error('停产月份需要单独提供保温、待机等基础用能。本次请使用有产量的计划情景。');
    if (kind === 'savings' && (!values.some((value) => value > 0)
      || values.some((value, index) => value > budget.forecastMonths[index]))) throw new Error('至少填一项正节能量，各月节能量应在该月基准用量以内。');
  }
  const months = values.map((input, index) => ({
    month: budget.actual.length + index + 1, input,
    forecast: carbon?.forecasts[index] ?? (kind === 'production' ? input * production!.intensity : budget.forecastMonths[index] - input),
  }));
  const yearEnd = months.reduce((sum, month) => sum + month.forecast, budget.used);
  if (!Number.isFinite(yearEnd)) throw new Error('情景结果超出可计算范围，请检查输入。');
  return { kind, source: source.trim(), months, yearEnd, gap: budget.target === null || diagnosis.kind === 'carbon' && budget.carbonBasis !== 'complete' ? null : yearEnd - budget.target, delta: yearEnd - budget.forecast,
    ...(carbon ? { carbon: carbon.basis } : {}) };
}

export function answerBudget(snapshot: BudgetSnapshot, diagnosis: BudgetDiagnosis, question: string, history: string[], scenarioContext?: BudgetScenarioContext) {
  const askedYear = question.match(/(\d{4})\s*年/)?.[1];
  if (askedYear && Number(askedYear) !== diagnosis.year) return '当前依据为 ' + diagnosis.year + ' 年度。请在预算页面查询 ' + askedYear + ' 年度后再研判。';
  const scopePrefix = budgetQuestionPrefix(diagnosis);
  if (question.startsWith(scopePrefix)) question = question.slice(scopePrefix.length);
  if (diagnosis.kind === 'carbon' && /(?:碳预算|排放预算).*(?:超额|超出|超支|达标|超预算)/.test(question)) {
    const review = reviewAnnualBudget(diagnosis, scenarioContext ?? {kind:'baseline',pending:false});
    if (review.carbonRate?.lowerBoundOver != null) return '未覆盖来源已核实非负，按已覆盖预测，预计至少超出目标 '
      + budgetAmount(review.carbonRate.lowerBoundOver) + ' tCO₂e。补齐缺失来源后再确定完整差额。';
    if (review.carbonBasis === 'partial') return '仅覆盖部分预算来源。' + review.summary + '请补齐缺失来源后再判断全年预算。';
    if (diagnosis.budget.gap === null) return '目标与排放预测的可比范围尚未确认，当前无法判断完整碳预算是否超额。' + review.summary;
    return review.summary;
  }
  if (question.includes('同期预算偏差')) {
    const { budget } = diagnosis;
    const format = (value: number) => budgetAmount(value) + ' ' + budget.unit;
    if (budget.periodVariance === null || !diagnosis.monthDeviations?.length) return '当前预算分配或实际覆盖无法支持分月比较，请核对分月目标与实绩。';
    const risk = /超预算|超偏|管控|优先查/.test(question);
    const months = diagnosis.monthDeviations.filter(item => !risk || item.variance > 0)
      .sort((a, b) => risk ? b.variance - a.variance : Math.abs(b.variance) - Math.abs(a.variance));
    const lead = months[0];
    const positive = months.filter(item => item.variance > 0);
    const focused = positive.length ? positive.filter(item => Math.abs(item.variance - positive[0].variance) < 0.005) : [];
    const positiveDetail = focused.length ? '超偏最大的月份为 ' + focused.map(item => item.month).join('、') + ' 月，实际减预算为 '
      + format(focused[0].variance) + (focused.length > 1 ? '，这些月份并列。' : '。')
      : '已纳入比较的月份没有正向超偏。';
    return diagnosis.cutoff + '累计偏差 ' + format(budget.periodVariance) + '。'
      + (!risk && lead ? '绝对偏差最大的月份为 ' + lead.month + ' 月，实际减预算为 ' + format(lead.variance) + '。' : '')
      + positiveDetail + (focused.length ? '管控超预算时优先查上述正向超偏期间的分月目标、排产和计量边界。' : '');
  }
  if (diagnosis.kind === 'energy') {
    const prefix = diagnosis.scope + ' · ' + diagnosis.year + '年。';
    if (question.endsWith(budgetReviewQuestions.management)) {
      const { targetVersion, budget } = diagnosis;
      const factors = diagnosis.concerns.find((item) => item.title === '折标与预算口径待核对');
      const evidence = [
        factors?.detail,
        budget.target !== null && targetVersion !== null && '请准备年度目标 v' + targetVersion + ' 的编制底稿。',
        !budget.complete && '同时准备未结月份的分月生产安排、产品构成和可落实的措施计划，用于同口径复算。',
      ].filter(Boolean).join(' ');
      return [prefix + diagnosis.summary, evidence, budgetManagementActions(diagnosis, snapshot.units).join('')].filter(Boolean).join('\n\n');
    }
    if (question.endsWith(budgetReviewQuestions.units)) {
      const { total, missing } = budgetUnitCoverage(diagnosis, snapshot.units);
      return prefix + (!total ? '本轮未纳入一级用能单元配置。' : !missing.length ? '本轮纳入的一级用能单元均已配置目标。'
        : `${total} 个一级用能单元中有 ${missing.length} 个未配置目标，分别为${missing.join('、')}。补齐同年度、同统计范围的独立目标后，才能分别比较实绩和年末预测与目标的偏差。`);
    }
    if (question.endsWith(budgetReviewQuestions.scenario)) {
      const scenario = scenarioContext?.pending ? undefined : diagnosis.scenarios.find((item) => item.kind === scenarioContext?.kind);
      if (!scenario) return prefix + '请先选择生产计划或节能措施，并用当前参数完成试算。';
      const changes = scenario.months.map((item, index) => ({ ...item, change: item.forecast - (scenario.reference?.months[index] ?? diagnosis.budget.forecastMonths[index]) }));
      const largest = changes.sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0];
      const inputUnit = scenario.kind === 'savings' ? 'tce' : diagnosis.scenarioUnit;
      const impact = largest && Math.abs(largest.change) >= 0.005
        ? `相对${scenario.reference ? "原计划" : "基准"}变化最大的是${largest.month}月，输入 ${budgetAmount(largest.input)} ${inputUnit}，当月预计用能变化 ${budgetSigned(largest.change)} tce。` : '';
      const advice = reviewAnnualBudget(diagnosis, { kind: scenario.kind, pending: false }).strategy.join(' ');
      return prefix + budgetScenarioConclusion(diagnosis, scenario) + '\n\n' + impact + '\n\n' + advice + budgetScenarioParameterReview(scenario.kind);
    }
  }
  const units = [snapshot.current, ...snapshot.units];
  const mentionedScopes = (message: string) => {
    const text = message.replace(/\s+/g, '').toLowerCase();
    return units.filter((item) => text.includes(item.scope.replace(/^生产(?=车间)/, '').toLowerCase()));
  };
  const requested = mentionedScopes(question);
  if (requested.length > 1) return '请指定想先核对的预算对象。' + requested.map((item) => item.scope).join('、') + '各自使用独立的预算和用能数据。';
  const followUp = /^(那|它|这个|该单元)/.test(question);
  const selected = requested[0] ?? (followUp ? history.slice().reverse().map(mentionedScopes).find((items) => items.length === 1)?.[0] : undefined);
  if (!selected && /车间|动力中心|仓储|办公区域|用能单元/.test(question)) {
    return '当前分析可按以下范围查询：' + units.map((item) => item.scope).join('、') + '。请提供对象名称。';
  }
  if (diagnosis.carbonMonthly && /能源预算|用能预算/.test(question) && /区别|不同|对比|差异/.test(question)) {
    return reviewAnnualBudget(diagnosis, scenarioContext ?? { kind: 'baseline', pending: false }).summary
      + ' 能源预算按用能折标量评价。当前碳预算使用覆盖来源的排放估算，需先核对目标覆盖的排放源和因子，再核对各能源活动量对排放变化的贡献。'
      + ' 两项预算的数值分别在各自页签核对。';
  }
  if ((diagnosis.kind === 'energy' && /碳排放|碳预算/.test(question))
    || (diagnosis.kind === 'carbon' && /能源预算|用能预算|tce/i.test(question))) {
    return '请在助手顶部切换到对应的预算分析。';
  }
  const source = selected ?? snapshot.current;
  const result = source === snapshot.current ? diagnosis : diagnoseBudget(source);
  const { budget, scope } = result;
  const amount = (value: number) => budgetAmount(value) + ' ' + budget.unit;
  const prefix = scope + ' · ' + result.year + '年。';
  const month = Number(question.match(/(?:^|\D)(1[0-2]|[1-9])\s*月/)?.[1]);
  const explicitScenario = /(?:节能|降碳)(?:措施)?(?:情景|方案)|措施试算/.test(question) ? 'savings'
    : /生产计划(?:情景|方案)?|计划调整/.test(question) ? 'production'
      : /基准/.test(question) ? 'baseline' : undefined;
  const selectedScenario = explicitScenario ?? (result === diagnosis ? scenarioContext?.kind : undefined);
  const pendingScenario = result === diagnosis && scenarioContext?.pending && selectedScenario === scenarioContext.kind;
  if (/为什么.*(?:预算余量|预算偏差)|(?:预算余量|预算偏差).*(?:原因|怎么形成)/.test(question)) {
    const review = reviewAnnualBudget(result, { kind: selectedScenario ?? 'baseline', pending: Boolean(pendingScenario) });
    const { findings } = budgetDeviationReview(result, review);
    return [prefix + review.summary, ...findings.map(item => item.title + '。' + item.detail)].join('\n\n');
  }
  if (result.carbonMonthly && /同因子|同比|分项|分摊|排放源|排放来源|减排来源/.test(question) && !month && !pendingScenario) {
    const report = buildBudgetReportAnalysis(result, { kind: selectedScenario ?? 'baseline', pending: false });
    return prefix + [reviewAnnualBudget(result, {kind: selectedScenario ?? 'baseline', pending: false}).summary,
      report.carbonTrend, report.carbonAllocation, report.carbonSourceText, ...result.limitations].filter(Boolean).join(' ');
  }
  if (/还能支撑|可承载|增产/.test(question)) {
    return prefix + (result.kind === 'carbon' ? '请补齐剩余月份计划产量、产品结构及同核算边界的排放强度。'
      : '请提供剩余月份各月的计划产量和调整依据，用生产计划情景评估预算影响。最大可承载产量还需核对产品结构、基础用能和产能约束。');
  }
  if (!month && /倒推|目标缺口|管控策略|年度.*达成|是否需要调整年度|预算空间|降碳措施|统计口径与预算|下一年度编制|完成当前情景/.test(question)) {
    const review = reviewAnnualBudget(result, { kind: selectedScenario ?? 'baseline', pending: Boolean(pendingScenario) });
    const scenarioDetail = review.scenario?.carbon
      ? '较基准变化 ' + budgetSigned(review.scenario.delta) + ' ' + budget.unit + '。' + review.scenario.carbon.description : '';
    const limits = result.kind === 'carbon' && !result.budget.complete ? result.limitations.join('') : '';
    return [prefix + review.title + '。' + review.summary, scenarioDetail, review.strategy.join('') + limits]
      .filter(Boolean).join('\n\n');
  }
  if (selectedScenario && selectedScenario !== 'baseline'
    && (month || /情景|计划|措施|预计|年末|年底|差额|风险/.test(question))) {
    const scenario = result.scenarios.find((item) => item.kind === selectedScenario);
    if (pendingScenario || !scenario) return prefix + budgetScenarioLabel(selectedScenario, result.kind) + '还没有按当前参数完成试算，请先计算情景。';
    if (month && budget.actual[month - 1] !== undefined) return prefix + month + '月为' + (result.carbonMonthly ? '已结月份的排放估算 ' : '已记录实绩 ')
      + amount(budget.actual[month - 1]) + (result.carbonMonthly ? '，本次情景只调整剩余月份。' : '，情景不改写历史实绩。');
    const point = month ? scenario.months.find((item) => item.month === month) : undefined;
    if (month && !point) return prefix + '该情景未包含' + month + '月的预测。';
    if (!point) return prefix + (scenario.carbon ? reviewAnnualBudget(result, { kind: selectedScenario, pending: false }).summary
      : budgetScenarioConclusion(result, scenario)) + budgetScenarioAdvice(result, scenario);
    return prefix + budgetScenarioLabel(selectedScenario, result.kind) + `，${month}月试算${result.kind === 'carbon' ? '排放' : '用量'} ${amount(point.forecast)}`
      + '。' + (budget.conditional ? '沿用当前折标口径，统计范围仍待核实。' : '');
  }
  if (/情景|计划调整|措施试算/.test(question) && result.kind === 'energy' && selectedScenario !== 'baseline' && !month) {
    const scenarios = result.scenarios.filter((item) => /节能/.test(question) ? item.kind === 'savings' : /产量|生产计划/.test(question) ? item.kind === 'production' : true);
    return prefix + (scenarios.length ? scenarios.map((item) => budgetScenarioLabel(item.kind) + '全年约 ' + amount(item.yearEnd)
      + (item.reference ? '，较原计划预测变化 ' : '，较基准变化 ') + budgetSigned(item.delta) + ' tce。').join(' ')
      : '可在「年末情景试算」输入剩余月份计划产量或有依据的分月节能量。');
  }
  if ((/折标|口径/.test(question) || source.kind === 'energy' && source.excluded.some((name) => question.includes(name))) && budget.conditional) {
    return prefix + (result.concerns.find((item) => item.title === '折标与预算口径待核对')?.detail ?? result.summary);
  }
  if (/合理|宽|余量大|正常|接近|风险/.test(question)) return prefix + result.summary
    + ' ' + result.concerns.filter((item) => !item.title.includes('用能同比')).map((item) => item.detail).join(' ')
    + ' ' + result.recommendations.join(' ');
  if (result.kind === 'energy' && (/产量|强度|生产因素/.test(question) || result.drivers.some((item) => question.includes(item.name)))) {
    const driver = result.drivers.find((item) => question.includes(item.name));
    if (driver) {
      const detail = result.concerns.find((item) => item.title === driver.name + '用能同比变化最大');
      return prefix + (detail?.detail ?? driver.name + '用量同比变化 ' + budgetSigned(driver.change) + ' tce。')
        + ' 变化分解基于同期台账，产品结构、燃料替代和运行条件还需核对。';
    }
    return prefix + (result.production ? budgetProductionText(result.production) + ' 产品结构和运行条件还需核对。'
      : '缺少同范围且可比的同期产量和用能记录，暂无法分解产量与强度的贡献。');
  }
  if (/同比|贡献|品种|用能结构|为什么.{0,12}(增|降|变)/.test(question) && result.kind === 'energy') {
    if (!result.drivers.length) return prefix + '缺少可匹配的分能源同期数据。' + (result.limitations[0] ?? '');
    const rows = result.drivers.map((row) => row.name + (Math.abs(row.change) < 0.005 ? '持平'
      : (row.change > 0 ? '增加 ' : '减少 ') + amount(Math.abs(row.change))));
    return prefix + result.cutoff + '对比上年同期，' + rows.join('，') + '。结合生产量、工况和能源计量记录，可进一步核实变化原因。';
  }
  if (/补|依据|来源|数据|口径|为什么|怎么算/.test(question)) {
    return prefix + (result.method || result.limitations[0] || '年度比较使用当前生效目标和同年度实绩。')
      + ' ' + result.limitations.slice(result.method ? 0 : 1).join(' ');
  }
  if (month && (result.kind === 'energy' || result.carbonMonthly)) {
    const actual = budget.actual[month - 1];
    const projected = budget.forecastMonths[month - budget.actual.length - 1];
    if (result.kind === 'carbon') return prefix + month + '月' + (actual !== undefined ? '覆盖来源排放估算为 ' + amount(actual)
      : projected !== undefined ? '覆盖来源基准预计排放 ' + amount(projected) : '暂无可用排放数据') + '。';
    return prefix + (actual !== undefined ? '' : '基准情景 · ') + month + '月' + (actual !== undefined ? '台账用量 ' + amount(actual) : projected !== undefined ? '试算用量 ' + amount(projected) : '暂无可用用量') + '。';
  }
  if (/剩|控制|月均|每月|压降/.test(question)) {
    if (result.carbonMonthly) return prefix + '核对目标与排放估算的覆盖范围后，才能确定正式剩余额度。' + result.summary;
    if (budget.target === 0) return budgetActualConclusion(result) + result.summary;
    if (budget.balance !== null && budget.balance < 0) return prefix + '目前已超目标 ' + amount(-budget.balance) + '。' + (result.recommendations[0] ?? '');
    return prefix + (budget.monthlyLimit === null || budget.balance === null ? result.summary
      : (budget.conditional ? '按当前折标口径，' : '') + '剩余 ' + budget.monthsLeft + ' 个月的预算剩余额度合计 ' + amount(budget.balance)
      + '，按月份平均后为 ' + amount(budget.monthlyLimit) + '。这个数值只是预算剩余额度折算出的数学上限，不是建议的月度用能目标。'
      + (budget.baselineMonthly === null ? '' : '基准预测下的月均用能为 ' + amount(budget.baselineMonthly) + '。')
      + '经营控制目标仍需结合生产计划、单位能耗和管理要求确定。');
  }
  if (/建议|怎么办|措施|怎么做/.test(question)) return prefix + (result.recommendations.join(' ') || result.summary);
  if (/差|超|年底|年末|预计|达标|目标|情况|额度/.test(question) || selected) {
    const actualText = budget.used !== null && !budget.complete ? result.cutoff + '，' + scope + '累计' + (result.kind === 'energy' ? '用能 ' : result.carbonMonthly ? '覆盖来源排放估算 ' : '排放 ') + amount(budget.used) + '。' + budgetActualConclusion(result) : '';
    return actualText + result.summary;
  }
  return prefix + '我可以核对年底差额、剩余月均额度、指定月份用量和预测依据。' + (result.limitations[0] ?? '');
}
