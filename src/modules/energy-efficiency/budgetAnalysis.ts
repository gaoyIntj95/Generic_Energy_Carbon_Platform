import { forecastSource, type SourceEvidence } from './carbonSourceForecast.ts';
type BudgetTarget = { value: number; version: number; warningThreshold?: number };

export interface BudgetProductionInput {
  unit: string;
  basis?: string;
  products: number;
  actual: (number | null)[];
  previous: (number | null)[];
  // Budget preparation record, bound to the same product measure as actual output.
  plan?: {
    year: number; scopeId: string; targetVersion: number; unit: string; basis: string; reference: string;
    output: (number | null)[]; intensity: (number | null)[];
  };
}

export interface BudgetScenario {
  forecastFallback?: string;
  quantiles?: { original: MonthlyQuantiles; adjusted: MonthlyQuantiles };
  presentation?: { assumption:string; reason:string; basis:string; processDelta:number|null; unassessed:boolean; original?:number[] };
  physicalUnit?: string;
  kind: 'production' | 'savings';
  source: string;
  months: { month: number; input: number; forecast: number }[];
  yearEnd: number;
  gap: number | null;
  delta: number;
  reference?: { plan: number[]; months: number[]; yearEnd: number; referenceRun: string; adjustedRun: string; revision: string };
  carbon?: { inputUnit: string; description: string; intensity?: number };
}

export interface BudgetScenarioContext {
  kind: 'baseline' | BudgetScenario['kind'];
  pending: boolean;
}

export function budgetConversationScope(diagnosis: BudgetDiagnosis, context?: BudgetScenarioContext) {
  const kind = context?.kind ?? 'baseline';
  const scenario = kind === 'baseline' || context?.pending ? undefined : diagnosis.scenarios.find((item) => item.kind === kind);
  return JSON.stringify([kind, Boolean(context?.pending), scenario ?? null]);
}

export interface BudgetProductionComparison {
  unit: string;
  basis: string;
  products: number;
  actual: number;
  previous: number;
  intensity: number;
  previousIntensity: number;
  scaleEffect: number;
  intensityEffect: number;
}

export interface BudgetEnergySeries {
  id: string;
  name: string;
  months: (number | null)[];
}

export interface PhysicalForecastRow {
  id: string;
  name: string;
  unit: string;
  energyRate: number | null;
  carbonRate: number | null;
  forecast: number[] | null;
}
export interface HistoricalCoverage {
  year:number;
  total:number;
  minorImpactSources?:string[];
  sources:{id:string; amount:number; importance?:'major'|'minor'}[];
  comparable:boolean;
  complete:boolean;
}
export interface PhysicalForecast {
  rows: PhysicalForecastRow[];
  productionUnit?: string;
  targetSources?: string[];
  nonNegativeSources?: string[];
  targetSourceNames?: Record<string, string>;
  coverageHistory?: HistoricalCoverage;
}

interface BudgetScope {
  inventory?: SourceEvidence[];
  physical?: PhysicalForecast;
  year: number;
  scope: string;
  scopeId?: string;
  target: BudgetTarget | null;
  monthlyTargetValues?: (number | null)[];
}

export const budgetScopeKey = (input: BudgetInput) => input.scopeId || input.scope;

export interface CarbonMonthlyBasis {
  actual: (number | null)[];
  previous: (number | null)[];
  source: string;
  historySource: string;
  coverage: 'energy-related';
  omissions: string[];
  annualSupplement?: { name: string; value: number; reference: string }[];
  activitySources?: { activity?: { unit: string; factorVersion: string; rate: number; actual: (number | null)[]; previous: (number | null)[] }; id: string; name: string; actual: (number | null)[]; previous: (number | null)[] }[];
}

export type BudgetInput = BudgetScope & (
  | {
      kind: 'energy'; closedMonths: number; actual: (number | null)[]; previous: (number | null)[];
      comparable: boolean; excluded: string[];
      energySeries: BudgetEnergySeries[]; previousEnergySeries: BudgetEnergySeries[];
      production?: BudgetProductionInput;
    }
  | { kind: 'carbon'; annual: { value: number; version: number; task: string; boundary: string; scopeMatched?: boolean } | null; unavailable: string;
      closedMonths?: number; monthly?: CarbonMonthlyBasis }
);

export interface BudgetEvidenceMetric {
  label: string;
  object: string;
  value: number;
  unit: string;
  period: string;
  benchmark?: string;
}

