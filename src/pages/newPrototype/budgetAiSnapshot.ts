import { getBudgetTarget, getDemoCarbonManagementScope, listCarbonAccountingTasks, listCarbonSnapshots } from '../../mocks/platformMockStore';
import { listV11EnergyRecords, listV11EnergyTypes, listV11OperationMetrics, v11RecordScopeType } from '../../mocks/dataManagementV11Store';
import { buildEnergyQueryDataset, getEnergyQueryConsumptionProfile } from '../../mocks/energyQuerySelector';
import { DEMO_ORGANIZATION_ID, DEMO_ORGANIZATION_NAME } from '../../mocks/energyUnitMockStore';
import type { BudgetTarget, BudgetType } from '../../types/platformDomain';
import type { BudgetInput, CarbonMonthlyBasis } from '../../modules/energy-efficiency/budgetAnalysis';
import { getProduct } from '../../mocks/productMasterStore';
import { readMonthlyCarbonFromEnergy } from './budgetCarbonEnergy';

function readProduction(year: number, energyUnitId: string | null, closedMonths: number) {
  const records = listV11OperationMetrics().filter((row) => row.metricCode === 'product_output' && row.energyUnitId === energyUnitId
    && row.scopeLevel === (energyUnitId ? '一级用能单元' : '企业') && row.entryMode === 'monthly' && (energyUnitId ? row.productId : !row.productId));
  const current = records.filter((row) => row.year === year);
  const previous = records.filter((row) => row.year === year - 1);
  const unit = current[0]?.metricUnit;
  if (!unit || new Set(current.map((row) => row.productId)).size !== current.length
    || current.length !== previous.length
    || current.some((row) => row.metricUnit !== unit || previous.filter((item) => item.productId === row.productId && item.metricUnit === unit).length !== 1)) return undefined;
  const totals = (rows: typeof records) => Array.from({ length: 12 }, (_, index) => {
    if (rows.some((row) => {
      const value = row.monthlyValues[index];
      return !Number.isFinite(value) || value < 0 || !(row.monthlyReportedMonths?.[index] ?? value > 0);
    })) return null;
    return rows.reduce((sum, row) => sum + row.monthlyValues[index], 0);
  });
  const productNames = current.map((row) => row.productId ? getProduct(row.productId, year)?.productName ?? '产品名称待完善' : '');
  return { unit, basis: energyUnitId ? productNames.join('、') + '产量合计' : current[0].metricName + '（企业汇总，产品构成未细分）',
    products: energyUnitId ? current.length : 0, actual: totals(current).map((value, index) => index < closedMonths ? value : null),
    previous: totals(previous) };
}

function readEnergy(year: number, energyUnitId: string | null, now: Date) {
  const records = listV11EnergyRecords().filter((row) => row.year === year && row.energyRole === '能源消费'
    && v11RecordScopeType(row) === (energyUnitId ? 'energyUnit' : 'enterprise') && row.energyUnitId === energyUnitId);
  const types = listV11EnergyTypes(year);
  const rows = buildEnergyQueryDataset({ year, period: 'year', energyUnitId: energyUnitId ?? undefined }).rows;
  const profiles = rows.map((row) => {
    const id = row.energyQueryRowId.split(':')[5];
    const type = types.find((item) => item.energyTypeId === id);
    const months = getEnergyQueryConsumptionProfile(row, 12, now).months;
    return {
      id, type, name: row.energyTypeName, physical: months.map(m => m.closed ? m.physicalAmount : null),
      months: Array.from({ length: 12 }, (_, index) => {
        const month = months[index];
        if (!month?.closed || month.physicalAmount === null || !type) return null;
        if (type.standardCoalFactor === 0) return 0;
        return month.standardCoalAmount !== null && Number.isFinite(month.standardCoalAmount) ? month.standardCoalAmount : null;
      }),
    };
  });
  const allTypesKnown = new Set(records.map((row) => row.energyTypeId)).size === profiles.length;
  const monthly = Array.from({ length: 12 }, (_, index) => {
    if (!profiles.length || !allTypesKnown) return null;
    let amount = 0;
    for (const { months } of profiles) {
      const value = months[index];
      if (value === null) return null;
      amount += value;
    }
    return amount;
  });
  return {
    monthly,
    profiles,
    signature: JSON.stringify(profiles.map(({ id, type }) => [id, type?.measurementUnit, type?.standardCoalFactor, type?.standardCoalFactorUnit]).sort()),
    excluded: profiles.filter(({ type }) => type?.standardCoalFactor === 0).map(({ type }) => type!.energyTypeName),
    series: profiles.filter(({ type }) => type && type.standardCoalFactor > 0).map(({ id, name, months }) => ({ id, name, months })),
  };
}

