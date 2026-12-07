import type {
  BalanceAnnualComparison, BalanceDiagnosis, BalanceFacts, BalanceHighlight, BalanceIntensity, BalanceIssue, BalanceObjectFacts, BalanceReportFinding,
} from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { balanceAllocationRows, balanceOpportunityQuestion, isApplicableBenchmark } from '../../src/modules/energy-efficiency/balanceAiContract.ts';
import { analyzeConsumptionMonths } from '../../src/mocks/energyConsumptionFluctuation.ts';

const number = (value: number, digits = 2) => value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
const signed = (value: number, digits = 2) => `${value > 0 ? '+' : ''}${number(value, digits)}`;
const percent = (current: number, previous: number) => previous > 0
  ? `${signed((current / previous - 1) * 100, 2)}%` : '基期为零，无法计算变化率';
const sources = (ids: string[]) => ids.length ? `来源记录 ${ids.join('、')}。` : '';
function monthRanges(months: number[]) {
  const ranges: Array<{ start: number; end: number }> = [];
  for (const month of months) {
    const last = ranges.at(-1);
    if (last && month === last.end + 1) last.end = month;
    else ranges.push({ start: month, end: month });
  }
  return ranges.map(({ start, end }) => start === end ? String(start) : `${start}–${end}`).join('、');
}

const annualBasis = (annual: NonNullable<BalanceObjectFacts['consumption'][number]['annual']>) =>
  annual.hasAnnualEntry ? '年度补录'
    : annual.months.length === 12 ? '全年月度汇总' : `${monthRanges(annual.months)} 月累计`;

function consumptionPoints(profile: BalanceObjectFacts['consumption'][number]) {
  return profile.months.flatMap((point) => point.closed && point.physicalAmount !== null
    && Number.isFinite(point.physicalAmount) && point.physicalAmount >= 0 ? [{ month: point.month, value: point.physicalAmount }] : []);
}

export function buildBalanceReview(facts?: BalanceFacts): NonNullable<BalanceDiagnosis['review']> {
  type Reading = NonNullable<NonNullable<BalanceDiagnosis['review']>['readings']>['rows'][number];
  const checks: string[] = [];
  const gaps: NonNullable<BalanceDiagnosis['review']>['gaps'] = [];
  const objects = (facts?.objects ?? []).filter((item) => item.id === 'enterprise' || item.kind === '一级用能单元');
  const units = objects.filter((item) => item.kind === '一级用能单元');
  const isMonthly = facts?.period.grain === 'month';
  const selectedMonth = isMonthly ? facts?.period.month : undefined;
  const pointIsUsable = (point: BalanceObjectFacts['consumption'][number]['months'][number]) =>
    point.closed && point.physicalAmount !== null && Number.isFinite(point.physicalAmount) && point.physicalAmount >= 0;
  const reported = objects.map((object) => ({
    objectId: object.id,
    object: object.name,
    rows: object.consumption.flatMap<Reading>((profile) => {
      if (!isMonthly && profile.annual) return [{
        energy: profile.name, unit: profile.unit, amount: profile.annual.amount, basis: annualBasis(profile.annual),
      }];
      if (facts?.period.grain === 'year' && facts.annualAllocations) return [];
      const records = profile.months.filter(pointIsUsable);
      const current = selectedMonth ? records.find((point) => point.month === selectedMonth) : records.at(-1);
      if (!current || current.physicalAmount === null) return [];
      const previous = selectedMonth ? records.find((point) => point.month === selectedMonth - 1) : undefined;
      return [{ energy: profile.name, unit: profile.unit, month: current.month, amount: current.physicalAmount,
        previous: previous?.physicalAmount ?? undefined }];
    }),
  })).filter((object) => object.rows.length);
  const selected = reported.find((item) => item.objectId === 'enterprise') ?? reported[0];
  const visibleRows = selected?.rows.slice(0, 3);
  const sharedBasis = visibleRows?.[0]?.basis;
  const readings = selected && visibleRows && {
    object: selected.object,
    rows: visibleRows,
    basis: sharedBasis && visibleRows.every((row) => row.basis === sharedBasis) ? sharedBasis : undefined,
  };
  if (!readings) gaps.push({
    label: isMonthly ? '本期有效月度能源记录不足' : '可用于展示的年度能源记录不足',
    action: '在能源数据中核对企业或一级单元的月份、能源品种与记录。年度补录可用于适用的年度分析。',
  });

  const checkedAllocation = facts && facts.periodState !== 'future' ? balanceAllocationRows(facts).filter(row => row.sourceIds.length > 0) : [];
  if (checkedAllocation.length) checks.push(`能源分配核对覆盖 ${checkedAllocation.length} 个能源品种`);
  const benchmarkUnits = facts?.periodState !== 'future' && facts ? units.filter(object => object.benchmarks?.some(benchmark =>
    isApplicableBenchmark(facts, benchmark) && Number.isFinite(benchmark.actual) && benchmark.target > 0
    && benchmark.sourceIds.length && !object.blockers?.some(blocker => blocker.metricId === benchmark.id))) : [];
  if (benchmarkUnits.length) checks.push(`能效对标覆盖 ${benchmarkUnits.length}/${units.length} 个一级单元`);
  if (!units.length || benchmarkUnits.length < units.length) gaps.push({
    label: '对标覆盖有限',
    action: '在能效对标中核对适用目标和当期指标，配置齐全后可比较实际值与目标。',
  });
  if (!facts?.ruleCoverage?.units || facts.ruleCoverage.intensityTrend < facts.ruleCoverage.units) gaps.push({
    label: '能耗指标变化覆盖有限',
    action: '核对同一对象、同一口径的能耗、基期和适用运营分母，齐全后可比较指标变化。',
  });
  if (facts?.period.grain === 'year' && facts.periodState !== 'future') {
    for (const row of facts.annualAllocations ?? []) {
      if (!checkedAllocation.includes(row)) gaps.push({ label: `${row.name} · 年度分配覆盖期待核对`,
        action: '核对总表、一级分表、转换及外供台账的统计月份，确认覆盖一致后再判断分配差额。' });
    }
    for (const object of units) {
      for (const benchmark of object.benchmarks ?? []) {
        if (isApplicableBenchmark(facts, benchmark)) continue;
        gaps.push({ label: `${object.name} · ${benchmark.name}对标依据待核对`,
          action: '确认对标实绩的覆盖月份及目标对该期间的适用性，再比较目标差距。' });
      }
      for (const metric of object.intensityMetrics ?? (object.intensity ? [object.intensity] : [])) {
        const through = facts.annualThroughMonth ?? metric.annualBaseline?.throughMonth ?? 12;
        if (!through) continue;
        const period = `1—${through} 月`;
        const current = annualIntensityTotals(metric.months, through);
        const baseline = metric.annualBaseline;
        const previous = baseline && annualIntensityTotals(baseline.months, through);
        const actions = [];
        if (current.missing.length) actions.push(`核对 ${facts.period.year} 年 ${monthRanges(current.missing)} 月的用能和业务量台账`);
        if (!baseline) actions.push(`核对 ${facts.period.year - 1} 年 ${period} 的同范围用能和业务量台账`);
        else if (previous?.missing.length) actions.push(`核对 ${facts.period.year - 1} 年 ${monthRanges(previous.missing)} 月的用能和业务量台账`);
        else if (previous?.total?.energy === 0) actions.push('上年同期能耗为 0，无法计算强度变化率');
        const periodsDiffer = baseline && (baseline.throughMonth !== through || metric.months.some(point => point.month <= through
          && baseline.months.some(base => base.month === point.month && base.basisVersion !== point.basisVersion)));
        if (current.boundaryChanged || previous?.boundaryChanged || periodsDiffer) {
          actions.push('核对两年比较月份及计量边界');
        }
        if (actions.length) gaps.push({ label: `${object.name} · ${metric.name}年度比较暂不可用`, action: actions.join('。') + '。' });
      }
    }
  }
  if (facts && facts.periodState !== 'future') {
    const fluctuationUnits = units.filter((object) => object.consumption.some((profile) => {
      const months = profile.months.filter((point) => !selectedMonth || point.month <= selectedMonth);
      return analyzeConsumptionMonths(months).months.some((point) => (!selectedMonth || point.month === selectedMonth)
        && pointIsUsable(point) && Number.isFinite(point.deviation));
    }));
    if (fluctuationUnits.length) checks.push(`消费波动覆盖 ${fluctuationUnits.length}/${units.length} 个一级单元`);
    if (!units.length || fluctuationUnits.length < units.length) gaps.push({
      label: '消费波动覆盖有限',
      action: '核对本期用量和至少 3 个已结束的有效月份，均值大于 0 时可进行比较。',
    });
  }
  return { status: checks.length ? 'checked' : 'insufficient', checks, gaps, readings };
}

