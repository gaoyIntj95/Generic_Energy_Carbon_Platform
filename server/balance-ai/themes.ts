import {
  balanceAllocationRows, isApplicableBenchmark, type BalanceAnalysis, type BalanceDiagnosis, type BalanceFacts,
  type BalanceIntensity, type BalanceObjectFacts, type BalanceOptimizationOpportunity, type BalanceTheme,
} from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { annualIntensityTotals, buildAnnualComparison, intensityFinding } from './diagnosis.ts';

type Basis = BalanceTheme['basis'];
type Point = BalanceIntensity['months'][number];
const pct = (value: number, base: number) => base > 0 ? (value - base) / base * 100 : null;
const format = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const usable = (point?: Pick<Point, 'energy' | 'output'>) => point && Number.isFinite(point.output) && point.output > 0
  && Number.isFinite(point.energy) && point.energy >= 0;
const byId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function theme(facts: BalanceFacts, object: Pick<BalanceObjectFacts, 'id' | 'name'>, kind: BalanceTheme['kind'],
  metricId: string, metric: string, unit: string, basis: Basis, periodLabel: string, sourceIds: string[]): BalanceTheme {
  const { year, month, grain } = facts.period;
  return {
    id: JSON.stringify([object.id, kind, metricId, year, grain, month, basis, periodLabel]),
    kind, objectId: object.id, object: object.name, metricId, metric, unit, period: facts.period, basis, periodLabel,
    boundary: object.name + ' · ' + metric, primaryChart: 'metrics', sourceIds: [...new Set(sourceIds)].sort(),
    findingIds: [], observationIds: [], metrics: [], conclusion: '', check: '', limitation: '',
  };
}

function comparisons(facts: BalanceFacts, object: BalanceObjectFacts, metric: BalanceIntensity) {
  const { year, month, grain } = facts.period;
  const pairs: Array<{ current: Point; previous: Point; basis: Basis; label: string }> = [];
  if (grain === 'year') {
    const annual = buildAnnualComparison({ ...facts, objects: [{ ...object, intensity: metric }] });
    if (annual) pairs.push({ current: { ...annual.current, month: annual.throughMonth },
      previous: { ...annual.previous, month: annual.throughMonth }, basis: 'annual-comparable',
      label: `${year}年与${year - 1}年1—${annual.throughMonth}月同期` });
    return pairs;
  }
  const point = (rows: Point[] | undefined, m: number) => {
    const matches = rows?.filter(p => p.month === m);
    return matches?.length === 1 ? matches[0] : undefined;
  };
  const current = point(metric.months, month);
  if (!current || !usable(current)) return pairs;
  const add = (previous: Point | undefined, basis: Basis, label: string) => {
    if (previous && usable(previous) && previous.basisVersion === current.basisVersion)
      pairs.push({ current, previous, basis, label });
  };
  const priorYear = metric.annualBaseline?.months;
  add(month === 1 ? point(priorYear, 12) : point(metric.months, month - 1), 'previous-month',
    `${year}年${month}月较${month === 1 ? year - 1 : year}年${month === 1 ? 12 : month - 1}月`);
  add(point(priorYear, month), 'prior-year', `${year}年${month}月较${year - 1}年${month}月`);
  return pairs;
}