function readPhysicalRows(year: number, energyUnitId: string | null, now: Date, end: number, basis?: CarbonMonthlyBasis) {
  const current = readEnergy(year, energyUnitId, now);
  const history = readEnergy(year - 1, energyUnitId, now);
  return current.profiles.map(item => {
    const old = history.profiles.find(p => p.id === item.id && p.type?.measurementUnit === item.type?.measurementUnit);
    const activity = basis?.activitySources?.find(a => a.id === item.id)?.activity;
    const unit = item.type?.measurementUnit ?? '';
    const k = item.type?.standardCoalFactor;
    const kUnit = item.type?.standardCoalFactorUnit;
    const energyRate = k == null ? null : kUnit === 'tce/' + unit ? k : kUnit === 'kgce/' + unit ? k / 1000 : null;
    const actual = item.physical.slice(0, end);
    const prior = old?.physical;
    const sum = (values: (number | null)[]) => values.reduce<number>((total, n) => total + (n ?? NaN), 0);
    const ratio = prior && end >= 3 && end < 12 ? sum(actual) / sum(prior.slice(0, end)) : NaN;
    const forecast = prior && prior.length === 12 && prior.every(n => n !== null && n >= 0) && Number.isFinite(ratio)
      ? prior.slice(end).map(n => n! * ratio) : null;
    const sameActivity = activity?.unit === unit && actual.every((n,i) => n === activity.actual[i])
      && prior?.every((n,i) => n === activity.previous[i]);
    return { id:item.id, name:item.name, unit, energyRate, carbonRate:sameActivity ? activity!.rate : null, forecast };
  });
}