export function buildReportContext(facts: BalanceFacts, issues: BalanceIssue[]) {
  const { grain, month, year } = facts.period;
  const enterprise = facts.objects.find((object) => object.id === 'enterprise');
  const selected = new Set(issues.map((issue) => issue.objectId).filter(Boolean));
  const profiles = facts.objects.filter((object) => selected.has(object.id)).flatMap((object) => object.consumption);
  const reported = profiles.filter((profile) => profile.months.some((point) =>
    point.month === month && point.closed && point.physicalAmount !== null)).length;
  const coverage = grain === 'month'
    ? `${year} 年 ${month} 月月报。${profiles.length ? `本期重点对象有 ${reported}/${profiles.length} 项能源品种与对象组合具备有效消费台账。历史比较按各指标的有效月份计算。` : '按已取得的台账分析，重点对象的消费覆盖需结合各项依据检查。'}`
    : `${year} 年度分配结果取自年度能流台账。月度趋势和用量累计只覆盖已结束且有效填报的月份，累计期间以台账标注为准。`;
  const boundaries: string[] = [];
  if (grain === 'month') {
    const current = facts.allocations.find((entry) => entry.month === month);
    for (const row of current?.rows ?? []) {
      if (!row.unallocated && !row.overAllocated) continue;
      const { externalInput, conversionInput, internalConversionOutput, directExternalOutput } = row;
      const ledger = enterprise?.consumption.find((item) => item.energyTypeId === row.energyTypeId && item.unit === row.unit)
        ?.months.find((item) => item.month === month && item.closed)?.physicalAmount;
      if (ledger == null || externalInput !== ledger || conversionInput === undefined
        || internalConversionOutput === undefined || directExternalOutput === undefined) continue;
      const available = externalInput - conversionInput + internalConversionOutput - directExternalOutput;
      boundaries.push(`${row.name}｜能源数据中的企业层级消费台账 ${number(ledger)} ${row.unit}，在能流中作为企业边界输入。扣除转换投入 ${number(conversionInput)}，加上厂内转换产出 ${number(internalConversionOutput)}，再扣除直接外供 ${number(directExternalOutput)}，得到厂内可分配 ${number(available)} ${row.unit}。`);
    }
    for (const issue of issues) {
      const object = facts.objects.find((item) => item.id === issue.objectId);
      const signal = issue.consumptionSignal;
      const consumption = object?.consumption.find((item) => item.name === signal?.energyTypeName);
      if (!object || !consumption || !signal || signal.month !== month) continue;
      const enterpriseReading = enterprise?.consumption.find((item) => item.energyTypeId === consumption.energyTypeId && item.unit === consumption.unit)
        ?.months.find((point) => point.month === month && point.closed)?.physicalAmount;
      const unitReading = consumption.months.find((point) => point.month === month && point.closed)?.physicalAmount;
      const supply = object.intensity?.months.find((point) => point.month === month);
      if (enterpriseReading == null || unitReading == null) continue;
      boundaries.push(`${consumption.name}｜能源数据中的企业层级记录 ${number(enterpriseReading)} ${consumption.unit}，按能流口径作为企业边界输入。${object.name}的单元消费记录为 ${number(unitReading)} ${consumption.unit}。两条记录采用不同层级，供用去向需结合厂内来源和计量点对账。${supply && object.intensity ? `${object.intensity.denominatorName} ${number(supply.output)} ${object.intensity.unit.split('/')[1]} 来自${object.intensity.denominatorSource ?? '供能指标记录'}，用于计算单位供能综合能耗。供能指标与${consumption.name}消费的介质、计量点尚未建立对应关系。` : ''}`);
    }
  }
  const dataState = facts.periodState === 'future' ? '模拟数据分析 · 本期尚未开始'
    : facts.periodState === 'open' ? '模拟数据分析 · 本期尚未结束' : '模拟数据分析';
  const referenceTrends = grain === 'year' ? enterprise?.consumption.flatMap((profile) => {
    const points = consumptionPoints(profile);
    return points.length > 1 ? [{ object: enterprise.name, trend: { title: `${profile.name}月度消费趋势`, unit: profile.unit, points } }] : [];
  }).slice(0, 3) : undefined;
  return {
    coverage,
    boundaries,
    dataState,
    source: facts.sourceDescription ?? '当前页面已应用的数据集与平台计算结果',
    ruleVersion: facts.ruleVersion ?? '当前原型规则集',
    referenceTrends,
  };
}