function intensityThemes(facts: BalanceFacts, object: BalanceObjectFacts, metric: BalanceIntensity) {
  const tce = metric.unit.startsWith('tce/');
  return comparisons(facts, object, metric).map(({ current, previous, basis, label }) => {
    const crossYear = basis !== 'previous-month' || current.month === 1;
    const id = metric.metricId ?? metric.name;
    const item = theme(facts, object, tce ? 'decomposition' : 'intensity', id, metric.name, metric.unit, basis, label,
      [...metric.sourceIds, ...(crossYear ? metric.annualBaseline?.sourceIds ?? [] : [])]);
    const now = current.energy / current.output;
    const before = previous.energy / previous.output;
    item.boundary += ' · ' + metric.denominatorName + (current.basisVersion ? ' · ' + current.basisVersion : '');
    item.comparison = { current: { energy: current.energy, output: current.output },
      previous: { energy: previous.energy, output: previous.output } };
    item.metrics = [
      { label: metric.denominatorName + '变化', value: pct(current.output, previous.output), unit: '%' },
      { label: tce ? '综合能耗变化' : '指标分子变化', value: pct(current.energy, previous.energy), unit: '%' },
      { label: metric.name + '变化', value: pct(now, before), unit: '%' },
    ];
    item.conclusion = object.name + '的' + metric.name + (now > before ? '上升' : now < before ? '下降' : '持平') + '。';
    item.check = '核对同一产品或供能介质的业务量、运行时长和用能记录。';
    item.limitation = '现场原因与措施效果需用可比工况验证。';
    item.bars = { title: metric.name, unit: metric.unit, rows: [{ label: '基期', value: before }, { label: '本期', value: now }] };
    if (!tce) return item;
    const detail = !crossYear ? intensityFinding({ ...object, intensity: metric }, current.month) : undefined;
    const scale = (current.output - previous.output) * before;
    const intensity = current.output * (now - before);
    const net = current.energy - previous.energy;
    item.decomposition = { scale, intensity, net };
    item.explanation = `规模贡献 ${format(scale)} tce，强度贡献 ${format(intensity)} tce，净变化 ${format(net)} tce。`;
    item.bars = { title: '综合能耗变化分解', unit: 'tce', rows: [
      { label: '规模贡献', value: scale }, { label: '强度贡献', value: intensity }, { label: '净变化', value: net },
    ] };
    const quantity = metric.denominatorName.startsWith(object.name) ? metric.denominatorName : object.name+'的'+metric.denominatorName;
    item.conclusion = `${quantity}${direction(current.output - previous.output)}，综合能耗${direction(net)}，${metric.name}${direction(now - before)}。`;
    if (detail?.energyContributions.length === object.consumption.length && object.consumption.length) {
      const changes = object.consumption.flatMap(e => {
        const start = e.months.find(p => p.month === previous.month && p.closed);
        const end = e.months.find(p => p.month === current.month && p.closed);
        if (start?.physicalAmount == null || end?.physicalAmount == null || start.standardCoalAmount == null || end.standardCoalAmount == null) return [];
        return [{ energyId: e.energyTypeId, name: e.name, unit: e.unit, previous: start.physicalAmount,
          current: end.physicalAmount, standardCoalChange: end.standardCoalAmount - start.standardCoalAmount }];
      });
      if (changes.length === object.consumption.length) {
        item.energyChanges = changes.sort((a,b) => byId(a.energyId,b.energyId));
        item.sourceIds = [...new Set([...item.sourceIds, ...object.consumption.flatMap(e => e.sourceIds)])].sort();
        const drivers = changes.filter(e => e.standardCoalChange !== 0);
        if (drivers.length === 1 && net !== 0) item.explanation += '净变化来自' + drivers[0].name + '。';
      }
    }
    if (detail) {
      item.check = detail.action;
      const own = detail.report.opportunity;
      if (own && item.energyChanges?.some(e => e.standardCoalChange > 0) && intensity > 0) {
        item.opportunity = { condition: own.condition, measure: own.measure,
          evaluation: metric.productBased
            ? '选择同类产品、相近产量和可比工况，复测单位产品能耗和总用能量，并记录运行时长。'
            : `选择${metric.denominatorName}和运行负荷接近的时段，复测${metric.name}和总用能量，并记录运行时长。` };
      }
    }
    return item;
  });
}

function direction(delta: number) {
  return delta > 0 ? '上升' : delta < 0 ? '下降' : '持平';
}