export function buildBudgetInput(kind: BudgetType, year: number, scope = '全企业', energyUnitId: string | null = null, now = new Date(), includeMonthlyCarbon = false, demo = false): BudgetInput {
  const record = getBudgetTarget(kind, year, energyUnitId, demo);
  const target = record?.organizationId === DEMO_ORGANIZATION_ID && record.targetUnit === (kind === 'energy' ? 'tce' : 'tCO₂e')
    ? { value: record.targetValue, version: record.version, warningThreshold: record.warningThreshold } : null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric' }).formatToParts(now);
  const currentYear = Number(parts.find((part) => part.type === 'year')?.value);
  const closedMonths = year < currentYear ? 12 : year === currentYear ? Number(parts.find((part) => part.type === 'month')?.value) - 1 : 0;
  const base = { year, scope, scopeId: energyUnitId ?? DEMO_ORGANIZATION_ID, target, monthlyTargetValues: record?.monthlyTargetValues };
  if (kind === 'energy') {
    const actual = readEnergy(year, energyUnitId, now);
    const previous = readEnergy(year - 1, energyUnitId, now);
    return {
      ...base, kind, closedMonths, actual: actual.monthly, previous: previous.monthly,
      comparable: actual.signature === previous.signature, excluded: actual.excluded,
      energySeries: actual.series, previousEnergySeries: previous.series,
      production: readProduction(year, energyUnitId, closedMonths),
    };
  }
  if (energyUnitId) {
    const monthly = includeMonthlyCarbon ? readMonthlyCarbonFromEnergy(year, closedMonths, energyUnitId) : undefined;
    const scope = record?.carbonScope;
    const targetSources = scope?.boundary === '用能单元边界' && scope.sourceIds.length ? scope.sourceIds : undefined;
    const rows = targetSources ? readPhysicalRows(year, energyUnitId, now, closedMonths, monthly)
      .filter(row => targetSources.includes(row.id)) : undefined;
    if (monthly && targetSources) monthly.activitySources = monthly.activitySources?.filter(row => targetSources.includes(row.id));
    return {
      ...base, kind, closedMonths, annual: null, unavailable: '暂无可用于估算的单元月度用量。', monthly,
      physical: rows && { rows, targetSources, targetSourceNames: Object.fromEntries(carbonBudgetScopeOptions(year, energyUnitId, demo).options.map(({id, name}) => [id, name])) },
    };
  }
  // 碳核算样本沿用旧企业名称，两个名称均对应当前原型企业。
  const tasks = listCarbonAccountingTasks().filter((item) => item.year === year
    && [DEMO_ORGANIZATION_NAME, 'XX科技有限公司'].includes(item.organizationName));
  const task = tasks.length === 1 ? tasks[0] : undefined;
  const snapshot = listCarbonSnapshots().find((item) => item.carbonSnapshotId === task?.currentSnapshotId
    && item.carbonTaskId === task?.carbonTaskId && item.year === year);
  const boundary = task?.organizationBoundary;
  const comparable = !!boundary && boundary === '企业法人边界' && !!snapshot?.sourceItems.length
    && snapshot.sourceItems.every((item) => {
      const version = item.factorVersionId;
      const factorYear = Number(version?.match(/^(20\d{2})-v/)?.[1]);
      return item.carbonTaskId === task.carbonTaskId && item.organizationBoundary === boundary && version && !(factorYear > year);
    });
  const configuredIds = record?.carbonScope?.boundary === boundary ? record?.carbonScope?.sourceIds : undefined;
  const annualSources = snapshot?.sourceItems.filter(row => configuredIds?.includes(sourceKey(row))) ?? [];
  const scopeMatches = !!configuredIds?.length && annualSources.length === configuredIds.length
    && new Set(annualSources.map(sourceKey)).size === configuredIds.length
    && annualSources.every(row => Number.isFinite(row.emissionAmount) && row.emissionAmount >= 0);
  const annual = year < currentYear && task?.status === 'confirmed' && snapshot && comparable && Number.isFinite(snapshot.totalEmission) && snapshot.totalEmission >= 0
    ? { value: scopeMatches ? annualSources.reduce((sum, row) => sum + row.emissionAmount, 0) : snapshot.totalEmission,
      version: snapshot.version, task: task.taskName, boundary, scopeMatched: scopeMatches } : null;
  const unavailable = year >= currentYear ? '当前缺少可用于排放预测的月度活动数据或适用因子。'
    : tasks.length > 1 ? '本年度存在多个核算任务，正式年度实绩待核对。'
    : task?.status !== 'confirmed' ? '本年度暂无已确认的正式核算实绩。'
    : '核算快照、组织边界或因子版本依据不完整，暂无法确认与预算口径一致。';
  const monthly = includeMonthlyCarbon && !annual && !energyUnitId && scope === '全企业'
    ? readMonthlyCarbonFromEnergy(year, closedMonths) : undefined;
  if (monthly) {
    const items = snapshot?.sourceItems.filter((item) => item.carbonTaskId === task?.carbonTaskId && item.recordStatus !== 'not_applicable') ?? [];
    monthly.annualSupplement = items.flatMap((item) => {
      if (!/过程排放|逸散排放/.test(item.emissionCategory + item.emissionGroup)) return [];
      if (item.organizationBoundary !== '企业法人边界' || !item.factorVersionId.trim()
        || !Number.isFinite(item.emissionAmount) || item.emissionAmount < 0) {
        monthly.omissions.push(item.sourceName + '的年度排放量、边界或因子依据不完整。');
        return [];
      }
      const sourceDate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(item.createdAt)
        ? item.createdAt.replace(' ', 'T') + '+08:00' : item.createdAt;
      if (!Number.isFinite(Date.parse(sourceDate)) || Date.parse(sourceDate) > now.getTime()
        || (snapshot?.availableAt && Date.parse(snapshot.availableAt) > now.getTime())) {
        monthly.omissions.push(item.sourceName + '的年度量在分析时点未确认可用，未参与分摊。');
        return [];
      }
      return [{ name: item.sourceName, value: item.emissionAmount, reference: task!.taskName
        + '快照 v' + snapshot!.version + '，因子 ' + item.factorVersionId + (task!.status === 'confirmed' ? '' : '（年度核算待确认）') }];
    });
    if (!monthly.annualSupplement.length) monthly.omissions.push('当前快照没有可用于分摊的过程或逸散排放年度量。');
    const other = items.filter((item) => !/过程排放|逸散排放|化石燃料燃烧|购入.*电力|购入.*热力/.test(item.emissionCategory + item.emissionGroup));
    if (other.length) monthly.omissions.push('未纳入的其他来源：' + [...new Set(other.map((item) => item.sourceName))].join('、') + '。');
  }
  return { ...base, kind, annual, unavailable, closedMonths, monthly };
}