export function allocationFinding(facts: BalanceFacts, energyName?: string) {
  const annual = facts.period.grain === 'year';
  const rows = balanceAllocationRows(facts).filter((row) => (row.unallocated > 0 || row.overAllocated > 0)
    && (energyName === undefined || row.name === energyName));
  if (!rows.length) return null;
  const ranked = [...rows].sort((a, b) => Math.max(b.unallocatedTce, b.overAllocatedTce) - Math.max(a.unallocatedTce, a.overAllocatedTce));
  const first = ranked[0];
  const describe = (row: typeof first) => {
    const pending = row.unallocated > 0;
    const amount = pending ? row.unallocated : row.overAllocated;
    const tce = pending ? row.unallocatedTce : row.overAllocatedTce;
    const available = row.distributed + row.unallocated - row.overAllocated;
    const direct = row.directExternalOutput;
    const external = direct === undefined
      ? (row.externalOutput > 0 ? `对外输出合计 ${number(row.externalOutput)} ${row.unit}，外供分项待核对。` : '')
      : `转换外供 ${number(row.externalOutput - direct)} ${row.unit} 已从转换产出中扣除。${direct > 0 ? `直接外供 ${number(direct)} ${row.unit} 已从厂内能源池中扣除。` : `直接外供为 0 ${row.unit}。`}`;
    return `${row.name}${pending ? '待分配' : '超分配'} ${number(amount)} ${row.unit}${tce > 0 ? `（${number(tce)} tce）` : '（当前折标结果为 0）'}。厂内可分配 ${number(available)} ${row.unit}，已分配 ${number(row.distributed)} ${row.unit}。${external}`;
  };
  const history = (!annual || facts.annualAllocations ? facts.allocations : []).flatMap((entry) => {
    const row = entry.rows.find((item) => item.energyTypeId === first.energyTypeId);
    return row ? [{ month: entry.month, difference: row.unallocated - row.overAllocated }] : [];
  }).sort((left, right) => left.month - right.month);
  const trend = history.length > 1
    ? `${annual ? '已结束且具备分配记录的月份中，' : '近期'}${first.name}差额（可分配量减已分配量）为 ${history.map((row) => `${row.month}月 ${signed(row.difference)}`).join('、')} ${first.unit}。` : '';
  const rowFacts = ranked.map(describe);
  const sourceIds = [...new Set(ranked.flatMap((row) => row.sourceIds))];
  const growing = !annual && history.length === 3 && history.every((row, index) => row.difference !== 0 && Math.sign(row.difference) === Math.sign(history[0].difference)
    && (index === 0 || row.month === history[index - 1].month + 1 && Math.abs(row.difference) > Math.abs(history[index - 1].difference)));
  const report: BalanceReportFinding = {
    title: `优先核对${first.name}${annual ? '年度' : ''}分配差额`,
    judgement: growing
      ? `${first.name}${first.unallocated > 0 ? '待分配' : '超分配'}量从 ${history[0].month} 月的 ${number(Math.abs(history[0].difference) / 10000)} 万 ${first.unit} 增至 ${facts.period.month} 月的 ${number(Math.max(first.unallocated, first.overAllocated) / 10000)} 万 ${first.unit}，应先检查计量范围和分配记录。`
      : `分配差额集中在${ranked.map((row) => row.name).join('、')}，应按品种和差额方向核对去向。`,
    facts: [...rowFacts, ...(!annual && trend ? [trend] : [])],
    priority: 'first',
    owner: '能源管理、计量人员',
    action: `对齐${ranked.map((row) => row.name).join('、')}的企业总表、一级分表和外供记录，逐项核对计量边界、结算期间、倍率和待归属去向。`,
    verification: '同口径重算后，已解释的差额应能对应到具体记录。若仍有差额，再沿相应计量支路核查。',
    limitation: '差额发生在企业分配边界，现有数据无法确定车间归属或物理损失量。'
      + (annual ? '年度差额按现有年度能流台账计算，月度图仅展示有记录的已结束月份。' : ''),
    method: ['分配差额 = 企业能源池可供量 − 直接外供量 − 一级分配量。转换外供已在计算厂内转换产出时扣除。'],
    sourceIds,
    trend: history.length > 1 ? { title: `${first.name}分配差额趋势`, unit: first.unit, points: history.map(({ month, difference }) => ({ month, value: difference })) } : undefined,
    analysis: [`${first.name}已分配量占厂内可分配量 ${number(first.distributed / (first.distributed + first.unallocated - first.overAllocated) * 100)}%。`].filter(() => first.distributed + first.unallocated - first.overAllocated > 0),
    hypothesis: '计量范围、结算期间或去向登记差异可能影响差额。差额所属支路仍待确认。',
    businessSource: '能流分析 → 一级能源分配。能源数据 → 企业层级与一级用能单元。能源转换与外供 → 能源去向。',
    opportunity: {
      measure: '按能源品种建立总表、一级分表与外供记录的月度对账，核准后补齐未登记的用能去向。',
      condition: '统一计量范围和结算期间，并确认调整能对应到具体记录。',
      potential: '对账效果用可解释差额和已确认去向衡量。物理节能潜力需在识别实际损耗支路并取得计量数据后测算。',
    },
  };
  return {
    summary: `企业${annual ? '年度' : ''}分配差额${rows.length === 1 ? '来自' : '优先核对'}${first.name}，${first.unallocated > 0 ? '待分配' : '超分配'} ${number(first.unallocated > 0 ? first.unallocated : first.overAllocated)} ${first.unit}`,
    conclusion: `分配核查已定位到${ranked.map((row) => row.name).join('、')}，建议按各品种的差额方向分别核对。`,
    evidence: rowFacts.join('') + trend + sources(sourceIds),
    limitation: '企业差额的归属与计量原因待核实，当前无法定位到具体车间或认定物理损失。',
    action: `核对${first.name}企业总表、一级分表和外供记录的计量范围及结算期间。`,
    report,
  };
}

function comparablePair(metric: BalanceIntensity | undefined, month: number) {
  const current = metric?.months.find((item) => item.month === month);
  const previous = metric?.months.find((item) => item.month === month - 1);
  return current && previous && current.basisVersion === previous.basisVersion && [current.energy, previous.energy, current.output, previous.output].every(Number.isFinite)
    && current.energy >= 0 && previous.energy >= 0 && current.output > 0 && previous.output > 0
    ? { current, previous, currentIntensity: current.energy / current.output, previousIntensity: previous.energy / previous.output }
    : null;
}

export function annualIntensityTotals(points: BalanceIntensity['months'], throughMonth: number) {
  const missing: number[] = [];
  const total = { energy: 0, output: 0 };
  const boundaries = new Set<string | undefined>();
  for (let month = 1; month <= throughMonth; month++) {
    const entries = points.filter(point => point.month === month);
    const point = entries[0];
    if (entries.length !== 1 || !point || !Number.isFinite(point.energy) || point.energy < 0
      || !Number.isFinite(point.output) || point.output <= 0) {
      missing.push(month);
      continue;
    }
    total.energy += point.energy;
    total.output += point.output;
    boundaries.add(point.basisVersion);
  }
  const boundaryChanged = boundaries.size > 1;
  return { missing, boundaryChanged, total: throughMonth > 0 && !missing.length && !boundaryChanged ? total : undefined };
}

