import { buildBenchmarkDataset } from '../../mocks/energyBenchmarkSelector';
import { listV11ConversionOutputs, listV11EnergyRecords, listV11EnergyTypes, listV11OperationMetrics, v11EnergyRecordAnnualAmount, v11RecordScopeType } from '../../mocks/dataManagementV11Store';
import { buildFlowAnalysisDataset, type FlowAnalysisDataset, type FlowPeriod } from '../../mocks/energyFlowSelector';
import { buildIntensityCalculationViews, type CalculatedIntensityMetric } from '../../mocks/energyIntensitySelector';
import { buildEnergyQueryDataset, getEnergyQueryConsumptionProfile } from '../../mocks/energyQuerySelector';
import type { BalanceAllocation, BalanceConsumption, BalanceFacts, BalanceIntensity } from '../../modules/energy-efficiency/balanceAiContract';
import type { BalanceAiObject } from './balanceAiWorkflow';

function allocationRows(flow: FlowAnalysisDataset): BalanceAllocation[] {
  return flow.levelOneBalanceRows.map((row) => ({
    energyTypeId: row.energyTypeId,
    name: row.energyTypeName,
    unit: row.measurementUnit,
    distributed: row.distributionAmount,
    unallocated: row.unallocatedAmount,
    unallocatedTce: row.unallocatedStandardAmount,
    overAllocated: row.overAllocatedAmount,
    overAllocatedTce: row.overAllocatedStandardAmount,
    externalOutput: row.externalOutputAmount,
    directExternalOutput: row.directExternalOutputAmount,
    externalInput: row.externalInputAmount,
    conversionInput: row.conversionInputAmount,
    internalConversionOutput: row.internalConversionOutputAmount,
    confirmedLoss: row.confirmedConversionLossAmount,
    sourceIds: [...new Set(flow.detailRows.filter((detail) => detail.energyTypeName === row.energyTypeName)
      .flatMap((detail) => detail.sourceRecordIds))],
  }));
}

function annualIntensityBaseline(
  metric: CalculatedIntensityMetric, previous: CalculatedIntensityMetric, year: number, throughMonth: number,
): BalanceIntensity['annualBaseline'] {
  if (metric.unit !== previous.unit || !throughMonth) return;
  const records = listV11EnergyRecords();
  const operations = listV11OperationMetrics();
  const currentEnergy = records.filter((record) => metric.energyRecordIds.includes(record.energyRecordId));
  const previousEnergy = records.filter((record) => previous.energyRecordIds.includes(record.energyRecordId));
  const energyKey = (record: typeof records[number]) =>
    JSON.stringify([record.energyTypeId, v11RecordScopeType(record), record.scopeId ?? record.energyUnitId]);
  const currentKeys = new Set(currentEnergy.map(energyKey));
  const previousKeys = new Set(previousEnergy.map(energyKey));
  if (!currentKeys.size || currentKeys.size !== previousKeys.size || [...currentKeys].some((key) => !previousKeys.has(key))) return;

  const currentTypes = listV11EnergyTypes(year);
  const previousTypes = listV11EnergyTypes(year - 1);
  if (currentEnergy.some((record) => {
    const current = currentTypes.find((type) => type.energyTypeId === record.energyTypeId);
    const baseline = previousTypes.find((type) => type.energyTypeId === record.energyTypeId);
    return !current || !baseline || current.measurementUnit !== baseline.measurementUnit
      || current.standardCoalFactor !== baseline.standardCoalFactor || current.standardCoalFactorUnit !== baseline.standardCoalFactorUnit;
  })) return;

  const output = operations.find((record) => metric.operationMetricIds.includes(record.operationMetricId));
  const baselineOutput = operations.find((record) => previous.operationMetricIds.includes(record.operationMetricId));
  if (metric.operationMetricIds.length !== 1 || previous.operationMetricIds.length !== 1 || !output || !baselineOutput
    || output.entryMode !== 'monthly' || baselineOutput.entryMode !== 'monthly'
    || output.aggregationMethod !== '月度求和' || baselineOutput.aggregationMethod !== '月度求和'
    || output.metricCode !== baselineOutput.metricCode || output.metricName !== baselineOutput.metricName
    || output.metricUnit !== baselineOutput.metricUnit || output.productId !== baselineOutput.productId
    || (output.metricCode === 'product_output' && !output.productId)) return;

  const months = previous.monthlyMetrics.slice(0, throughMonth).flatMap(({ month, numerator, denominator, status }) => {
    const index = month - 1;
    const reported = previousEnergy.every((record) => record.entryMode === 'monthly'
      && (record.monthlyReportedMonths?.[index] ?? record.monthlyAmounts[index] > 0));
    return reported && baselineOutput.monthlyReportedMonths?.[index] !== false && status === '已计算'
      && numerator !== null && denominator !== null ? [{ month, energy: numerator, output: denominator }] : [];
  });
  return { throughMonth, months, sourceIds: [...previous.energyRecordIds, ...previous.operationMetricIds] };
}