const carbonEnergyIds: Record<string, string> = {
  'pf-coal': 'v11-energy-coal', 'pf-power': 'v11-energy-electricity',
  'pf-heat': 'v11-energy-steam', 'pf-ng': 'v11-energy-natural-gas',
};

type AccountingSource = ReturnType<typeof listCarbonSnapshots>[number]['sourceItems'][number];
const sourceKey = (item: AccountingSource) => {
  const energy = /燃烧|购入.*电力|购入.*热力/.test(item.emissionCategory + item.emissionGroup);
  return (energy && carbonEnergyIds[item.emissionFactorId]) || JSON.stringify([item.emissionCategory, item.sourceName]);
};

export function carbonBudgetScopeOptions(year: number, energyUnitId: string | null = null, demo = false) {
  const tasks = listCarbonAccountingTasks().filter(task => task.year <= year && task.organizationBoundary === '企业法人边界'
    && [DEMO_ORGANIZATION_NAME, 'XX科技有限公司'].includes(task.organizationName));
  const confirmed = tasks.filter(task => task.status === 'confirmed').sort((a,b) => b.year - a.year);
  const snapshots = listCarbonSnapshots();
  const findSnapshot = (task: typeof tasks[number]) => snapshots.find(snapshot => snapshot.carbonTaskId === task.carbonTaskId
    && snapshot.carbonSnapshotId === task.currentSnapshotId && snapshot.year === task.year);
  const validRows = (snapshot: ReturnType<typeof findSnapshot>) => (snapshot?.sourceItems ?? []).filter(row =>
    row.organizationBoundary === '企业法人边界' && row.recordStatus !== 'not_applicable');
  const options = new Map((energyUnitId ? [] : tasks.flatMap(task => validRows(findSnapshot(task))))
    .map(row => [sourceKey(row), row.sourceName]));
  const knownTypes = listV11EnergyTypes(year);
  const candidates = energyUnitId
    ? readEnergy(year, energyUnitId, new Date()).profiles.map(row => row.id)
    : Object.values(carbonEnergyIds);
  for (const row of knownTypes) {
    if (candidates.includes(row.energyTypeId) && Object.values(carbonEnergyIds).includes(row.energyTypeId)
      && !options.has(row.energyTypeId)) options.set(row.energyTypeId, row.energyTypeName);
  }
  const defaultScope = demo ? getDemoCarbonManagementScope(year, energyUnitId) : undefined;
  for (const id of defaultScope?.sourceIds ?? []) {
    if (!options.has(id)) options.set(id, knownTypes.find(item => item.energyTypeId === id)?.energyTypeName ?? id);
  }
  const prior = confirmed.filter(task => task.year === year - 1);
  const priorSnapshot = prior.length === 1 ? findSnapshot(prior[0]) : undefined;
  const priorYearReference = (ids: string[] | undefined) => {
    if (energyUnitId || !ids?.length || !priorSnapshot || new Set(ids).size !== ids.length) return;
    const selected = validRows(priorSnapshot).filter(row => ids.includes(sourceKey(row)));
    if (selected.length !== ids.length || new Set(selected.map(sourceKey)).size !== ids.length
      || selected.some(row => !Number.isFinite(row.emissionAmount) || row.emissionAmount < 0)) return;
    return selected.reduce((sum, row) => sum + row.emissionAmount, 0);
  };
  return { defaultScope, priorYearReference, options: [...options].map(([id, name]) => ({id, name})) };
}