export function buildAnnualComparison(facts?: BalanceFacts): BalanceAnnualComparison | undefined {
  if (facts?.period.grain !== 'year' || facts.periodState === 'future') return;
  const candidates = facts.objects.flatMap<BalanceAnnualComparison>((object) => {
    const metric = object.intensity;
    const baseline = metric?.annualBaseline;
    if (object.kind !== '一级用能单元' || !metric || !baseline
      || !Number.isInteger(baseline.throughMonth) || baseline.throughMonth < 1 || baseline.throughMonth > 12) return [];
    if (facts.annualThroughMonth !== undefined && facts.annualThroughMonth !== baseline.throughMonth) return [];
    const current = annualIntensityTotals(metric.months, baseline.throughMonth).total;
    const previous = annualIntensityTotals(baseline.months, baseline.throughMonth).total;
    if (!current || !previous || previous.energy <= 0 || metric.months.some(p => p.month <= baseline.throughMonth
      && p.basisVersion !== baseline.months.find(b=>b.month===p.month)?.basisVersion)) return [];
    const baselineIntensity = previous.energy / previous.output;
    const scale = (current.output - previous.output) * baselineIntensity;
    const intensity = current.output * (current.energy / current.output - baselineIntensity);
    const net = current.energy - previous.energy;
    if (![scale, intensity, net].every(Number.isFinite)) return [];
    return [{
      objectId: object.id, object: object.name, year: facts.period.year, throughMonth: baseline.throughMonth,
      denominatorName: metric.denominatorName, productBased: metric.productBased, unit: metric.unit, current, previous,
      decomposition: { scale, intensity, net }, sourceIds: [...new Set([...baseline.sourceIds, ...metric.sourceIds])],
    }];
  });
  return candidates.sort((left, right) => Math.abs(right.decomposition.intensity) - Math.abs(left.decomposition.intensity))[0];
}

export function intensityFinding(object: BalanceObjectFacts, month: number) {
  const metric = object.intensity;
  const pair = comparablePair(metric, month);
  if (!metric || !pair) return null;
  const { current, previous, currentIntensity, previousIntensity } = pair;
  const change = current.energy - previous.energy;
  const scale = (current.output - previous.output) * previousIntensity;
  const strength = current.output * (currentIntensity - previousIntensity);
  const contributions = object.consumption.flatMap((energy) => {
    const before = energy.months.find((item) => item.month === month - 1);
    const after = energy.months.find((item) => item.month === month);
    if (!before?.closed || !after?.closed || before.physicalAmount == null || after.physicalAmount == null
      || before.standardCoalAmount === null || after.standardCoalAmount === null) return [];
    const delta = after.standardCoalAmount - before.standardCoalAmount;
    return [{ name: energy.name, before: before.standardCoalAmount, after: after.standardCoalAmount, delta, unchanged: after.physicalAmount === before.physicalAmount }];
  });
  const reconciled = contributions.length > 0 && contributions.length === object.consumption.length
    && Math.abs(contributions.reduce((sum,item) => sum+item.before,0)-previous.energy) < 0.00001
    && Math.abs(contributions.reduce((sum,item) => sum+item.after,0)-current.energy) < 0.00001
    && Math.abs(contributions.reduce((sum, item) => sum + item.delta, 0) - change) < 0.00001;
  const drivers = reconciled ? contributions.filter((item) => Math.abs(item.delta) >= 0.005).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)) : [];
  const unchanged = reconciled ? contributions.filter((item) => item.unchanged).map((item) => item.name).join('、') : '';
  const driverText = drivers.length ? `${drivers.map((item) => `${item.name} ${signed(item.delta)} tce`).join('、')}${unchanged ? `，${unchanged}实物用量持平` : ''}。` : '';
  const direction = drivers[0]?.delta > 0 ? drivers[0].name : '';
  const unit = metric.unit.split('/')[1];
  const decomposition = { baseMonth: month - 1, month, scale, intensity: strength, net: change };
  const opposed = scale < 0 && strength > 0 && change > 0;
  const comparisonEnergy = drivers.length
    ? object.consumption.find(item => item.name === drivers[0].name)
    : object.consumption.length === 1 ? object.consumption[0] : undefined;
  const specificUse = (entry: typeof current) => {
    if (!comparisonEnergy || !metric.productBased) return;
    const reading = comparisonEnergy.months.find(item => item.month === entry.month && item.closed);
    return reading?.physicalAmount == null || reading.physicalAmount < 0 || !(entry.output > 0) || entry.basisVersion !== current.basisVersion
      ? undefined : reading.physicalAmount / entry.output;
  };
  const currentUse = specificUse(current);
  const previousUse = specificUse(previous);
  const useUnit = comparisonEnergy?.unit + '/' + unit;
  const useName = (metric.productBased ? '单位产品' : '单位业务量') + (comparisonEnergy?.name === '电力' ? '电耗' : (comparisonEnergy?.name ?? '') + '用量');
  const analysis: string[] = [];
  if (currentUse !== undefined && previousUse !== undefined) analysis.push(`${useName}从 ${number(previousUse)} 变为 ${number(currentUse)} ${useUnit}（${percent(currentUse,previousUse)}）。`);
  const report: BalanceReportFinding = {
    title: metric.productBased && opposed && direction
      ? `优先核查低产量时段的${direction === '电力' ? '用电' : direction + '用量'}`
      : `核查${metric.name}变化`,
    judgement: opposed
      ? `${metric.denominatorName}下降带来的能耗降幅被${metric.name}上升抵消。${drivers.length === 1 && contributions.every(item => item === drivers[0] || item.delta === 0) ? `净增量来自${drivers[0].name}。` : ''}`
      : `同口径比较显示，综合能耗净变化 ${signed(change)} tce，规模和强度的贡献可分别复核。`,
    facts: [
      `${month - 1} 月至 ${month} 月，${metric.denominatorName}从 ${number(previous.output)} 变为 ${number(current.output)} ${unit}（${percent(current.output, previous.output)}），综合能耗从 ${number(previous.energy)} 变为 ${number(current.energy)} tce（${percent(current.energy, previous.energy)}）。`,
      `${metric.name}从 ${number(previousIntensity, 5)} 变为 ${number(currentIntensity, 5)} ${metric.unit}（${percent(currentIntensity, previousIntensity)}）。`,
      ...(driverText ? [driverText] : []),
    ],
    priority: metric.productBased ? 'first' : 'follow-up',
    owner: metric.productBased ? '生产、能源管理人员' : '用能单元、能源管理人员',
    action: metric.productBased && direction
      ? `对齐 ${month - 1} 月、${month} 月各班次的产量、${direction === '电力' ? '用电量' : direction + '用量'}和设备运行时长，比较低产量、停机时段与正常生产时段。`
      : `对齐 ${month - 1} 月、${month} 月的${metric.denominatorName}、运行负荷和能源用量，查找强度变化集中的时段。`,
    verification: metric.productBased && direction
      ? '若差异集中在低产量或停机时段，评估待机和启停安排。若相近产量的班次用能也普遍上升，核对设备运行状态和计量变化。'
      : '若差异在相近负荷下仍持续，进一步核查运行状态及计量变化。',
    limitation: '强度贡献描述两期台账之间的差异。可实现的节能量需用可比工况和具体措施进一步测算。',
    method: ['规模贡献 =（本期业务量 − 基期业务量）× 基期强度。', '强度贡献 = 本期业务量 ×（本期强度 − 基期强度）。两项相加得到综合能耗净变化。'],
    sourceIds: [...new Set(metric.sourceIds)],
    decomposition,
    analysis,
    hypothesis: metric.productBased && direction && opposed
      ? '月度结果支持优先验证低负荷或待机用能。班次安排、运行状态及计量变化仍需现场记录区分。'
      : '用能强度变化的运行原因待核实。',
    businessSource: '能耗指标 → 用能单元强度。能源数据 → 分品种消费。运营数据 → 同对象业务量。',
    opportunity: metric.productBased && direction && opposed ? {
      measure: '若确认存在可避免的待机用能，评估集中生产负荷、优化设备启停与待机安排。',
      condition: '按相近产品、产量和质量要求对齐班次能源用量及设备状态，并核实启停成本、设备允许工况和生产约束。',
      potential: '待补对应能源的班次用量、运行时长、可比试运行数据及适用价格后，测算节能量和成本变化。当前强度贡献用于解释台账变化。',
    } : {
      measure: '复核出现强度偏差的时段，结合运行记录筛选可调整的负荷和设备运行方式。',
      condition: '取得同工况的能源与业务量记录，确认生产和设备约束。',
      potential: '具备可比运行基线、措施参数和能源价格后测算节能与成本变化。',
    },
  };
  return { energyContributions: reconciled ? contributions : [],
    decomposition,
    summary: `${metric.denominatorName.startsWith(object.name) ? metric.denominatorName : object.name+'的'+metric.denominatorName}变化为${percent(current.output, previous.output)}，总能耗变化为${percent(current.energy, previous.energy)}${drivers.length === 1 ? `，净变化主要来自${drivers[0].name}` : ''}`,
    conclusion: `${metric.name}从 ${number(previousIntensity, 5)} 变为 ${number(currentIntensity, 5)} ${metric.unit}，变化 ${percent(currentIntensity, previousIntensity)}。`,
    evidence: `${month - 1}月至${month}月，${metric.denominatorName}由 ${number(previous.output)} 变为 ${number(current.output)} ${unit}，综合能耗由 ${number(previous.energy)} 变为 ${number(current.energy)} tce。按上月强度计算，规模变化贡献 ${signed(scale)} tce。按本月${metric.denominatorName}计算，强度变化贡献 ${signed(strength)} tce，合计 ${signed(change)} tce。${driverText}${sources(metric.sourceIds)}`,
    limitation: '变化分解依据同一对象、同口径的两个月数据。设备运行原因及可实现的节能量仍需运行数据验证。',
    action: direction && metric.productBased
      ? `按班次核对${direction}用量、产量和运行时长，再检查低负荷、空载和停机待机时段。`
      : `按相同时段核对${metric.denominatorName}、运行负荷和能源用量，定位强度变化发生在哪些工况。`,
    report,
  };
}