export function buildBalanceAiFacts(period: FlowPeriod, dataset: FlowAnalysisDataset, objects: BalanceAiObject[], now = new Date(), analysisRules: NonNullable<BalanceFacts['analysisRules']> = {}): BalanceFacts {
  const { year, grain, month } = period;
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric' }).formatToParts(now);
  const currentYear = Number(calendar.find((item) => item.type === 'year')?.value);
  const currentMonth = Number(calendar.find((item) => item.type === 'month')?.value);
  const distance = grain === 'month' ? (year - currentYear) * 12 + month - currentMonth : year - currentYear;
  const closedMonths = year < currentYear ? 12 : year === currentYear ? currentMonth - 1 : 0;
  const throughMonth = grain === 'month' ? month : closedMonths;
  const views = buildIntensityCalculationViews(year, 'unit');
  const benchmarks = buildBenchmarkDataset(year).rows;
  const baselineViews = throughMonth > 0 ? buildIntensityCalculationViews(year - 1, 'unit', 'level1') : [];
  const records = listV11EnergyRecords().filter((record) => record.year === year && record.energyRole === '能源消费');
  const operations = listV11OperationMetrics().filter((record) => record.year === year);
  const types = listV11EnergyTypes(year);
  const conversions = grain === 'year' ? listV11ConversionOutputs().filter((record) => record.year === year) : [];
  const annualAllocations = grain === 'year' ? (distance > 0 ? [] : allocationRows(dataset)) : undefined;
  const selectedMonths = grain === 'month'
    ? Array.from({ length: Math.min(3, month) }, (_, index) => month - index)
    : Array.from({ length: throughMonth }, (_, index) => index + 1);
  const allocations = selectedMonths.map((selectedMonth) => {
    const flow = grain === 'month' && selectedMonth === month ? dataset
      : buildFlowAnalysisDataset({ year, grain: 'month', month: selectedMonth }, 'level1');
    const rows = allocationRows(flow);
    const missingConversions = new Set(conversions.filter((record) => {
      const index = selectedMonth - 1;
      return record.monthlyOutputReported?.[index] === false || !Number.isFinite(record.monthlyOutputAmounts?.[index]);
    }).map((record) => record.conversionOutputId));
    return { month: selectedMonth, rows: annualAllocations ? rows.filter((row) => {
      const annual = annualAllocations.find((item) => item.energyTypeId === row.energyTypeId);
      return annual?.sourceIds.length && annual.sourceIds.every((id) => row.sourceIds.includes(id) && !missingConversions.has(id));
    }) : rows };
  }).filter((entry) => grain === 'month' || entry.rows.length > 0);
  for (const annual of annualAllocations ?? []) {
    const monthly = allocations.flatMap(({ month: coveredMonth, rows }) => rows
      .filter(row => row.energyTypeId === annual.energyTypeId && row.unit === annual.unit)
      .map(row => ({ row, coveredMonth })));
    const knownCoverage = monthly.length && monthly.every(({ row }) => annual.sourceIds.every(id => row.sourceIds.includes(id)));
    const totalsMatch = (['distributed', 'externalInput', 'directExternalOutput', 'conversionInput',
      'internalConversionOutput', 'externalOutput', 'confirmedLoss'] as const).every(field => {
      const total = monthly.reduce((sum, { row }) => sum + (row[field] ?? 0), 0);
      return Math.abs(total - (annual[field] ?? 0)) <= Math.max(1, Math.abs(total)) * 1e-9;
    });
    if (knownCoverage && totalsMatch) annual.coverageMonths = monthly.map(({ coveredMonth }) => coveredMonth);
  }
  return {
    period: grain === 'year' ? { ...period, month: 12 } : period,
    analysisRules,
    periodState: distance < 0 ? 'closed' : distance === 0 ? 'open' : 'future',
    annualThroughMonth: grain === 'year' ? throughMonth : undefined,
    allocations,
    annualAllocations,
    objects: objects.map((object) => {
      if (object.kind === '设备') return { ...object, consumption: [] };
      const energyUnitId = object.id === 'enterprise' ? undefined : object.id;
      const query = buildEnergyQueryDataset({ ...period, month: grain === 'year' ? 12 : month, period: grain, energyUnitId });
      const consumption = query.rows.map<BalanceConsumption>((row) => {
        const energyTypeId = row.energyQueryRowId.split(':').at(-1)!;
        const inputs = records.filter((record) => record.energyTypeId === energyTypeId
          && (energyUnitId ? v11RecordScopeType(record) !== 'device' && record.energyUnitId === energyUnitId
            : v11RecordScopeType(record) === 'enterprise'));
        const months = getEnergyQueryConsumptionProfile(row, throughMonth, now).months;
        const reported = months.filter((point) => point.closed && point.physicalAmount !== null);
        const annualEntries = inputs.filter((record) => record.entryMode === 'annual' || record.annualAmount > 0);
        const annual = grain !== 'year' || distance > 0 ? undefined
          : inputs.length > 0 && annualEntries.length === inputs.length
            ? { amount: annualEntries.reduce((sum, record) => sum + v11EnergyRecordAnnualAmount(record), 0), months: [], hasAnnualEntry: true }
            : reported.length
              ? { amount: reported.reduce((sum, point) => sum + point.physicalAmount!, 0), months: reported.map((point) => point.month), hasAnnualEntry: false }
              : undefined;
        return { energyTypeId, name: row.energyTypeName, unit: row.measurementUnit,
          sourceIds: inputs.map((record) => record.energyRecordId), months, annual };
      });
      const view = views.find((view) => view.object.objectId === object.id);
      const gaps = [...object.gaps];
      const intensityMetrics = (view?.metrics ?? []).filter((item) => item.benchmarkable !== false && item.unit.includes('/')).map<BalanceIntensity>((metric) => {
        const productBased = /product-(energy|electricity)$/.test(metric.intensityMetricId);
        const metricOperations = operations.filter((record) => metric.operationMetricIds.includes(record.operationMetricId));
        const productIds = new Set(operations.filter((record) => record.energyUnitId === object.id
          && record.metricCode === 'product_output').map((record) => record.productId));
        const sameProduct = !productBased || (metricOperations.length === 1 && Boolean(metricOperations[0].productId) && productIds.size === 1);
        if (!sameProduct && productIds.size > 1) gaps.push(metric.name + '涉及多个产品，需确认统一业务量口径后才能分解。');
        const factorsKnown = metric.energyRecordIds.every((id) => {
          const record = records.find((entry) => entry.energyRecordId === id);
          return types.some((type) => type.energyTypeId === record?.energyTypeId && Number.isFinite(type.standardCoalFactor) && type.standardCoalFactor > 0);
        });
        const compatibleMonths = sameProduct && factorsKnown ? metric.monthlyMetrics.filter((item) =>
          item.month <= throughMonth && item.status === '已计算' && item.numerator !== null && item.denominator !== null
          && metricOperations.every((operation) => operation.monthlyReportedMonths?.[item.month - 1] ?? true)
          && consumption.length > 0 && consumption.every((entry) => entry.months.some((data) => data.month === item.month
            && data.closed && data.standardCoalAmount !== null))) : [];
        const previousMetric = baselineViews.find((item) => item.object.objectId === object.id)?.metrics
          .find((item) => item.intensityMetricId === metric.intensityMetricId);
        return {
          metricId: metric.intensityMetricId,
          name: metric.name,
          unit: metric.unit,
          denominatorName: productBased ? '产量' : (metricOperations[0]?.metricName ?? (metric.denominatorSource?.includes('动力中心') ? '内部供能量' : '运营分母')),
          denominatorSource: metric.denominatorSource ?? '运营数据',
          productBased,
          sourceIds: [...metric.energyRecordIds, ...metric.operationMetricIds],
          months: compatibleMonths.map((item) => ({ month: item.month, energy: item.numerator!, output: item.denominator! })),
          annualBaseline: sameProduct && factorsKnown && previousMetric
            ? annualIntensityBaseline(metric, previousMetric, year, grain === 'month' ? 12 : throughMonth) : undefined,
        };
      });
      const intensity = intensityMetrics.find((item) => item.unit.startsWith('tce/'));
      const targets = benchmarks.flatMap((row) => {
        if (row.objectTypeKey !== 'unit' || row.energyUnitId !== object.id || !row.targetConfigured || !row.available) return [];
        const actual = grain === 'month' ? row.monthlyMetrics?.[month - 1]?.actual : row.actual;
        const target = grain === 'month' ? row.monthlyTargets?.[month - 1] : row.target;
        if (actual == null || !target || target <= 0 || distance > 0) return [];
        const underlying = intensityMetrics.find(item => item.metricId === row.sourceMetricId);
        if (grain === 'month' && underlying && !underlying.months.some(point => point.month === month)) return [];
        return [{ id: row.sourceMetricId ?? row.benchmarkMetricId, name: row.metricName, unit: row.unit, actual, target,
          direction: row.direction, coverageLabel: grain === 'year' ? row.periodDescription : undefined,
          sourceIds: [...row.energyRecordIds, ...row.operationMetricIds] }];
      });
      return { ...object, consumption, intensity, intensityMetrics, benchmarks: targets, gaps };
    }),
  };
}