function buildOptimizationOpportunities(themes: BalanceTheme[], facts: BalanceFacts): BalanceOptimizationOpportunity[] {
  const evidenceByMetric = new Map<string, BalanceTheme[]>();
  for (const item of themes) {
    if (!(item.comparison || item.kind === 'benchmark') || !item.sourceIds.length) continue;
    const key = JSON.stringify([item.objectId, item.metricId, item.unit]);
    const evidence = evidenceByMetric.get(key) ?? [];
    evidence.push(item);
    evidenceByMetric.set(key, evidence);
  }
  const groups = new Map<string, Array<{ opportunity: BalanceOptimizationOpportunity; impact: number; priority: number }>>();
  const nameCounts = new Map<string, number>();
  for (const object of facts.objects) nameCounts.set(object.name, (nameCounts.get(object.name) ?? 0) + 1);
  if (facts.periodState === 'open' && facts.period.grain === 'month') return [];
  const { relativePercent, impactTce } = facts.analysisRules?.opportunityMateriality ?? { relativePercent: 1, impactTce: 5 };
  const material = (entry: BalanceTheme, absoluteTce?: number) => entry.findingIds.length > 0
    || (entry.metrics[2]?.value ?? 0) >= relativePercent - 1e-9
    || (absoluteTce ?? 0) >= impactTce - 1e-9;
  for (const evidence of evidenceByMetric.values()) {
    const target = evidence.find(item => item.kind === 'benchmark' && (item.metrics[2]?.value ?? 0) > 0);
    const comparisons = evidence.filter(item => item.comparison).sort((left, right) =>
      Number(right.basis === 'previous-month') - Number(left.basis === 'previous-month') || byId(left.id, right.id));
    const worsening = comparisons.find(item => (item.metrics[2]?.value ?? 0) > 0);
    const candidate = target ?? worsening;
    if (!candidate) continue;
    const [energyUnit, outputUnit] = candidate.unit.split('/');
    const object = facts.objects.find(entry => entry.id === candidate.objectId);
    const intensity = (object?.intensityMetrics ?? (object?.intensity ? [object.intensity] : []))
      .find(metric => (metric.metricId ?? metric.name) === candidate.metricId && metric.unit === candidate.unit);
    const benchmark = object?.benchmarks?.find(b => b.id === candidate.metricId && b.unit === candidate.unit);
    const actual = target?.metrics[0]?.value;
    const goal = target?.metrics[1]?.value;
    const currentPoints = intensity?.months.filter(point => point.month === facts.period.month) ?? [];
    const annualThroughMonth = benchmark?.annualCoverage?.throughMonth ?? 0;
    const annualTotals = annualThroughMonth ? annualIntensityTotals(intensity?.months ?? [], annualThroughMonth) : undefined;
    const current = facts.period.grain === 'year'
      ? annualTotals?.total : currentPoints.length === 1 ? currentPoints[0] : undefined;
    const targetScenario = energyUnit && outputUnit && target && benchmark?.direction === 'low'
      && actual != null && goal != null && actual > goal && current && usable(current)
      && Math.abs(current.energy / current.output - actual) <= Math.abs(actual) * 1e-9
      && Number.isFinite((actual - goal) * current.output)
      ? { amount: (actual - goal) * current.output, unit: energyUnit, output: current.output, outputUnit,
        periodLabel: facts.period.grain === 'year' ? `${facts.period.year} 年 1—${annualThroughMonth} 月` : undefined } : undefined;
    const component = (entry: BalanceTheme) => entry.energyChanges
      ?.filter(energy => energy.current > energy.previous && energy.previous > 0 && energy.standardCoalChange > 0
        && entry.comparison && (pct(energy.current / entry.comparison.current.output, energy.previous / entry.comparison.previous.output) ?? 0) > 0)
      .sort((a, b) => b.standardCoalChange - a.standardCoalChange || byId(a.energyId, b.energyId))[0];
    const qualifiedTarget = target && (target.findingIds.length > 0 || targetScenario)
      && material(target, targetScenario?.unit === 'tce' ? targetScenario.amount : undefined) ? target : undefined;
    const qualifiedHistory = comparisons.find(entry => (entry.metrics[2]?.value ?? 0) > 0
      && (entry.findingIds.length > 0 || component(entry)) && material(entry, entry.decomposition?.intensity));
    const item = qualifiedTarget ?? qualifiedHistory;
    if (!item) continue;
    const specific = qualifiedHistory?.opportunity;
    const focusEnergy = item === qualifiedHistory ? component(item) : undefined;
    const focus = focusEnergy?.name === '电力' ? '电力单耗' : focusEnergy ? focusEnergy.name + '单耗' : undefined;
    const pair = item.comparison;
    const metrics = item.kind === 'benchmark' ? item.metrics.map((metric, i) => ({ ...metric, assessChange: i === 2 }))
      : [{ ...item.metrics[2], assessChange: true }, ...(pair && focusEnergy ? [
        { label: focus + '变化', value: pct(focusEnergy.current / pair.current.output, focusEnergy.previous / pair.previous.output), unit: '%', assessChange: true },
        { label: focusEnergy.name === '电力' ? '用电量变化' : focusEnergy.name + '用量变化',
          value: focusEnergy.current - focusEnergy.previous, unit: focusEnergy.unit },
      ] : item.metrics.slice(0, 2))];
    const status = qualifiedTarget ? '可比较评估' : '待补现场证据';
    const priority = item.findingIds.length ? 0 : qualifiedTarget ? 1 : 2;
    const objectLabel = object && (nameCounts.get(item.object) ?? 0) > 1
      ? `${object.name}（${object.parent}，${object.id}）` : item.object;
    const title = objectLabel + ' · ' + item.metric + (qualifiedTarget ? '目标差距' : '改善机会');
    const opportunity: BalanceOptimizationOpportunity = {
      themeId: item.id,
      evidenceThemeIds: [item.id, ...evidence.filter(entry => entry.id !== item.id).map(entry => entry.id).sort(byId)],
      title,
      unit: item.unit,
      status,
      presentation: { productBased: intensity?.productBased ?? false, focus, metrics },
      owner: intensity?.productBased ? '生产与能源管理人员' : '用能单元与能源管理人员',
      check: item.check,
      condition: intensity && !intensity.productBased
        ? `取得同一计量范围内的${intensity.denominatorName}、用能量和运行时长记录，确认供用需求和设备允许运行范围。`
        : specific?.condition ?? '取得同对象、同统计边界的用能、业务量和运行时长记录，确认工况与生产约束。',
      measure: specific?.measure ?? '定位单位能耗偏高的工序或时段。若核实存在可避免的低负荷、待机或供用不匹配，再评估相应安排。',
      evaluation: specific?.evaluation ?? '在可比业务量、设备工况和质量要求下复测该指标，同时核对总用量和运行时长。',
      targetScenario: qualifiedTarget ? targetScenario : undefined,
    };
    const key = JSON.stringify([priority, item.metricId, item.unit, item.basis, item.periodLabel]);
    const group = groups.get(key) ?? [];
    group.push({ opportunity, impact: item.metrics[2]?.value ?? 0, priority });
    groups.set(key, group);
  }
  const comparableGroups = [...groups.values()].map(group => group.sort((left, right) =>
    right.impact - left.impact || byId(left.opportunity.themeId, right.opportunity.themeId)));
  return comparableGroups.sort(([left], [right]) =>
    left.priority - right.priority
      || byId(left.opportunity.themeId, right.opportunity.themeId))
    .flatMap(group => group.map(({ opportunity }) => opportunity));
}