export function consumptionFinding(object: BalanceObjectFacts, signal: { energyTypeName: string; month: number }, annual = false) {
  const energy = object.consumption.find((item) => item.name === signal.energyTypeName);
  const month = signal.month;
  const current = energy?.months.find((item) => item.month === month);
  const previous = energy?.months.find((item) => item.month === month - 1 && item.closed);
  if (!energy || !current?.closed || current.physicalAmount === null || current.deviation === null) return null;
  const valid = energy.months.filter((item) => item.closed && item.standardCoalAmount !== null && item.physicalAmount !== null);
  const average = valid.reduce((sum, item) => sum + item.physicalAmount!, 0) / valid.length;
  const direction = current.deviation < 0 ? '偏低' : '偏高';
  const annualSignal = `${month} 月${energy.name}消费 ${number(current.physicalAmount)} ${energy.unit}，较 ${valid.length} 个有效月均值${direction} ${number(Math.abs(current.deviation))}%`;
  const metric = object.intensity;
  const pair = comparablePair(metric, month);
  const context = metric && pair ? `同期${metric.denominatorName} ${number(pair.previous.output)} → ${number(pair.current.output)} ${metric.unit.split('/')[1]}，${metric.name}变化 ${percent(pair.currentIntensity, pair.previousIntensity)}。` : '';
  const mom = previous?.physicalAmount != null
    ? `${month} 月${energy.name}消费 ${number(current.physicalAmount)} ${energy.unit}，较 ${month - 1} 月变化 ${signed(current.physicalAmount - previous.physicalAmount)} ${energy.unit}（${percent(current.physicalAmount, previous.physicalAmount)}）。`
    : `${month} 月${energy.name}消费 ${number(current.physicalAmount)} ${energy.unit}，缺少可用的上月记录。`;
  const steamChange = previous?.standardCoalAmount == null || current.standardCoalAmount == null
    ? null : current.standardCoalAmount - previous.standardCoalAmount;
  const totalChange = pair ? pair.current.energy - pair.previous.energy : 0;
  const sameMonthAnalysis = pair && previous?.physicalAmount != null
    ? [`同为 ${month - 1} 月至 ${month} 月，${energy.name}消费变化 ${percent(current.physicalAmount, previous.physicalAmount)}，运营台账的${metric!.denominatorName}变化 ${percent(pair.current.output, pair.previous.output)}。运营指标的介质与计量点尚未对应到该消费记录。`] : [];
  if (steamChange !== null && pair && totalChange > 0 && steamChange > 0 && steamChange <= totalChange + 0.000001
    && energy.sourceIds.length && energy.sourceIds.every((id) => metric?.sourceIds.includes(id))) {
    sameMonthAnalysis.push(`${energy.name}折标增量为 ${number(steamChange)} tce，占该对象综合能耗净增量 ${number(steamChange / totalChange * 100)}%。`);
  }
  const report: BalanceReportFinding = {
    title: annual ? `核对 ${month} 月${energy.name}消费${direction}` : `核对${energy.name}消费波动及计量边界`,
    judgement: annual ? `${annualSignal}。原因待结合供用能记录和实际负荷核实。`
      : `${mom}现有数据只能确认消费变化，原因需结合供用能记录和实际负荷验证。`,
    facts: [
      annual ? `有效月均值为 ${number(average)} ${energy.unit}，计算包含 ${month} 月。`
        : `与 ${valid.length} 个有效月均值（含该月）相比，${energy.name}消费变化 ${signed(current.deviation)}%。`,
      ...(annual ? [mom] : []),
      ...(context ? [context] : []),
    ],
    priority: 'follow-up',
    owner: '运行、能源管理人员',
    action: `按相同期间和计量边界对齐${energy.name}供用记录，补取分班次负荷和用能量。`,
    verification: '若同口径的用能量随负荷同步变化，复核需求变化。若相近负荷下用量仍偏离，再查供用匹配和计量记录。',
    limitation: pair ? `${metric!.denominatorName}和${energy.name}消费的边界需核对。历史均值偏差与强度环比采用不同基期。`
      : '缺少同口径的负荷及运行数据，波动原因待核实。',
    method: [`波动率 =（该月消费量 − 有效月均值）÷ 有效月均值。计算纳入台账已填报且已结束的有效月份。`],
    sourceIds: [...new Set([...energy.sourceIds, ...(pair && metric ? metric.sourceIds : [])])],
    trend: valid.length > 1 ? { title: `${energy.name}月度消费趋势`, unit: energy.unit, focusMonth: annual ? month : undefined,
      points: valid.map((item) => ({ month: item.month, value: item.physicalAmount! })) } : undefined,
    analysis: sameMonthAnalysis,
    hypothesis: '需求变化、供用匹配和计量差异均需在同口径记录上验证。',
    businessSource: `能源数据 → 用能单元月度消费。${pair && metric ? `${metric.denominatorSource ?? '供能指标台账'} → ${metric.denominatorName}。能耗指标 → ${metric.name}。` : ''}`,
    consumptionComparison: { month, sampleCount: valid.length,
      previous: previous?.physicalAmount == null || previous.standardCoalAmount == null ? undefined
        : { month: previous.month, amountChange: current.physicalAmount - previous.physicalAmount,
          percentChange: previous.physicalAmount > 0 ? (current.physicalAmount / previous.physicalAmount - 1) * 100 : null, unit: energy.unit } },
    opportunity: {
      measure: current.deviation < 0
        ? `核实同一供用链路后，若相近负荷下${energy.name}消费仍偏低，先查计量和供用记录，再判断是否需要调整供能安排。`
        : `核实同一供用链路后，若相近负荷下${energy.name}消费持续偏高，评估供能时段与终端需求的匹配。`,
      condition: '对齐供端和用端的介质、计量点及时间，再用分时负荷记录验证。',
      potential: '待有可比的供用量、运行基线、措施参数和价格后，再评估优化效果。',
    },
  };
  return {
    summary: annual ? `${object.name} ${annualSignal}`
      : `${object.name}${energy.name}较${valid.length}个有效月均值 ${signed(current.deviation)}%${pair ? `，同期${metric!.name}环比 ${percent(pair.currentIntensity, pair.previousIntensity)}` : ''}`,
    conclusion: pair ? `将${energy.name}消费和${metric!.name}放在一起核对，但两项使用不同的分母和比较期间。` : `${energy.name}消费出现波动，目前缺少可比的运营强度数据。`,
    evidence: `${month}月${energy.name}消费 ${number(current.physicalAmount)} ${energy.unit}，${valid.length}个有效月（含本期）均值 ${number(average)} ${energy.unit}，偏差 ${signed(current.deviation)}%。${previous?.physicalAmount != null ? `较${month - 1}月 ${number(previous.physicalAmount)} ${energy.unit} 变化 ${percent(current.physicalAmount, previous.physicalAmount)}。` : ''}${context}${sources([...energy.sourceIds, ...(pair && metric ? metric.sourceIds : [])])}`,
    limitation: pair ? `${metric!.denominatorName}和${energy.name}消费的计量边界需核对，当前证据不足以确认因果或量化收益。` : '当前缺少可比负荷及运行数据，波动原因待核实。',
    action: `对齐${energy.name}的投入、使用和产出记录期间，核对负荷、班次及计量边界。`,
    report,
  };
}