export interface BudgetJudgmentSource {
  id: string;
  label: string;
  metrics?: BudgetEvidenceMetric[];
}

export interface BudgetJudgmentResult {
  state: 'accepted' | 'limited' | 'insufficient' | 'no-increment' | 'failed';
  aiFailure?: string;
  items: { title: string; analysis: string; origin?: 'rule' | 'ai'; supplement?: string; supplementEvidence?: string[];
    sources: BudgetJudgmentSource[]; limitation?: string; scenario?: BudgetScenario['kind'] }[];
  limitations: string[];
  rejected: number;
}

export interface BudgetSnapshot {
  current: BudgetInput;
  units: BudgetInput[];
}

export interface BudgetDiagnosis {
  physical?: PhysicalForecast;
  budget: ReturnType<typeof calculateBudget>;
  kind: BudgetInput['kind'];
  year: number;
  scope: string;
  targetVersion: number | null;
  warningThreshold?: number;
  annual: Extract<BudgetInput, { kind: 'carbon' }>['annual'];
  carbonMonthly?: Omit<CarbonMonthlyBasis, 'actual' | 'previous' | 'coverage' | 'activitySources'> & {
    issues: string[];
    activities?: { id: string; name: string; current: number; previous: number;
      activity?: { current: number; previous: number; unit: string; rate: number; factorVersion: string } }[];
  };
  cutoff: string;
  monthDeviations?: { month: number; variance: number }[];
  method: string;
  /** Populated only by a validated forecast provider for this analysis snapshot. */
  modelForecast?: BudgetModelForecast;
  forecastNotice?: string;
  previousComparable?: { samePeriod: number; remaining: number | null; basis: string };
  previousAnnualEnergy?: number;
  productionRange?: { low: number; high: number; unit: string };
  planComparison?: {
    output: number; plannedOutput: number; unit: string; basis: string; reference: string;
    actualIntensity: number; planIntensity: number; scaleEffect: number; intensityEffect: number; residual: number;
  };
  drivers: { name: string; actual: number; previous: number; change: number }[];
  concerns: { id?: string; title: string; detail: string }[];
  production: BudgetProductionComparison | null;
  primaryDriverUnits: { scope: string; change: number; share: number; production: BudgetProductionComparison | null }[];
  scenarioUnit: string | null;
  scenarios: BudgetScenario[];
  summary: string;
  recommendations: string[];
  limitations: string[];
}

export function budgetForecastEvidence(diagnosis: BudgetDiagnosis) {
  const { budget, modelForecast: model, carbonMonthly } = diagnosis;
  const point = budget.forecast;
  if (budget.complete || point === null || !Number.isFinite(point) || point < 0) return;
  if (model) {
    if (!model.runId?.trim() || !model.model?.trim() || !model.method?.trim() || model.yearEnd !== point) return;
    const q = model.annualInterval;
    const interval = q && q.year === diagnosis.year && q.unit === budget.unit && q.aggregation?.trim()
      && [q.p10, q.p50, q.p90].every(v => Number.isFinite(v) && v >= 0)
      && q.p10 <= q.p50 && q.p50 <= q.p90 ? q : undefined;
    return { label: model.model + (model.statistic === 'median' ? ' · P50' : '预测'), method: model.method, period: model.inputPeriod,
      inputs: model.variables?.join('、'), conditions: model.conditions, version: model.version,
      runId: model.runId, interval };
  }
  if (budget.scale === null || !diagnosis.method) return;
  return { label: '规则预测', method: diagnosis.method,
    period: (diagnosis.year - 1) + '年全年及' + diagnosis.year + '年1—' + budget.actual.length + '月',
    inputs: carbonMonthly ? [carbonMonthly.source, carbonMonthly.historySource].filter(Boolean).join('、') : '本年已结月份用能、上年同口径月度用能',
    conditions: carbonMonthly ? '同边界能源相关排放至少连续3个月，上年同口径月度记录完整，本年与上年同期累计均大于零。估算限于已覆盖来源。'
      : '本年至少连续3个月实绩，已结月份无缺报，上年12个月完整、同期累计大于零，两年统计口径可比。',
    version: undefined, runId: undefined, interval: undefined };
}

