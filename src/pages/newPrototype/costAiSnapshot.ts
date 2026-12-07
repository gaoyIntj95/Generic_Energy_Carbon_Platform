import { listV11EnergyCosts, listV11EnergyRecords, listV11EnergyTypes, listV11OperationMetrics, v11RecordScopeType } from '../../mocks/dataManagementV11Store';
import { buildEnergyQueryDataset, getEnergyQueryConsumptionProfile } from '../../mocks/energyQuerySelector';
import { listEnergyUnits } from '../../mocks/energyUnitMockStore';
import type { CostPeriodStatus, CostReportEvidence, CostSnapshot } from '../../modules/energy-efficiency/costAiContract';

function validMonth(value: number | undefined, reported: boolean | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0 && (reported ?? value > 0) ? value : null;
}

export function buildCostAiSnapshot({ year, month, period, compareYear = false }: { year: number; month: number; compareYear?: boolean; period: 'month' | 'year' }, scope: string, now = new Date()): CostSnapshot {
  const costs = listV11EnergyCosts();
  const types = listV11EnergyTypes(year);
  const currentCosts = costs.filter((item) => item.year === year);
  const previousYear = period === 'year' || compareYear || month === 1 ? year - 1 : year;
  const previousMonth = compareYear ? month : month === 1 ? 12 : month - 1;
  const previousCosts = costs.filter((item) => item.year === previousYear);
  const monthly = period === 'month';
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const todayYear = Number(calendar.find(({ type }) => type === 'year')?.value);
  const todayMonth = Number(calendar.find(({ type }) => type === 'month')?.value);
  const monthStatus = (selectedYear: number, selectedMonth: number): CostPeriodStatus => {
    const distance = (selectedYear - todayYear) * 12 + selectedMonth - todayMonth;
    return distance < 0 ? 'closed' : distance === 0 ? 'open' : 'future';
  };
  const periodLabel = monthly ? `${year} 年 ${month} 月` : `${year} 年度`;
  const previousTypes = listV11EnergyTypes(previousYear);
  const allEnergyRecords = listV11EnergyRecords();
  const quantities = (selectedYear: number, selectedMonth: number) => {
    const query = buildEnergyQueryDataset({ year: selectedYear, month: selectedMonth, period: 'month' });
    // This snapshot is built from the prototype store. Period status travels with
    // the recorded sample and is presented separately from quantity coverage.
    return new Map(query.rows.map((row) => [row.energyQueryRowId.split(':').at(-1),
      getEnergyQueryConsumptionProfile(row, selectedMonth, now).months.find((point) => point.month === selectedMonth)?.physicalAmount ?? null]));
  };
  const quantityIds = (selectedYear: number, id: string) => allEnergyRecords.filter((record) => record.year === selectedYear
    && record.energyTypeId === id && record.energyRole === '能源消费' && v11RecordScopeType(record) === 'enterprise')
    .map((record) => record.energyRecordId);
  const currentQuantity = monthly ? quantities(year, month) : new Map();
  const previousQuantity = monthly ? quantities(previousYear, previousMonth) : new Map();
  const costTypes = new Set([...currentCosts, ...previousCosts].map((item) => item.energyTypeId));
  for (const record of allEnergyRecords) {
    if ((record.year === year || record.year === previousYear) && record.energyRole === '能源消费'
      && v11RecordScopeType(record) === 'enterprise') costTypes.add(record.energyTypeId);
  }
  const cutoff = year > todayYear ? 0 : year === todayYear ? todayMonth - 1 : 12;
  const months = Array.from({ length: cutoff }, (_, index) => index + 1);
  const amountAt = (record: typeof currentCosts[number] | undefined, m: number) =>
    validMonth(record?.monthlyCosts[m - 1], record?.monthlyReportedMonths?.[m - 1]);
  // Apply a common calendar across all included energies so their totals can be added.
  const matched = monthly ? [] : months.filter(m => [...costTypes].every(id =>
    [currentCosts, previousCosts].every(records => amountAt(records.find(r => r.energyTypeId === id), m) !== null)));
  const totals = (values: Array<number | null>) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length ? known.reduce((a,b) => a+b, 0) : null;
  };
  const annualQuantities = (y: number) => matched.map(m => quantities(y, m));
  const currentSeries = annualQuantities(year);
  const previousSeries = annualQuantities(previousYear);
  const quantitySum = (series: typeof currentSeries, id: string) =>
    series.length && series.every(s => s.get(id) != null) ? totals(series.map(s => s.get(id)!)) : null;
  const fullYearCost = (record: typeof currentCosts[number] | undefined) => {
    if (!record) return null;
    const values = months.map(m => amountAt(record, m));
    if (values.length === 12 && values.every(value => value !== null)) return totals(values);
    return record.annualCost != null && Number.isFinite(record.annualCost) && record.annualCost > 0 ? record.annualCost : null;
  };
  const fullYear = !monthly && cutoff === 12 && matched.length < 12 && costTypes.size > 0
    && [...costTypes].every(id => [currentCosts, previousCosts].every(records => fullYearCost(records.find(r => r.energyTypeId === id)) !== null));
  const recordedAmounts: Array<number | null> = [];
  const rows = [...costTypes].map((id) => {
    const type = types.find((item) => item.energyTypeId === id);
    const previousType = previousTypes.find((item) => item.energyTypeId === id);
    const current = currentCosts.find((item) => item.energyTypeId === id);
    const previous = previousCosts.find((item) => item.energyTypeId === id);
    const reportedCosts = current?.monthlyCosts.map((value, index) => validMonth(value, current.monthlyReportedMonths?.[index])) ?? [];
    const recorded = (cutoff === 12 ? fullYearCost(current) : null) ?? totals(months.map(m => amountAt(current, m)));
    recordedAmounts.push(recorded);
    const monthlyState = (record: typeof current, m: number) => amountAt(record, m) !== null ? 'reported' as const
      : record?.monthlyReportedMonths?.[m - 1] === undefined && record?.monthlyCosts[m-1] === 0 ? 'unknown' as const : 'unreported' as const;
    return {
      recordedCost: monthly ? reportedCosts[month - 1] ?? null : recorded,
      name: type?.energyTypeName ?? previousType?.energyTypeName ?? '能源品种待核实',
      unit: type?.measurementUnit ?? previousType?.measurementUnit ?? '',
      current: {
        cost: monthly ? reportedCosts[month - 1] ?? null : fullYear ? fullYearCost(current) : matched.length ? totals(matched.map(m => amountAt(current,m))) : recorded,
        costState: monthly ? monthlyState(current, month) : undefined,
        quantity: monthly ? currentQuantity.get(id) ?? null : fullYear ? null : quantitySum(currentSeries,id),
        costRecordId: current?.energyCostId, quantityRecordIds: quantityIds(year, id),
      },
      previous: !type || !previousType || type.measurementUnit !== previousType.measurementUnit ? null : monthly ? {
        cost: validMonth(previous?.monthlyCosts[previousMonth - 1], previous?.monthlyReportedMonths?.[previousMonth - 1]),
        quantity: type?.measurementUnit === previousType?.measurementUnit ? previousQuantity.get(id) ?? null : null,
        costRecordId: previous?.energyCostId, quantityRecordIds: quantityIds(previousYear, id),
      } : fullYear || matched.length ? {
        cost: fullYear ? fullYearCost(previous) : totals(matched.map(m => amountAt(previous,m))),
        quantity: type?.measurementUnit === previousType?.measurementUnit ? (fullYear ? null : quantitySum(previousSeries,id)) : null,
        costRecordId: previous?.energyCostId, quantityRecordIds: quantityIds(previousYear,id),
      } : null,
    };
  });
  const records = allEnergyRecords.filter((record) => record.year === year && record.energyRole === '能源消费'
    && v11RecordScopeType(record) === 'energyUnit' && record.energyUnitId && (monthly ? record.entryMode === 'monthly'
      && validMonth(record.monthlyAmounts[month - 1], record.monthlyReportedMonths?.[month - 1]) !== null : false));
  const units = listEnergyUnits(year);
  const allocationGaps = new Set<string>();
  const allocationIssues = new Map<string, NonNullable<CostSnapshot['allocationIssues']>[number]>();
  for (const record of records) {
    const unit = units.find((item) => item.energyUnitId === record.energyUnitId);
    const name = types.find((item) => item.energyTypeId === record.energyTypeId)?.energyTypeName;
    if (unit?.unitLevel !== 'level2' || !name || !costTypes.has(record.energyTypeId)
      || records.some((entry) => entry.energyUnitId === unit.parentEnergyUnitId && entry.energyTypeId === record.energyTypeId)) continue;
    allocationGaps.add(`${unit.energyUnitName}有${name}消费记录，一级父单元未登记同品种消费，车间分摊覆盖待核对。`);
    const parent = units.find((item) => item.energyUnitId === unit.parentEnergyUnitId);
    allocationIssues.set(`${unit.energyUnitId}/${record.energyTypeId}`, { energy: name, object: unit.energyUnitName, parent: parent?.energyUnitName ?? '上级单元' });
  }
  const operations = monthly ? listV11OperationMetrics() : [];
  const productionRecords = operations.filter((record) => record.scopeLevel === '企业'
    && record.energyUnitId === null && record.productId === null && record.metricCode === 'product_output'
    && record.entryMode === 'monthly');
  const findProduction = (selectedYear: number) => {
    const matches = productionRecords.filter((record) => record.year === selectedYear);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const output = findProduction(year);
  const baselineOutput = findProduction(previousYear);
  const outputNow = validMonth(output?.monthlyValues[month - 1], output?.monthlyReportedMonths?.[month - 1]);
  const outputBefore = validMonth(baselineOutput?.monthlyValues[previousMonth - 1], baselineOutput?.monthlyReportedMonths?.[previousMonth - 1]);
  const production = output && baselineOutput && output.metricUnit === baselineOutput.metricUnit
    && outputNow !== null && outputNow > 0 && outputBefore !== null && outputBefore > 0
    ? { current: outputNow, previous: outputBefore, unit: output.metricUnit,
      sourceIds: [...new Set([output.operationMetricId, baselineOutput.operationMetricId])] } : undefined;
  const productOutputs = (selectedYear: number, selectedMonth: number) => operations.filter((record) =>
    record.year === selectedYear && record.metricCode === 'product_output' && record.productId !== null
    && (record.entryMode === 'annual' ? record.annualValue > 0
      : validMonth(record.monthlyValues[selectedMonth - 1], record.monthlyReportedMonths?.[selectedMonth - 1]) !== null));
  const currentProducts = productOutputs(year, month);
  const previousProducts = productOutputs(previousYear, previousMonth);
  const productIds = new Set([...currentProducts, ...previousProducts].map((record) => record.productId));
  const mainProduct = (records: typeof currentProducts) => records.filter((record) => record.scopeLevel === '企业'
    && record.energyUnitId === null && record.entryMode === 'monthly');
  const currentMain = mainProduct(currentProducts);
  const previousMain = mainProduct(previousProducts);
  let productionBasis: NonNullable<CostReportEvidence['production']> = { comparable: false, basis: productIds.size > 1
    ? '台账涉及多个产品，无法确认两期产品构成及产量范围可比。'
    : production ? '已有企业总产量记录，尚缺产品构成和同口径证明。' : '缺少两期正产量或企业产量单位、范围不一致。' };
  if (currentMain.length === 1 && previousMain.length === 1 && productIds.size === 1
    && currentMain[0].metricUnit === previousMain[0].metricUnit) {
    const current = currentMain[0].monthlyValues[month - 1];
    const previous = previousMain[0].monthlyValues[previousMonth - 1];
    if (current > 0 && previous > 0) {
      productionBasis = { comparable: true, basis: '运营台账两期登记同一企业主产品、同一单位，期间记录未见其他产品产量。按企业主产品产量分析。',
        output: { current, previous, unit: currentMain[0].metricUnit,
          sourceIds: [...new Set([currentMain[0].operationMetricId, previousMain[0].operationMetricId])] } };
    }
  }
  const recordedTotal = totals(recordedAmounts);
  return {
    period: periodLabel, baseline: monthly ? `${previousYear} 年 ${previousMonth} 月` : fullYear ? previousYear + '完整年度' : matched.length ? previousYear + '年同期' : null, scope, rows,
    matchedMonths: monthly || fullYear ? undefined : matched, recordedTotal: monthly ? undefined : recordedTotal,
    coverageNote: monthly ? undefined : fullYear ? '两期完整年度台账金额可比，全年补录金额未拆到月份，缺少全年同口径用量时仅比较费用。' : `截至${cutoff}月，已记录费用 ${recordedTotal?.toFixed(2) ?? '—'} 万元。两年共同可比月份：${matched.join('、') || '无'}。金额比较仅覆盖所列月份。`,
    currentStatus: monthly ? monthStatus(year, month) : year < todayYear || matched.length > 0 ? 'closed' : year === todayYear ? 'open' : 'future',
    baselineStatus: monthly ? monthStatus(previousYear, previousMonth) : undefined,
    allocationGaps: [...allocationGaps], allocationIssues: [...allocationIssues.values()], production,
    reportEvidence: { production: productionBasis },
  };
}