function annualEfficiencyFinding(object: BalanceObjectFacts, issue: BalanceIssue) {
  const metric = object.intensity;
  const points = metric && issue.efficiencyMetricNames?.includes(metric.name)
    ? metric.months.flatMap(({ month, energy, output }) => Number.isFinite(energy) && energy >= 0
      && Number.isFinite(output) && output > 0 ? [{ month, value: energy / output }] : [])
    : [];
  const summary = `${object.name}年度能效规则依据为${issue.evidence.replace(/。$/, '')}`;
  const limitation = '年度异常按对应规则核对。现场原因仍需结合两期的运行记录核实。';
  const report: BalanceReportFinding = {
    kind: 'annual-efficiency',
    title: '核查年度能效偏差',
    judgement: `${summary}。`,
    facts: [issue.evidence],
    priority: 'follow-up',
    owner: '用能单元、能源管理人员',
    action: issue.action,
    verification: '核对年度实际值、适用目标或同比基期，再结合有记录的月份定位需复核的工况。',
    limitation,
    method: ['沿用能效平衡与优化页的年度对标及能耗指标规则。月度强度仅按同期能耗和运营分母计算。'],
    sourceIds: points.length && metric ? metric.sourceIds : [],
    trend: points.length > 1 && metric ? { title: `${metric.name}月度趋势`, unit: metric.unit, points } : undefined,
    businessSource: '能效对标与能耗指标。',
  };
  return { summary, conclusion: report.judgement, evidence: issue.evidence, limitation, action: issue.action, report };
}

export function buildHighlights(issues: BalanceIssue[], facts?: BalanceFacts): BalanceHighlight[] {
  return issues.map((issue) => {
    const object = facts?.objects.find((item) => item.id === issue.objectId);
    const allocation = facts && issue.objectId === 'enterprise' ? allocationFinding(facts) : null;
    const efficiencyIssue = issue.codes?.some((code) => code === 'BENCHMARK_DEVIATION' || code === 'INTENSITY_TREND_DEVIATION');
    const intensity = object && facts?.period.grain === 'month' && efficiencyIssue ? intensityFinding(object, facts.period.month) : null;
    const annualEfficiency = object && facts?.period.grain === 'year' && efficiencyIssue ? annualEfficiencyFinding(object, issue) : null;
    const consumption = object && issue.consumptionSignal ? consumptionFinding(object, issue.consumptionSignal, facts?.period.grain === 'year') : null;
    const findings = [allocation, intensity, annualEfficiency, consumption].filter((item) => item !== null);
    return {
      objectId: issue.objectId, object: issue.object, issue: issue.issue,
      summary: findings.map((item) => item.summary).join('。'), decomposition: intensity?.decomposition,
      reportFindings: findings.map((item) => item.report), ruleEvidence: issue.evidence,
      conclusion: findings.length ? findings.map((item) => item.conclusion).join(' ') : '当前只能确认规则记录的信号。',
      evidence: [issue.evidence, ...findings.map((item) => item.evidence)].join('。').replace(/。{2,}/g, '。'),
      limitation: findings.length ? findings.map((item) => item.limitation).join(' ') : '当前缺少可比期间或现场运行数据，原因待核实。',
      action: findings.length ? [...new Set(findings.map((item) => item.action))].join(' ') : issue.action,
    };
  });
}

function mentionedObjects(question: string, objects: BalanceObjectFacts[]) {
  const normalized = question.replace(/\s+/g, '').toUpperCase();
  const matches = objects.flatMap((object) => {
    const short = object.name.replace(/^生产(?=车间)/, '');
    const workshop = /^车间([a-z0-9]+)$/i.exec(short);
    const names = (object.id === 'enterprise' ? [object.name, '全企业', '全厂', '企业整体'] : [object.name, short, workshop ? `${workshop[1]}车间` : ''])
      .map((name) => name.replace(/\s+/g, '').toUpperCase()).filter(Boolean);
    return names.filter((name) => normalized.includes(name)).map((name) => ({ object, name }));
  });
  return [...new Set(matches.filter((item) => !matches.some((other) => other.name.length > item.name.length
    && other.name.includes(item.name) && !normalized.replaceAll(other.name, '').includes(item.name))).map((item) => item.object))];
}