export function buildBalanceAnalysis(facts: BalanceFacts, diagnosis: BalanceDiagnosis): BalanceAnalysis {
  const themes: BalanceTheme[] = [];
  const { year, month, grain } = facts.period;
  const period = grain === 'month' ? `${year}年${month}月` : `${year}年度`;
  const formal = new Map(diagnosis.highlights.flatMap(h => h.reportFindings ?? []).map(f => [f.findingId, f.triggerBasis]));
  const observed = new Map(diagnosis.observations?.map(o => [o.finding.findingId, o.finding.triggerBasis]));
  function add(item: BalanceTheme, ...ids: string[]) {
    item.primaryChart = item.bars ? 'bars' : item.trend ? 'trend' : 'metrics';
    item.findingIds = ids.filter(id => formal.get(id) === item.basis);
    item.observationIds = ids.filter(id => observed.get(id) === item.basis);
    themes.push(item);
  }
  const objects = facts.periodState === 'future' ? [] : facts.objects.filter(o => o.kind === '一级用能单元');
  for (const object of objects) {
    const blocked = new Set(object.blockers?.map(b => b.metricId));
    for (const metric of object.intensityMetrics ?? (object.intensity ? [object.intensity] : [])) {
      const id = metric.metricId ?? metric.name;
      if (blocked.has(id)) continue;
      for (const item of intensityThemes(facts, object, metric)) add(item, JSON.stringify([object.id, 'intensity', id]));
    }
    for (const b of object.benchmarks ?? []) {
      if (!b.sourceIds.length || !isApplicableBenchmark(facts, b) || blocked.has(b.id) || !Number.isFinite(b.actual) || !Number.isFinite(b.target) || b.target <= 0) continue;
      const item = theme(facts, object, 'benchmark', b.id, b.name, b.unit, 'target', (b.annualCoverage ? `${year}年1—${b.annualCoverage.throughMonth}月` : period) + ' · ' + (b.sourceLabel ?? '适用目标'), b.sourceIds);
      const gap = (b.actual - b.target) / b.target * 100 * (b.direction === 'low' ? 1 : -1);
      item.metrics = [{ label: '实绩', value: b.actual, unit: b.unit }, { label: '目标', value: b.target, unit: b.unit },
        { label: '不利偏差', value: gap, unit: '%' }];
      item.bars = { title: b.name + '实绩与目标', unit: b.unit, rows: [{ label: '实绩', value: b.actual }, { label: '目标', value: b.target }] };
      item.conclusion = object.name + '的' + b.name + (gap > 0 ? '未达适用目标，不利差距为' + format(gap) + '%。' : '已达适用目标。');
      item.check = '复核目标适用范围及实绩口径。';
      item.limitation = '单期目标差距不能证明持续偏离或实际节能量。';
      add(item, JSON.stringify([object.id, 'benchmark', b.id]));
    }
    for (const energy of object.consumption) {
      const points = energy.months.filter(p => p.closed && p.physicalAmount !== null && Number.isFinite(p.physicalAmount)
        && (grain === 'year' || p.month <= month)).sort((a,b) => a.month-b.month);
      const findings = diagnosis.highlights.find(h => h.objectId === object.id)?.reportFindings ?? [];
      const hits = findings.filter(f => ['偏高','偏低'].some(dir => f.findingId === JSON.stringify([object.id,'consumption',energy.energyTypeId,dir])));
      const current = points.find(p => p.month === month);
      const previous = points.find(p => p.month === month - 1);
      for (const representative of hits) {
        const label = period + ' · ' + representative.title + ' · 有效月均值（含被检月）';
        const item = theme(facts, object, 'consumption', energy.energyTypeId, energy.name, energy.unit, 'valid-month-average', label, energy.sourceIds);
        item.metrics = representative.metrics ?? [];
        item.trend = representative.trend;
        item.conclusion = object.name + '：' + representative.affectedMonths?.join('、') + '月' + representative.title + '。';
        item.check = representative.action;
        if (representative.opportunity) item.opportunity = { condition: representative.opportunity.condition, measure: representative.opportunity.measure,
          evaluation: '在相同供用边界和可比负荷下比较用量，同时核对服务水平。' };
        item.limitation = representative.limitation;
        add(item, ...representative.findingId ? [representative.findingId] : []);
      }
      if (grain === 'year' ? energy.annual || points.length : current) {
        const basis = grain === 'month' && previous ? 'previous-month' : 'recorded';
        const months = energy.annual?.months ?? points.map(p => p.month);
        const coverage = energy.annual?.hasAnnualEntry ? '年度记录' : months.join('、') + '月有效记录';
        const label = basis === 'previous-month' ? period + '较上月' : period + (grain === 'year' ? ' · ' + coverage : '有效记录');
        const item = theme(facts, object, 'consumption', energy.energyTypeId, energy.name, energy.unit, basis, label, energy.sourceIds);
        const amount = grain === 'year' ? energy.annual?.amount ?? points.reduce((sum,p) => sum + p.physicalAmount!,0) : current!.physicalAmount!;
        item.metrics = [{ label:'已记录用量',value:amount,unit:energy.unit }];
        if (basis === 'previous-month') item.metrics.push({label:'较上月变化',value:amount - previous!.physicalAmount!,unit:energy.unit});
        item.conclusion = object.name + period + energy.name + '已记录 ' + format(amount) + ' ' + energy.unit + '。';
        item.check = '核对用量与业务负荷的对应关系。';
        if (points.length > 1 && !energy.annual?.hasAnnualEntry) item.trend = {title:energy.name+'消费趋势',unit:energy.unit,
          points:points.map(p => ({month:p.month,value:p.physicalAmount!}))};
        item.limitation = '消费变化的运行原因需核对负荷及计量记录。';
        add(item);
      }
    }
  }
  const allocationRows = balanceAllocationRows(facts);
  for (const row of facts.periodState === 'future' ? [] : allocationRows) {
    const gap = row.unallocated - row.overAllocated;
    const available = row.distributed + gap;
    if (!row.sourceIds.length || ![gap,available,row.distributed].every(Number.isFinite)) continue;
    const item = theme(facts,{id:'enterprise',name:'全企业'},'allocation',row.energyTypeId,row.name,row.unit,'allocation',(row.coverageMonths ? `${year}年${row.coverageMonths.join('、')}月累计 · ` : period) + '厂内可分配与一级分配',row.sourceIds);
    item.metrics = [{ label:'厂内可分配',value:available,unit:row.unit },{label:'一级已分配',value:row.distributed,unit:row.unit},{label:'分配差额',value:gap,unit:row.unit}];
    item.bars = { title:row.name+'分配',unit:row.unit,rows:item.metrics.slice(0,2).map(m=>({label:m.label,value:m.value!})) };
    const history = facts.allocations.flatMap(entry => {
      const record = entry.rows.find(r => r.energyTypeId === row.energyTypeId && r.unit === row.unit);
      if (!record || grain === 'month' && entry.month > month) return [];
      return [{ month: entry.month, value: record.unallocated - record.overAllocated, sources: record.sourceIds }];
    }).sort((a,b) => a.month-b.month);
    if (grain === 'month' && history.length > 1) {
      item.trend = { title: row.name+'分配差额趋势', unit:row.unit, points:history.map(({month,value})=>({month,value})) };
      item.sourceIds = [...new Set([...item.sourceIds,...history.flatMap(p=>p.sources)])].sort();
    }
    item.conclusion = row.name + (gap === 0 ? '分配已闭合。' : (gap > 0 ? '待分配 ' : '超分配 ') + format(Math.abs(gap))+' '+row.unit+'。');
    item.check = '逐项比对同期间总表、一级分表与外供记录。';
    item.limitation = '分配差额的支路归属与实际损耗待核实。';
    if (gap) item.opportunity = { condition:'取得同边界、同期间的可追溯单据。',measure:'核准后补齐能源去向并复算。',evaluation:'检查已解释差额能否追溯至单据及剩余待核差额。' };
    add(item,JSON.stringify(['enterprise','allocation',row.energyTypeId]));
  }
  const analysis = selectThemes(themes, diagnosis);
  return {
    ...analysis,
    optimizationOpportunities: buildOptimizationOpportunities(analysis.themes, facts),
    allocationReviewThemeIds: analysis.themes.filter(item => item.kind === 'allocation' && item.opportunity).map(item => item.id),
  };
}