export function changePercent(delta:number, base:number) {
  if (delta === 0) return '持平';
  if (base <= 0) return '原值为零';
  const rate = delta/base*100;
  return Math.abs(rate)<0.01 ? '变化不足0.01%' : (rate>0?'+':'')+budgetAmount(rate)+'%';
}
export const budgetAmount = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export const budgetPercent = (value: number | null) => value === null ? '—' : value.toFixed(1) + '%';
export const budgetSigned = (value: number) => (value >= 0.005 ? '+' : '') + budgetAmount(Math.abs(value) < 0.005 ? 0 : value);
export const budgetScenarioLabel = (kind: BudgetScenario['kind'], budgetKind: BudgetInput['kind'] = 'energy') =>
  kind === 'production' ? '生产计划情景' : budgetKind === 'carbon' ? '降碳措施情景' : '节能措施情景';
export const budgetTargetReviewRate = 80;

export function budgetProductionInsight(production: BudgetProductionComparison | null) {
  if (!production || production.previous <= 0 || production.previousIntensity <= 0) return null;
  const outputRate = (production.actual / production.previous - 1) * 100;
  const energyRate = (production.actual * production.intensity / (production.previous * production.previousIntensity) - 1) * 100;
  const intensityRate = (production.intensity / production.previousIntensity - 1) * 100;
  return {
    outputRate, energyRate, intensityRate,
    title: Math.abs(intensityRate) < 0.005 ? '账面单位产量用能基本持平'
      : intensityRate < 0 ? '账面单位产量用能有所改善' : '账面单位产量用能有所上升',
  };
}

export function budgetAnalysisStates(diagnosis: BudgetDiagnosis) {
  return {
    calculation: diagnosis.kind === 'carbon' ? (diagnosis.annual ? '年度核算已确认' : diagnosis.carbonMonthly
      ? diagnosis.budget.forecast !== null ? '能源相关排放基准试算完成' : '能源相关月度排放估算' : '年度核算待确认')
      : diagnosis.budget.complete ? '全年实绩已汇总' : diagnosis.budget.forecast !== null ? '基准试算完成' : '基准试算待补数据',
    coverage: diagnosis.budget.conditional || diagnosis.budget.firstMissingMonth !== null
      || (diagnosis.kind === 'carbon' && !diagnosis.annual && !diagnosis.carbonMonthly)
      ? '统计口径待核实' : diagnosis.carbonMonthly ? '能源相关排放估算，覆盖范围有限' : '按当前台账口径分析',
  };
}

export function budgetActualConclusion(diagnosis: BudgetDiagnosis) {
  const { budget } = diagnosis;
  const prefix = budget.conditional ? '按当前折标口径，' : '';
  const recorded = budget.recorded ?? budget.used;
  if (recorded === null) return '当前缺少可用于预算比较的实绩。';
  if (diagnosis.carbonMonthly || diagnosis.kind === 'carbon' && budget.carbonScope !== 'complete') return '已覆盖来源的已记录排放估算合计为 ' + budgetAmount(recorded) + ' ' + budget.unit + '。';
  const actual = (budget.complete ? '全年实绩 ' : '已记录实绩合计 ') + budgetAmount(recorded) + ' ' + budget.unit;
  if (budget.target === null) return prefix + actual + '，年度目标待配置。';
  if (budget.target === 0) return prefix + actual + '，年度目标为零，需先核实目标含义。';
  const comparison = recorded > budget.target ? (budget.firstMissingMonth !== null ? '至少' : '') + '已超过年度目标 ' + budgetAmount(recorded - budget.target) + ' ' + budget.unit
    : budget.firstMissingMonth !== null ? '实绩覆盖不完整，暂不判断当前预算是否正常'
      : budget.used === budget.target ? '与年度目标持平' : '尚未超过年度目标';
  return prefix + actual + '，' + comparison + '。' + (budget.firstMissingMonth !== null ? '已结月份数据仍有缺漏。' : '');
}