export function answerOpportunity(question: string, analysis: BalanceDiagnosis['analysis']) {
  const opportunity = analysis?.optimizationOpportunities?.find(item => balanceOpportunityQuestion(item) === question);
  if (!analysis || !opportunity) return undefined;
  const theme = analysis.themes.find(item => item.id === opportunity.themeId);
  if (!theme) return undefined;

  const related = analysis.themes.filter(item => item.id !== theme.id && opportunity.evidenceThemeIds.includes(item.id));
  const evidence = [theme, ...related];
  const basisLabels = { 'previous-month': '环比', 'prior-year': '同比', 'annual-comparable': '年度比较', target: '目标对标' };
  const comparisonLines = evidence.map(item => {
    const label = basisLabels[item.basis as keyof typeof basisLabels] ?? '补充比较';
    if (!item.comparison) return `- **${label}（${item.periodLabel}）** ${item.conclusion}`;
    const changes = item.metrics.map(({ label: metric, value }) => `${metric.replace(/变化$/, '')}${
      value === null ? '无法计算变化率' : value === 0 ? '持平' : `${value > 0 ? '上升' : '下降'} ${number(Math.abs(value), 2)}%`}`);
    return `- **${label}（${item.periodLabel}）** ${changes.join('，')}。`;
  });
  const monthlyChange = evidence.find(item => item.basis === 'previous-month')?.metrics[2]?.value;
  const yearlyChange = evidence.find(item => item.basis === 'prior-year')?.metrics[2]?.value;
  const comparisonSummary = monthlyChange != null && yearlyChange != null && monthlyChange > 0 && yearlyChange < 0
    ? `本期${theme.metric}比上月高、比去年同月低。建议先核查与上月相比增加的单位用能。`
    : '';
  const scenario = opportunity.targetScenario;
  const answer = [
    `### ${opportunity.title}`, comparisonSummary && `${comparisonSummary}\n`, ...comparisonLines,
    scenario && `\n按${scenario.periodLabel ?? '本期'}业务量 ${number(scenario.output)} ${scenario.outputUnit} 估算，达到目标强度时，用能量比同期实际少 ${number(scenario.amount)} ${scenario.unit}。措施实施后，在可比工况下复测节能量。`,
    '\n### 下一步怎么查',
    `**先核对** ${opportunity.check}`,
    `\n**满足什么条件再评估措施** ${opportunity.condition}${opportunity.measure}`,
    `\n**怎么验证效果** ${opportunity.evaluation}`,
  ].filter(Boolean).join('\n');
  return { answer, sources: evidence.filter(item => item.sourceIds.length > 0).map(item => {
    const sourceName = item.kind === 'benchmark' ? '能效对标与适用目标' : '能源消费与运营台账';
    const label = `${item.object} · ${sourceName} · ${item.periodLabel}`;
    if (!item.comparison) return { id: item.id, label };
    const [energyUnit, ...outputUnits] = item.unit.split('/');
    const outputUnit = outputUnits.join('/');
    const outputName = item.metrics[0]?.label.replace(/变化$/, '').replace(item.object, '') || '业务量';
    const energyName = item.metrics[1]?.label.replace(/变化$/, '') || '用能量';
    const { previous, current } = item.comparison;
    return { id: item.id, label: `${label}。基期${outputName} ${number(previous.output)} ${outputUnit}，${energyName} ${number(previous.energy)} ${energyUnit}。本期${outputName} ${number(current.output)} ${outputUnit}，${energyName} ${number(current.energy)} ${energyUnit}。` };
  }) };
}