// The assistant freezes one set of monthly physical quantities for both budget views.
export const carbonBudgetDemoYear = 2026;
export const carbonBudgetDemoDate = '2026-12-05T12:00:00+08:00';

export function carbonBudgetDemoPair(mode: 'normal' | 'over' | 'missing') {
  const sourceIds = getDemoCarbonManagementScope(carbonBudgetDemoYear, null)!.sourceIds;
  if (mode === 'missing') {
    sourceIds.push(JSON.stringify(['化石燃料燃烧排放', '柴油燃烧（厂内车辆）']));
  }
  return assistantBudgetPair(carbonBudgetDemoYear, new Date(carbonBudgetDemoDate), {
    target: mode === 'over' ? 300000 : 350000,
    scope: { boundary: '企业法人边界', sourceIds },
  });
}

export function assistantBudgetPair(year: number, now = new Date(), demo?: { target: number; scope: NonNullable<BudgetTarget['carbonScope']> } | true) {
  const energy = buildBudgetInput('energy', year, '全企业', null, now);
  const carbon = buildBudgetInput('carbon', year, '全企业', null, now, true, demo === true);
  if (energy.kind !== 'energy' || carbon.kind !== 'carbon' || carbon.annual) return { energy, carbon };
  if (demo && demo !== true) {
    carbon.target = { value: demo.target, version: 1, warningThreshold: 0.95 };
    carbon.monthlyTargetValues = undefined;
  }
  const end = energy.closedMonths;
  const rows = readPhysicalRows(year, null, now, end, carbon.monthly);
  const productionUnit = energy.production?.unit;
  energy.physical = { rows, productionUnit };
  const configuredScope = (demo === true ? undefined : demo?.scope) ?? getBudgetTarget('carbon', year, null, demo === true)?.carbonScope;
  const targetSources = configuredScope?.boundary === '企业法人边界' && configuredScope.sourceIds.length
    && new Set(configuredScope.sourceIds).size === configuredScope.sourceIds.length ? configuredScope.sourceIds : undefined;
  const scopedRows = targetSources ? rows.filter(row => targetSources.includes(row.id)) : rows;
  const physical = targetSources ? { rows: scopedRows, productionUnit, targetSources } : energy.physical;
  carbon.physical = physical;
  const tasks = listCarbonAccountingTasks().filter(t => t.year === year && [DEMO_ORGANIZATION_NAME,'XX科技有限公司'].includes(t.organizationName));
  const task = tasks.length === 1 ? tasks[0] : undefined;
  const inventory = listCarbonSnapshots().find(s => s.carbonSnapshotId === task?.currentSnapshotId && s.carbonTaskId === task?.carbonTaskId);
  const older = listCarbonAccountingTasks().filter(t => t.year < year && t.status === 'confirmed' && [DEMO_ORGANIZATION_NAME, 'XX科技有限公司'].includes(t.organizationName) && t.organizationBoundary === '企业法人边界').sort((a,b)=>b.year-a.year);
  const snapshots = listCarbonSnapshots();
  const comparableSnapshot = older.map(t => snapshots.find(s => s.carbonTaskId === t.carbonTaskId && s.carbonSnapshotId === t.currentSnapshotId))
    .find(s => s?.budgetCoverageReview?.comparableToYear === year && s.budgetCoverageReview.complete);
  if (comparableSnapshot?.budgetCoverageReview) {
    carbon.physical = {...physical,coverageHistory:{year:comparableSnapshot.year,total:comparableSnapshot.totalEmission,
      minorImpactSources:comparableSnapshot.budgetCoverageReview.minorImpactSources,
      sources:comparableSnapshot.budgetCoverageReview.sources,comparable:true,complete:true}};
  }
  if (targetSources) {
    const known = [
      ...(inventory?.sourceItems ?? []),
      ...older.flatMap(task => snapshots.find(snapshot => snapshot.carbonSnapshotId === task.currentSnapshotId)?.sourceItems ?? []),
    ];
    // Gross combustion and purchased energy use nonnegative activity and factors.
    const bounded = known.filter(row => /化石燃料燃烧|购入的电力与热力/.test(row.emissionCategory)
      && row.organizationBoundary === configuredScope?.boundary && Number.isFinite(row.emissionAmount) && row.emissionAmount >= 0
      && Boolean(row.factorVersionId?.trim()));
    const candidates = [...new Set([...rows.filter(row => row.carbonRate !== null).map(row => row.id), ...bounded.map(sourceKey)])];
    carbon.physical = { ...carbon.physical, nonNegativeSources: candidates.filter(id => targetSources.includes(id) && !known.some(row => sourceKey(row) === id && row.emissionAmount < 0)),
      targetSourceNames: Object.fromEntries(carbonBudgetScopeOptions(year).options.map(({id,name}) => [id,name])) };
  }
  const inventoryItems = inventory?.sourceItems ?? [];
  const reviewedExtras = (comparableSnapshot?.sourceItems ?? []).filter(item =>
    !inventoryItems.some(current => sourceKey(current) === sourceKey(item))
      && comparableSnapshot?.budgetCoverageReview?.sources.some(row => row.id === item.emissionSourceId));
  carbon.inventory = [...inventoryItems, ...reviewedExtras].flatMap(item => {
    const id = sourceKey(item);
    if (targetSources ? !targetSources.includes(id) : /交通运输产生的排放|范围三|范围3/.test(item.emissionCategory)) return [];
    if (scopedRows.some(row => row.id === id)) return [];
    const candidates = older.flatMap(t => {
      const snap = snapshots.find(s => s.carbonSnapshotId === t.currentSnapshotId && s.carbonTaskId === t.carbonTaskId);
      const matches = snap?.sourceItems.filter(a => a.sourceName === item.sourceName && a.organizationBoundary === item.organizationBoundary && a.emissionCategory === item.emissionCategory) ?? [];
      return matches.length === 1 ? [{year:t.year,confirmed:true,emission:matches[0].emissionAmount,comparable:snap?.budgetCoverageReview?.comparableToYear === year && snap.budgetCoverageReview.sources.some(r=>r.id===item.emissionSourceId && r.amount===matches[0].emissionAmount)}] : [];
    });
    const historical = candidates.find(h=>h.comparable) ?? candidates[0];
    return [{id:targetSources ? id : item.emissionSourceId,name:item.sourceName,category:/过程排放/.test(item.emissionCategory) ? 'process' as const : 'other' as const,
      notApplicable:task?.status === 'confirmed' && item.recordStatus === 'not_applicable',
      basis:[item.activityDataSource,item.factorName,item.factorVersionId,historical && historical.year+(historical.comparable ? '年同范围核算记录可比' : '年核算已确认，来源可比性待核实')].filter(Boolean).join(' · '),
      annualReference:historical,comparable:historical?.comparable}];
  });
  if (carbon.monthly) {
    const basis = carbon.monthly;
    delete basis.annualSupplement;
    const included = scopedRows.filter(row => row.carbonRate !== null &&
      (end === 12 || row.forecast !== null) && basis.activitySources?.find(item => item.id === row.id)?.actual.slice(0, end).every(value => value !== null));
    if (targetSources) carbon.physical = { ...carbon.physical, rows: scopedRows.map(row =>
      included.some(item => item.id === row.id) ? row : { ...row, carbonRate: null }) };
    basis.activitySources = basis.activitySources?.filter(a => included.some(row => row.id === a.id));
    for (const key of ['actual','previous'] as const) {
      const sources = basis.activitySources ?? [];
      basis[key] = Array.from({length:12}, (_, i) => sources.length && sources.every(a => a[key][i] != null)
        ? sources.reduce((sum,a) => sum + a[key][i]!,0) : null);
    }
    basis.omissions = [...basis.omissions.filter(line => !line.includes('分摊') && !line.includes('其他来源')), targetSources ? '按预算来源汇总。' : '能源活动按实物量折算，范围3不参与本轮估算。',
      ...carbon.physical.rows.filter(row => row.carbonRate === null).map(row => row.name + '的活动来源或排放因子待核对。')];
  }
  return {energy, carbon};
}