function selectThemes(themes: BalanceTheme[], diagnosis: BalanceDiagnosis): BalanceAnalysis {
  const preferredBasis = (t: BalanceTheme) => t.basis !== 'prior-year' || !themes.some(other =>
    other.objectId === t.objectId && other.metricId === t.metricId && other.kind === t.kind && other.basis === 'previous-month');
  const grouped = new Map<string, Array<{ t: BalanceTheme; priority: number; reason: string; impact: number }>>();
  for (const t of themes) {
    const delta = t.metrics.at(-1)?.value ?? 0;
    const preferred = preferredBasis(t);
    const benchmark = t.kind === 'benchmark' && delta > 0;
    const decision = benchmark && (t.findingIds.length > 0 || themes.some(other =>
      other.objectId === t.objectId && other.metricId === t.metricId && other.unit === t.unit && other.comparison && preferredBasis(other) &&
      (other.metrics.at(-1)?.value ?? 0) * (t.metrics[0].value! > t.metrics[1].value! ? 1 : -1) < 0));
    const changed = t.decomposition ? !!(t.decomposition.scale || t.decomposition.intensity) :
      t.kind === 'benchmark' ? delta > 0 : t.kind === 'consumption' ? t.basis !== 'recorded' && !!delta : !!delta;
    let reason = '可核对的本期读数';
    let priority = 4;
    if (decision) { priority = 0; reason = '适用目标存在有明确核查依据的差距'; }
    else if (t.kind === 'allocation' && t.findingIds.length && t.opportunity) { priority = 1; reason = '分配差额达到已配置的核查条件，可定位治理边界'; }
    else if (preferred && changed && t.decomposition && (t.energyChanges?.length || t.basis === 'annual-comparable')) {
      priority = 1; reason = '有效复盘基期可分离规模和强度贡献，并有分品种或年度同期总量佐证';
    }
    else if (changed && (t.opportunity || t.findingIds.length)) { priority = 2; reason = '变化具有明确的后续核查或治理路径'; }
    else if (changed) { priority = 3; reason = '同口径证据可说明本期变化或差距'; }
    if (!preferred) priority = 5;
    const group = JSON.stringify([priority, t.kind, t.unit, t.metricId, t.basis, t.periodLabel]);
    const members = grouped.get(group) ?? [];
    members.push({ t, priority, reason, impact: Math.abs(t.decomposition?.intensity ?? delta) });
    grouped.set(group, members);
  }
  const groups = [...grouped.values()];
  for (const members of groups) members.sort((a,b) => b.impact-a.impact || byId(a.t.id,b.t.id));
  groups.sort(([a],[b]) => a.priority-b.priority || Number(!!b.t.opportunity)-Number(!!a.t.opportunity) || byId(a.t.id,b.t.id));
  const candidates = groups.flat();
  const primary = candidates[0];
  const topicGroups = new Map<string,BalanceTheme[]>();
  const opportunities = new Map<string,string>();
  for (const candidate of candidates) {
    const { t } = candidate;
    if (candidate === primary || candidate.priority <= 2) {
      const family = t.comparison || t.kind === 'benchmark' ? 'efficiency' : t.kind;
      const key = JSON.stringify([t.objectId,t.metricId,t.unit,family]);
      const members = topicGroups.get(key) ?? [];
      members.push(t);
      topicGroups.set(key,members);
    }
    if (t.opportunity) {
      const key = JSON.stringify([t.objectId,t.metricId,t.unit,t.sourceIds,t.opportunity]);
      if (!opportunities.has(key)) opportunities.set(key,t.id);
    }
  }
  const topics = [...topicGroups.values()];
  return { primaryThemeId: primary?.t.id, selectionReason: primary?.reason ?? (diagnosis.review?.gaps[0]?.action || '缺少有效分析数据'),
    themes: candidates.map(c=>c.t), topicIds:topics.map(([first])=>first.id),
    topicEvidenceThemeIds:Object.fromEntries(topics.map(([first,...rest])=>[first.id,rest.map(t=>t.id)])),
    opportunityThemeIds:[...opportunities.values()] };
}