export function budgetScenarioConclusion(diagnosis: BudgetDiagnosis, scenario?: BudgetScenario) {
  const { budget } = diagnosis;
  const forecast = scenario?.yearEnd ?? budget.forecast;
  const gap = scenario ? scenario.gap : budget.gap;
  if (forecast === null) return diagnosis.summary;
  const label = scenario ? budgetScenarioLabel(scenario.kind, diagnosis.kind) : '基准情景';
  const boundary = budget.conditional ? '按当前折标口径，' : '';
  const comparison = diagnosis.carbonMonthly ? '使用能源排放及已登记的过程、逸散排放分摊，结果受覆盖范围限制。'
    : budget.target === 0 ? '年度目标为零，需先核实目标含义，不作常规达标判断。'
    : gap === null ? '年度目标待配置。'
    : gap > 0 ? '高于年度目标 ' + budgetAmount(gap) + ' ' + budget.unit + '，需核对后续需求和可实现的纠偏量。'
    : gap === 0 ? '与年度目标持平，需关注计划变动带来的追加用能。'
    : '低于年度目标 ' + budgetAmount(-gap) + ' ' + budget.unit + '。';
  const delta = scenario ? (scenario.reference ? '较原计划预测变化 ' : '较基准变化 ') + budgetSigned(scenario.delta) + ' ' + budget.unit + '。' : '';
  return boundary + label + '全年约 ' + budgetAmount(forecast) + ' ' + budget.unit + '，' + comparison + delta;
}

export function budgetScenarioAdvice(diagnosis: BudgetDiagnosis, scenario: BudgetScenario) {
  if (scenario.carbon) return '复核活动数据、适用因子以及情景覆盖范围。情景结果供预算比较使用。';
  const { target } = diagnosis.budget;
  if (target === null || target === 0) return '先核实年度目标及其统计边界，再判断情景对应的预算风险。';
  if (scenario.gap !== null && scenario.gap > 0) return '核对新增生产安排，评估可在剩余月份实施的节能措施；情景差额不代表已有可实现的节能量。';
  if (scenario.yearEnd / target * 100 <= budgetTargetReviewRate) return '该情景下余量仍较大，优先复核目标与经营计划的匹配程度，不将剩余额度作为增耗依据。';
  return '按所选情景跟踪生产计划和实际用能，滚动更新试算；经营控制目标另结合生产约束确定。';
}
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const difference = (a: number, b: number) => Math.abs(a - b) <= Number.EPSILON * Math.max(a, b) * 16 ? 0 : a - b;

export type MonthlyQuantiles = { p10: number[]; p50: number[]; p90: number[] };

export type BudgetModelForecast = {
  model: string; runId: string; version?: string; yearEnd: number; statistic?: 'median'; method: string;
  inputPeriod?: string; variables?: string[]; conditions?: string;
  annualInterval?: { year: number; unit: string; aggregation: string; p10: number; p50: number; p90: number };
  points?: number[];
  monthlyQuantiles?: MonthlyQuantiles;
};

export type CarbonBudgetRateKind = 'official' | 'partial' | 'reference';
export function evaluateCarbonBudgetRate(yearEnd: number | null, target: number | null, scope: 'complete' | 'partial' | 'unknown', lowerBoundVerified = false) {
  if (!isAmount(yearEnd) || !isAmount(target) || target === 0) return { rate: null, kind: null, gap: null, lowerBoundOver: null };
  const rate = yearEnd / target * 100;
  const kind: CarbonBudgetRateKind = scope === 'complete' ? 'official' : scope === 'partial' ? 'partial' : 'reference';
  return { rate, kind, gap: kind === 'official' ? difference(yearEnd, target) : null,
    lowerBoundOver: kind === 'partial' && lowerBoundVerified && yearEnd > target ? difference(yearEnd, target) : null };
}

function checkCarbonSources(input: Extract<BudgetInput, {kind:'carbon'}>) {
  const rows = input.physical?.rows ?? [];
  const inventory = input.inventory ?? [];
  const targets = input.physical?.targetSources ?? [];
  const counts = new Map<string, number>();
  for (const source of [...rows, ...inventory]) counts.set(source.id, (counts.get(source.id) ?? 0) + 1);
  const issues = new Set<string>();
  const invalid = new Set<string>();
  if (new Set(targets).size !== targets.length) issues.add('预算来源清单存在重复项');
  for (const source of [...rows, ...inventory]) {
    if (counts.get(source.id)! > 1) { issues.add(source.name + '的来源记录重复'); invalid.add(source.id); }
    if (targets.length && !targets.includes(source.id)) { issues.add(source.name + '不属于预算范围'); invalid.add(source.id); }
  }
  for (const row of rows) {
    if (row.carbonRate !== null && (!isAmount(row.carbonRate) || row.forecast?.some(value => !isAmount(value)))) {
      issues.add(row.name + '的预测量或排放因子无效');
      invalid.add(row.id);
    }
  }
  return { issues: [...issues], invalid, rows: rows.filter(row => !invalid.has(row.id)), inventory: inventory.filter(row => !invalid.has(row.id)) };
}