export function answerFromFacts(facts: BalanceFacts, question: string, history: string[], issues: BalanceIssue[], stored?: BalanceDiagnosis,
  evidence?: Array<{ id: string; label: string }>) {
  const queriedYears = [...question.matchAll(/(\d{4})\s*年/g)].map((match) => Number(match[1]));
  if (queriedYears.some((year) => year !== facts.period.year)) {
    return `当前对话使用 ${facts.period.year} 年的数据。请在能效平衡与优化页面应用所需年份后再提问。`;
  }
  const months = [...question.matchAll(/(?:^|\D)(1[0-2]|[1-9])\s*月/g)].map((match) => Number(match[1]));
  const annual = facts.period.grain === 'year';
  if (annual && facts.periodState === 'future') return '本年度尚未开始，当前没有可核对的年度诊断结果。';
  const currentComparison = facts.period.grain === 'month' && months.includes(facts.period.month) && months.length > 1
    && months.every((month) => month === facts.period.month || month === facts.period.month - 1);
  if (!annual && !currentComparison && months.some((month) => month !== facts.period.month)) {
    return `当前诊断范围为 ${facts.period.year} 年${facts.period.grain === 'month' ? ` ${facts.period.month} 月` : '度'}。请在页面应用所需月份后再分析，避免把当前诊断当作其他月份的结论。`;
  }
  const explicit = mentionedObjects(question, facts.objects);
  const previous = !explicit.length && /^(那|那么|再|它|该单元|这个|怎么|为什么|具体|接下来|还有|能)/.test(question)
    ? [...history].reverse().map((text) => mentionedObjects(text, facts.objects)).find((matches) => matches.length) ?? [] : [];
  const selected = explicit.length ? explicit : previous;
  if (selected.length > 1) {
    return `请指明想先核查哪个对象（${selected.map((item) => `${item.name} · ${item.parent}`).join('、')}）。`;
  }
  const object = selected[0];
  if (/请列出当前对象在本轮已记录的能源用量|请说明当前对象有哪些分析依据不足/.test(question)) {
    const review = buildBalanceReview(facts);
    if (/分析依据不足/.test(question)) {
      const scope = '本轮检查范围内，';
      return review.gaps.length
        ? scope + review.gaps.map(({ label, action }) => `${label}。${action}`).join('')
        : scope + '现有资料可支持已列出的检查。可继续指定想核对的指标或对象。';
    }
    const readings = review.readings;
    if (readings && object?.name === readings.object) {
      return readings.object + '本轮展示的台账记录包括' + readings.rows.map((row) =>
        `${row.basis ?? `${row.month} 月`}${row.energy} ${number(row.amount)} ${row.unit}`).join('、') + '。';
    }
  }
  const isLoss = /损耗|损失|未分配|未匹配|超分配|分配差额/.test(question);
  const wantsAction = /建议|下一步|怎么做|怎么查|怎么处理|如何|怎么核查/.test(question);
  const wantsSource = /依据|来源|哪来的|怎么算|怎么计算/.test(question);
  const wantsBenefit = /收益|节能量|回收期|能省|降本|潜力|减排量/.test(question);
  const allocation = allocationFinding(facts);
  if (/^(?:我)?补充(?:一条|一下|说明|现场|资料|记录|证据)|^现场记录[：:]/.test(question) && !/[?？]$/.test(question)) {
    return object
      ? `已在对话中记录${object.name}的现场说明，等待核对。请注明记录期间和计量范围，便于与当前台账比对。`
      : '已在对话中记录现场说明，等待核对。请注明关联车间或设备、期间及材料来源。';
  }
  if (/附件|上传.*材料|上传.*文件/.test(question)) return '附件已接收时会显示在对话中。当前可依据台账核查数据，附件内容还需人工核对。可以直接输入关键数值、统计期间和材料来源。';
  if (wantsBenefit) return '当前缺少可比运行基线、措施参数及适用的能源价格或排放因子，无法可靠测算节能、成本或减排收益。';
  if (!object) {
    if (/车间|产线|设备|单元|工段/.test(question)) return '请提供页面上的车间、用能单元或设备名称，我会按该对象核对记录。';
    if (isLoss) return (allocation?.evidence ?? '本期未见可定位的企业分配差额。') + '如需查具体单元的损耗，请提供单元名称。';
    const highlights = stored?.highlights ?? buildHighlights(issues, facts);
    if ((wantsAction || /优先|重点|哪些问题/.test(question)) && highlights.length) return highlights.filter((item) => item.action).map((item) => `${item.object}可先${item.action.replace(/。$/, '')}。`).join('');
    if (wantsSource || /为什么|原因/.test(question)) return highlights.filter((item) => item.summary).map((item) => item.evidence).join('') || '要核对具体原因，请提供对象及想查的指标。';
    return '可以直接问某个单元的损耗、能效偏差、能耗变化或下一步该核对什么。';
  }
  const issue = issues.find((item) => item.objectId === object.id);
  const energy = object.consumption.find((item) => question.includes(item.name) || (item.name === '电力' && /用电|电耗/.test(question)));
  const energyReading = (text: string) => {
    if (energy?.sourceIds.length) evidence?.push({ id: JSON.stringify(energy.sourceIds), label: `能源消费台账 · ${text}` });
    return text;
  };
  if (annual && months.length) {
    const readings = energy ? consumptionPoints(energy) : [];
    const requested = [...new Set(months)].map((month) => readings.find((point) => point.month === month));
    if (energy && requested.every((point) => point !== undefined)) {
      const amounts = requested.map((point) => `${point.month} 月 ${number(point.value)} ${energy.unit}`).join('、');
      return energyReading(`${facts.period.year} 年${object.name}${energy.name}消费记录为 ${amounts}。`);
    }
    return '本轮缺少所问月份的同口径数据。请指定能源品种并核对已结束月份的填报情况，或在页面切换到对应月度重新分析。';
  }
  if (annual && energy?.annual && /多少|用量|用电|消耗|消费/.test(question)) {
    return energyReading(`${facts.period.year} 年${object.name}${energy.name}消费 ${number(energy.annual.amount)} ${energy.unit}（${annualBasis(energy.annual)}）。`);
  }
  const intensity = annual
    ? issue?.codes?.some((code) => code === 'BENCHMARK_DEVIATION' || code === 'INTENSITY_TREND_DEVIATION') ? annualEfficiencyFinding(object, issue) : null
    : intensityFinding(object, facts.period.month);
  const fluctuation = issue?.consumptionSignal ? consumptionFinding(object, issue.consumptionSignal, annual) : null;
  const consumption = annual && facts.annualAllocations && object.kind !== '设备'
    ? object.consumption.flatMap((profile) => profile.annual ? [{
      label: `${profile.name}消费`, value: `${number(profile.annual.amount)} ${profile.unit}（${annualBasis(profile.annual)}）`, note: sources(profile.sourceIds),
    }] : [])
    : object.evidence.filter((item) => item.label.includes('消费记录'));
  const consumptionText = consumption.map((item) => `${item.label} ${item.value}。`).join('');
  if (isLoss) {
    if (object.id === 'enterprise') {
      const requestedEnergy = /分配差额/.test(question) && balanceAllocationRows(facts).find(row => question.includes(row.name));
      if (requestedEnergy) {
        const detail = allocationFinding(facts, requestedEnergy.name);
        return detail ? `### ${requestedEnergy.name}分配差额\n${detail.summary}。\n\n**先核对** ${detail.action}`
          : `本轮台账未显示${requestedEnergy.name}有待分配量或超分配量。`;
      }
      const losses = balanceAllocationRows(facts)
        .filter((item) => item.confirmedLoss > 0).map((item) => `${item.name} ${number(item.confirmedLoss)} ${item.unit}`);
      return (losses.length ? `全企业已登记的转换损失包括${losses.join('、')}。` : '本期数据中未找到已登记的企业转换损失量。')
        + (allocation ? `分配核对结果为${allocation.summary}。 ${allocation.limitation}` : '');
    }
    return `${object.name}的本期数据未提供可归属到该对象的损失量。${consumptionText}${intensity ? `${intensity.summary}。` : ''}如需核查损耗，请补充该对象同口径的投入、产出及已登记损失记录。`;
  }
  if (wantsAction && fluctuation && energy?.name === issue?.consumptionSignal?.energyTypeName) {
    return `${fluctuation.summary}。\n\n**先核对** ${fluctuation.action}\n\n${fluctuation.limitation}`;
  }
  if (energy && /多少|用量|用电|消耗|消费/.test(question) && facts.period.grain === 'month') {
    const month = facts.period.month;
    const current = energy.months.find((item) => item.month === month);
    const previous = energy.months.find((item) => item.month === month - 1 && item.closed);
    if (!current || current.physicalAmount === null) return `${object.name}${month}月的${energy.name}缺少完整月度台账。`;
    const reading = energyReading(`${facts.period.year} 年 ${month} 月${object.name}${energy.name}消费 ${number(current.physicalAmount)} ${energy.unit}。`);
    if (previous?.physicalAmount == null) return reading;
    energyReading(`${facts.period.year} 年 ${month - 1} 月${object.name}${energy.name}消费 ${number(previous.physicalAmount)} ${energy.unit}。`);
    return `${reading}较上月 ${percent(current.physicalAmount, previous.physicalAmount)}。`;
  }
  if (object.id === 'enterprise' && allocation) return wantsAction ? allocation.action : allocation.evidence + ' ' + allocation.limitation;
  const finding = /强度|单耗|产量|对标|能效/.test(question) ? intensity : fluctuation ?? intensity;
  if (wantsAction) return finding?.action ?? issue?.action ?? `请核对${object.name}本期台账的已填报月份和对象范围。`;
  if (finding) return `${finding.evidence} ${finding.limitation}${wantsSource ? '' : ' ' + finding.action}`;
  if (issue && /强度|单耗|对标|能效|原因|异常/.test(question)) return `${object.name}。规则依据为${issue.evidence}。现有数据缺少支持进一步归因的同口径比较。建议${issue.action}。`;
  return consumptionText ? `${object.name}本期台账。 ${consumptionText}${wantsSource ? consumption.map((item) => item.note ?? '').join('。') : ''}`
    : `${object.name}。${object.gaps[0] ?? '当前缺少适用的用能台账。'}`;
}