export function calculateBudget(input: BudgetInput, modelForecast?: BudgetModelForecast) {
  const unit = input.kind === 'energy' ? 'tce' : 'tCO₂e';
  const target = isAmount(input.target?.value) ? input.target.value : null;
  const monthlyTargetValues = input.monthlyTargetValues;
  const monthlyTargetState: 'configured' | 'missing' | 'incomplete' | 'inconsistent' = !monthlyTargetValues ? 'missing'
    : monthlyTargetValues.length !== 12 || !Array.from(monthlyTargetValues).every(isAmount) ? 'incomplete'
      : target === null || difference(sum(monthlyTargetValues.filter(isAmount)), target) !== 0 ? 'inconsistent' : 'configured';
  const validMonthlyTargets = monthlyTargetState === 'configured' ? monthlyTargetValues!.filter(isAmount) : null;
  const checked = input.kind === 'carbon' && input.physical ? checkCarbonSources(input) : undefined;
  const monthly = input.kind === 'energy' ? input : input.annual ? undefined : input.monthly;
  const sourceIssues = checked?.issues ?? [];
  const closedCount = input.closedMonths ?? 0;
  const monthlySources = input.kind === 'carbon' && checked ? input.monthly?.activitySources ?? [] : [];
  const validActivity = monthlySources.filter(source => checked?.rows.some(row => row.id === source.id && row.carbonRate !== null
      && (closedCount === 12 || row.forecast?.length === 12 - closedCount)));
  const activityIds = new Set(validActivity.map(source => source.id));
  const activityUnique = activityIds.size === validActivity.length;
  if (!activityUnique) sourceIssues.push('月度排放来源记录重复');
  if (input.physical?.targetSources?.length && monthlySources.some(source => !input.physical?.targetSources?.includes(source.id))) {
    sourceIssues.push('月度排放记录含范围外来源');
  }
  if (input.physical?.targetSources?.length && validActivity.some(source => source.activity &&
    !checked?.rows.some(row => row.id === source.id && row.carbonRate === source.activity?.rate && row.unit === source.activity?.unit))) {
    sourceIssues.push('月度排放与预测的因子或单位不一致');
  }
  const rebuildActual = input.kind === 'carbon' && checked && (sourceIssues.length || Boolean(input.physical?.targetSources?.length && input.monthly?.activitySources));
  const activityRows = validActivity.filter(source =>
    (activityUnique || validActivity.filter(row => row.id === source.id).length === 1)
    && (!source.activity || checked?.rows.some(row => row.id === source.id && row.carbonRate === source.activity?.rate && row.unit === source.activity?.unit)));
  const usableActivityIds = new Set(activityRows.map(row => row.id));
  const monthlyActual = rebuildActual ? Array.from({length:closedCount}, (_, index) => {
    const values = activityRows.map(source => source.actual[index]);
    return values.length && values.every(isAmount) ? sum(values) : null;
  }) : monthly?.actual;

  const supplementPerMonth = input.kind === 'carbon' && !input.annual
    ? sum((input.physical?.targetSources?.length ? [] : input.monthly?.annualSupplement ?? []).map(item => item.value)) / 12 : 0;
  const sources = (input.kind === 'carbon' && !input.annual ? checked?.inventory ?? input.inventory ?? [] : []).map(row => forecastSource(row,input.closedMonths ?? 0,input.year));
  const standaloneSources = Boolean(checked && !activityRows.length && sources.some(row => row.status === '正常预测'));
  const closed = standaloneSources ? Array<number>(closedCount).fill(0) : monthlyActual?.slice(0, closedCount) ?? [];
  const firstGap = closed.findIndex((value) => !isAmount(value));
  const energyActual = closed.slice(0, firstGap < 0 ? closed.length : firstGap) as number[];
  const baseCumulative = energyActual.length ? sum(energyActual) : null;
  const references = sources.filter(r => r.status === '参考估算');
  const referenceTotal = references.reduce((n,r) => n + r.value!,0);
  const targetSources = input.kind === 'carbon' ? input.physical?.targetSources : undefined;
  const scoped = !!targetSources?.length;
  const scopedSources = scoped ? sources.filter(row => row.status === '正常预测') : [];
  const baseActual = scoped && !energyActual.length && scopedSources.length ? Array<number>(closedCount).fill(0) : energyActual;
  const actual = baseActual.map((value,i) => value + supplementPerMonth + sources.reduce((n,r) => n + (r.actual[i] ?? 0),0));
  const cumulative = actual.length ? sum(actual) : null;
  const annual = input.kind === 'carbon' && isAmount(input.annual?.value) ? input.annual.value : null;
  const physicalRows = checked?.rows ?? input.physical?.rows;
  const covered = physicalRows?.filter(row => input.kind === 'energy' ? row.energyRate !== null
    : row.carbonRate !== null && (!rebuildActual || usableActivityIds.has(row.id)));
  const coveredSourceIds = [...(covered ?? []).filter(row => closedCount === 12 || row.forecast?.length === 12 - closedCount).map(row => row.id),
    ...sources.filter(row => row.status === '正常预测').map(row => row.id)];
  const expectedSources = [...coveredSourceIds, ...sources.filter(row => row.status === '经确认不涉及').map(row => row.id)];
  const missingSourceIds = targetSources?.filter(id => !expectedSources.includes(id)) ?? [];
  const missingSourceNames = missingSourceIds.map(id => input.physical?.targetSourceNames?.[id] ?? id);
  const unverified = missingSourceIds.filter(id => !input.physical?.nonNegativeSources?.includes(id));
  if (annual === null && unverified.length) sourceIssues.push('缺失来源的排放非负性待核对');
  const lowerBoundVerified = scoped && references.length === 0 && sourceIssues.length === 0 && firstGap < 0
    && coveredSourceIds.length > 0 && missingSourceIds.length > 0
    && (!(covered?.length) || Boolean(input.kind === 'carbon' && input.monthly?.activitySources && activityUnique));
  const sameBoundary = scoped && sourceIssues.length === 0 && new Set(targetSources).size === targetSources.length
    && new Set(expectedSources).size === expectedSources.length && expectedSources.length === targetSources.length
    && expectedSources.every(id => targetSources.includes(id)) && firstGap < 0;
  const partialCarbon = input.kind === 'carbon' && Boolean(input.monthly) && annual === null && !sameBoundary;
  const complete = input.kind === 'carbon' ? annual !== null : actual.length === 12;
  const used = annual ?? cumulative;
  const recordedMonths = closed.filter(isAmount);
  const recordedFromSources = sources.flatMap(source => source.actual);
  const recorded = annual ?? (recordedMonths.length || recordedFromSources.length
    ? sum(recordedMonths) + supplementPerMonth * recordedMonths.length + sum(recordedFromSources) : null);
  const previous = monthly?.previous ?? [];
  const priorWindow = sum(previous.slice(0, actual.length).filter(isAmount));
  const priorComplete = previous.length === 12 && previous.every(isAmount);
  const comparable = input.kind === 'energy' ? input.comparable : Boolean(input.monthly?.historySource.trim());
  const scale = comparable && priorComplete
    && actual.length >= 3 && actual.length < 12 && firstGap < 0 && priorWindow > 0 && (input.kind === 'energy' || baseCumulative! > 0)
    ? baseCumulative! / priorWindow : null;
  const physicalMonths = covered?.length && covered.every(row => row.forecast?.length === 12 - actual.length)
    ? Array.from({length: 12 - actual.length}, (_, i) => covered.reduce((sum, row) =>
      sum + row.forecast![i] * (input.kind === 'energy' ? row.energyRate! : row.carbonRate!), 0)) : [];
  const primaryMonths = (standaloneSources || scopedSources.length > 0) && !physicalMonths.length
    ? Array<number>(12 - closedCount).fill(0) : physicalMonths;
  const forecastMonths = input.physical ? primaryMonths.map((v,i) => v + sources.reduce((n,r) => n + (r.months[i] ?? 0),0)) : modelForecast?.points ?? modelForecast?.monthlyQuantiles?.p50 ?? (scale === null ? [] : (previous.slice(actual.length) as number[]).map((value) => value * scale + supplementPerMonth));
  const forecastRemaining = forecastMonths.length ? sum(forecastMonths) : null;
  const sourceOnly = sources.filter(r => r.value != null);
  const forecast = forecastRemaining === null || cumulative === null
    ? (sourceOnly.length ? sourceOnly.reduce((n,r) => n + r.value!,0) : null)
    : cumulative + forecastRemaining + referenceTotal;
  const yearEnd = complete || actual.length === 12 ? (used === null ? null : used + referenceTotal) : forecast;
  const carbonScope: 'complete' | 'partial' | 'unknown' | undefined = input.kind !== 'carbon' ? undefined
    : (annual !== null && input.annual?.scopeMatched !== false && (!input.physical || scoped) && sourceIssues.length === 0) || sameBoundary ? 'complete' : scoped ? 'partial' : 'unknown';
  const carbonBasis: 'complete' | 'partial' | 'unknown' = carbonScope === 'complete' ? 'complete' : lowerBoundVerified ? 'partial' : 'unknown';
  const carbonRate = carbonScope ? evaluateCarbonBudgetRate(yearEnd, target, carbonBasis, lowerBoundVerified) : undefined;
  const gap = (input.kind === 'carbon' && (carbonScope !== 'complete' || !target)) || target === null || yearEnd === null ? null : difference(yearEnd, target);
  const estimatedGap = carbonRate?.lowerBoundOver ?? null;
  const actualOver = carbonScope && carbonScope !== 'complete' || target === null || recorded === null || recorded <= target ? null : difference(recorded, target);
  const balance = carbonScope && carbonScope !== 'complete' || target === null || used === null || firstGap >= 0 ? null : difference(target, used);
  const cumulativeBudget = validMonthlyTargets && (!carbonScope || carbonScope === 'complete') && firstGap < 0 && (annual !== null || actual.length) ? sum(validMonthlyTargets.slice(0, annual !== null ? 12 : actual.length)) : null;
  const periodVariance = cumulativeBudget === null || used === null ? null : difference(used, cumulativeBudget);
  const periodExecutionRate = cumulativeBudget === null || cumulativeBudget === 0 || used === null ? null : used / cumulativeBudget * 100;
  const monthsLeft = monthly || input.kind === 'carbon' && !input.annual && input.physical ? 12 - closedCount : 0;
  const available = target !== 0 && balance !== null && monthsLeft > 0 && firstGap < 0 ? Math.max(0, balance) : null;
  const monthlyLimit = available === null ? null : available / monthsLeft;
  const forecastAmount = input.kind === 'carbon' && !complete ? yearEnd : forecast;
  const forecastRate = carbonScope && carbonScope !== 'complete' || forecastAmount === null || !target ? null : forecastAmount / target * 100;
  const warning = input.target?.warningThreshold ?? 0.95;
  const conditional = input.kind === 'energy' && input.excluded.length > 0;
  const status = target === 0 ? '零目标待核查'
    : actualOver !== null ? '已超预算'
    : target === null ? '未配置目标'
    : used === null ? '缺少可用实绩'
    : carbonRate?.lowerBoundOver != null ? '已覆盖来源预计超目标'
    : sourceIssues.length ? '排放来源待核对'
    : partialCarbon && forecast !== null ? '覆盖来源估算'
    : carbonScope === 'unknown' && complete ? '预算范围待核对'
    : complete ? (conditional ? '实际口径待核对' : '全年实际达标')
    : gap === null ? '待形成预测'
    : gap > 0 ? '预计超预算'
    : forecastRate !== null && forecastRate >= warning * 100 ? '预计接近预算'
    : forecastRate !== null && forecastRate <= budgetTargetReviewRate ? '预计余量较大'
    : conditional ? '按当前口径预计未超' : '预计未超预算';
  return {
    carbonScope, carbonRate, carbonBasis: carbonScope ? carbonBasis : undefined, lowerBoundVerified, sourceIssues, physicalRows, coveredSourceIds, missingSourceIds, missingSourceNames, targetSources, sources, referenceTotal, unit, target, actual, used, recorded, actualOver, complete, forecast, forecastMonths, forecastRemaining, scale, yearEnd, gap, estimatedGap, balance, monthsLeft, available, monthlyLimit, status,
    monthlyTargetState, cumulativeBudget, periodVariance, periodExecutionRate,
    gapRate: gap === null || !target ? null : gap / target * 100,
    forecastRate, conditional,
    baselineMonthly: forecastRemaining === null ? null : forecastRemaining / monthsLeft,
    usedRate: carbonScope && carbonScope !== 'complete' || used === null || !target || firstGap >= 0 ? null : used / target * 100,
    firstMissingMonth: firstGap < 0 ? null : firstGap + 1,
  };
}
