import { evaluateBalance } from '../../../server/balance-ai/rules';
import type { BalanceReportFinding } from '../../modules/energy-efficiency/balanceAiContract';
import { isDataYear } from '../../modules/data-management/dataYear';
import { YearInput } from './YearInput';
import { BalanceAiAssistant } from './BalanceAiAssistant';
import { buildBalanceAiObjects } from './balanceAiWorkflow';
import { buildBalanceAiFacts } from './balanceAiFacts';
import { DEMO_ORGANIZATION_NAME } from '../../mocks/demoOrganization';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  buildFlowAnalysisDataset,
  summarizeFlowBalance,
  type FlowAnalysisDataset,
  type FlowLevelTwoBalanceRow,
  type FlowPeriod,
} from '../../mocks/energyFlowSelector';
import { listEnergyUnits } from '../../mocks/energyUnitMockStore';
import { buildBenchmarkDataset } from '../../mocks/energyBenchmarkSelector';
import {
  listBalanceTaskRecords,
  listBalanceTaskStatuses,
  saveBalanceTaskRecord,
  type BalanceTaskStatus,
  type BalanceTaskRecord,
} from '../../mocks/balanceOptimizationStore';
import {
  buildIntensityCalculationViews,
  type CalculatedIntensityMetric,
} from '../../mocks/energyIntensitySelector';
import { listV11OperationMetrics } from '../../mocks/dataManagementV11Store';
import {
  buildEnergyQueryDataset,
  ENERGY_QUERY_CURRENT_YEAR,
  ENERGY_QUERY_REPORTED_MONTH,
  getEnergyQueryConsumptionProfile,
} from '../../mocks/energyQuerySelector';
import { Button, Field, Modal, Tag, Toast } from './PrototypeUI';
import styles from './AssetOperationsV2.module.css';

const monthLabels = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
// Industrial-wide defaults: use 8% for attention and 15% for high-risk
// investigation. These are screening bands, not regulatory limits.
const ENERGY_DEVIATION_ATTENTION = 8;
const ENERGY_DEVIATION_HIGH = 15;
const ENTERPRISE_BALANCE_ID = '__enterprise_balance__';

type UnitBalanceStatus = '正常' | '关注' | '异常' | '待完善';
type DataCompletenessStatus = 'complete' | 'incomplete';
type DiagnosisMode = 'benchmark' | 'trend' | 'consumption';
type TrackingSelection = Pick<UnitBalanceRow, 'energyUnitId' | 'energyUnitName' | 'unitType' | 'intensityMetricName'> & {
  issueSource: string;
  issueType: string;
  evidence: string;
  action: string;
};

type DiagnosticIssueCode =
  | 'ENERGY_RECORD_MISSING'
  | 'ENERGY_NUMERATOR_MISSING'
  | 'OPERATION_DENOMINATOR_MISSING'
  | 'METRIC_PERIOD_INCOMPLETE'
  | 'BENCHMARK_DEVIATION'
  | 'INTENSITY_TREND_DEVIATION'
  | 'OBJECT_BALANCE_REVIEW'
  | 'ENERGY_CONSUMPTION_FLUCTUATION';

interface DiagnosticIssue {
  code: DiagnosticIssueCode;
  evidence: string;
  action: string;
  actionCode: 'GO_ENERGY_DATA' | 'GO_OPERATION_DATA' | 'GO_INTENSITY' | 'GO_BENCHMARK' | 'GO_ENERGY_QUERY' | 'REVIEW_FLOW';
}

interface ConsumptionFluctuation {
  energyTypeName: string;
  month: number;
  value: number;
  average: number;
  deviation: number;
  direction: '偏高' | '偏低';
  validMonthCount: number;
}

interface UnitBalanceRow {
  findings?: BalanceReportFinding[];
  energyUnitId: string;
  energyUnitName: string;
  unitType: string;
  energyInputStandardAmount: number;
  effectiveUseStandardAmount: number;
  recoveredStandardAmount: number;
  externalOutputStandardAmount: number;
  balanceDifferenceStandardAmount: number;
  deviationRate: number | null;
  status: UnitBalanceStatus;
  sourceRows: FlowLevelTwoBalanceRow[];
  intensityMetricName: string;
  intensityMetricValue: number | null;
  intensityMetricUnit: string;
  intensityDeviation: number | null;
  intensityDeviationLabel: '环比' | '同比' | '—';
  intensityYoYDeviation: number | null;
  intensityMoMDeviation: number | null;
  intensityTrendAttentionStreak: number;
  intensityMonthlyValues: Array<number | null>;
  intensityMonthlyMomChanges: Array<number | null>;
  intensityMonthlyYoyChanges: Array<number | null>;
  intensitySource: string;
  benchmarkMetricName: string;
  benchmarkMetricUnit: string;
  benchmarkDeviation: number | null;
  benchmarkActual: number | null;
  benchmarkTarget: number | null;
  benchmarkDirection: 'low' | 'high' | null;
  benchmarkMonthlyActuals: Array<number | null>;
  benchmarkMonthlyTargets: Array<number | null>;
  dataCompletenessStatus: DataCompletenessStatus;
  dataCompletenessReason: string;
  dataCompletenessIssues: string[];
  consumptionFluctuation: ConsumptionFluctuation | null;
}

function metricDeviation(
  metric: CalculatedIntensityMetric,
  period: FlowPeriod,
  compare: string,
  previousMetric?: CalculatedIntensityMetric,
) {
  if (period.grain === 'month') {
    const current = metric.monthlyMetrics[period.month - 1];
    if (!current || current.value === null) return { value: null, label: '—' as const };
    if (compare === '环比') return { value: current.momChange, label: '环比' as const };
    return { value: current.yoyChange, label: '同比' as const };
  }
  if (compare === '环比') return { value: null, label: '—' as const };
  if (metric.value === null || previousMetric?.value === null || previousMetric?.value === undefined || previousMetric.value === 0) {
    return { value: null, label: '同比' as const };
  }
  return { value: (metric.value - previousMetric.value) / previousMetric.value * 100, label: '同比' as const };
}

function buildIntensityDeviationMap(year: number, period: FlowPeriod, compare: string) {
  const views = buildIntensityCalculationViews(year, 'unit', 'level1');
  const previousViews = buildIntensityCalculationViews(year - 1, 'unit', 'level1');
  return new Map(views.map((view) => {
    const metrics = view.metrics.filter((item) => item.resultType === 'ok');
    const previous = previousViews.find((item) => item.object.objectId === view.object.objectId);
    const candidates = metrics.map((metric) => {
      const previousMetric = previous?.metrics.find((item) => item.intensityMetricId === metric.intensityMetricId);
      const yoy = metricDeviation(metric, period, '同比', previousMetric);
      const mom = metricDeviation(metric, period, '环比', previousMetric);
      const currentIndex = period.grain === 'month' ? period.month - 1 : 11;
      let attentionStreak = 0;
      for (let index = currentIndex; index >= 0; index -= 1) {
        const monthly = metric.monthlyMetrics[index];
        const risk = Math.max(Math.abs(monthly?.momChange ?? 0), Math.abs(monthly?.yoyChange ?? 0));
        if (risk < ENERGY_DEVIATION_ATTENTION) break;
        attentionStreak += 1;
      }
      return { metric, deviation: compare === '环比' ? mom : yoy, yoy: yoy.value, mom: mom.value, attentionStreak };
    }).filter((item) => item.yoy !== null || item.mom !== null);
    const selected = candidates.sort((left, right) => Math.max(Math.abs(right.yoy ?? 0), Math.abs(right.mom ?? 0)) - Math.max(Math.abs(left.yoy ?? 0), Math.abs(left.mom ?? 0)))[0];
    return [view.object.objectId, selected ? {
      metricName: selected.metric.name,
      value: period.grain === 'month' ? selected.metric.monthlyMetrics[period.month - 1]?.value ?? null : selected.metric.value,
      unit: selected.metric.unit,
      deviation: selected.deviation.value,
      label: selected.deviation.label,
      yoyDeviation: selected.yoy,
      momDeviation: selected.mom,
      attentionStreak: selected.attentionStreak,
      monthlyValues: selected.metric.monthlyMetrics.map((item) => item.value),
      monthlyMomChanges: selected.metric.monthlyMetrics.map((item) => item.momChange),
      monthlyYoyChanges: selected.metric.monthlyMetrics.map((item) => item.yoyChange),
      source: `能耗指标｜${selected.metric.name}｜${selected.metric.unit}`,
    } : null];
  }));
}

function buildBenchmarkDeviationMap(year: number, period: FlowPeriod, strictMonthly = false) {
  const rows = buildBenchmarkDataset(year).rows.filter((row) =>
    row.objectTypeKey === 'unit'
    && row.energyUnitId
    && row.targetConfigured
    && row.target > 0
    && row.available,
  );
  const result = new Map<string, {
    metricName: string;
    unit: string;
    actual: number | null;
    target: number;
    monthlyActuals: Array<number | null>;
    monthlyTargets: Array<number | null>;
    deviation: number | null;
    direction: 'low' | 'high';
  }>();
  rows.forEach((row) => {
    const monthlyActual = period.grain === 'month'
      ? row.monthlyMetrics?.[period.month - 1]?.actual ?? null
      : null;
    const actual = period.grain === 'month' ? monthlyActual : row.actual;
    const target = period.grain === 'month'
      ? row.monthlyTargets?.[period.month - 1] ?? (strictMonthly ? 0 : row.target)
      : row.target;
    const candidate = {
      metricName: row.metricName,
      unit: row.unit,
      actual,
      target,
      monthlyActuals: row.monthlyMetrics?.map((item) => item.actual) ?? [],
      monthlyTargets: row.monthlyTargets?.length ? row.monthlyTargets : Array.from({ length: 12 }, () => target),
      deviation: actual !== null && target > 0 ? (actual - target) / target * 100 : null,
      direction: row.direction,
    };
    const current = result.get(row.energyUnitId!);
    const risk = candidate.deviation === null
      ? Number.NEGATIVE_INFINITY
      : candidate.direction === 'high' ? -candidate.deviation : candidate.deviation;
    const currentRisk = current?.deviation === null || current?.deviation === undefined
      ? Number.NEGATIVE_INFINITY
      : current.direction === 'high' ? -current.deviation : current.deviation;
    if (!current || risk > currentRisk) result.set(row.energyUnitId!, candidate);
  });
  return result;
}

function buildDataCompletenessMap(year: number, period: FlowPeriod) {
  const views = buildIntensityCalculationViews(year, 'unit', 'level1');
  return new Map(views.map((view) => {
    const calculatedMetrics = view.metrics.filter((metric) => metric.resultType === 'ok');
    if (!calculatedMetrics.length) {
      return [view.object.objectId, {
        status: 'incomplete' as const,
        reason: view.pendingReasons[0] ?? '缺少能源数据或运营数据',
        issues: view.pendingReasons,
      }];
    }
    if (period.grain === 'month') {
      const hasCurrentMonthData = calculatedMetrics.some((metric) => metric.monthlyMetrics[period.month - 1]?.status === '已计算');
      const operationRecords = listV11OperationMetrics().filter((record) => record.year === year && record.energyUnitId === view.object.energyUnitId);
      const annualOnlyOperation = operationRecords.length > 0 && operationRecords.every((record) => record.entryMode === 'annual');
      const periodIssues = hasCurrentMonthData
        ? []
        : annualOnlyOperation
          ? [`当前月度指标缺少可计算的运营分母：${operationRecords.map((record) => record.metricName).join('、')}（该指标仅维护年度值，月度无需补录）`]
          : view.pendingReasons.length ? view.pendingReasons : [`当前期间缺少${period.month}月能耗指标数据`];
      return [view.object.objectId, {
        status: hasCurrentMonthData ? 'complete' as const : 'incomplete' as const,
        reason: hasCurrentMonthData ? '当前期间能源与运营数据完整' : `当前期间缺少${period.month}月能耗指标数据`,
        issues: periodIssues,
      }];
    }
    return [view.object.objectId, { status: 'complete' as const, reason: '年度能源与运营数据完整', issues: [] }];
  }));
}

function buildConsumptionFluctuationMap(year: number, period: FlowPeriod) {
  const monthLimit = period.grain === 'month'
    ? period.month
    : year === ENERGY_QUERY_CURRENT_YEAR ? ENERGY_QUERY_REPORTED_MONTH : 12;
  const result = new Map<string, ConsumptionFluctuation | null>();
  const units = listEnergyUnits(year).filter((unit) => unit.unitLevel === 'level1');

  units.forEach((unit) => {
    const dataset = buildEnergyQueryDataset({ year, period: 'year', month: monthLimit, energyUnitId: unit.energyUnitId });
    const candidates: ConsumptionFluctuation[] = [];
    dataset.rows.forEach((row) => {
      const profile = getEnergyQueryConsumptionProfile(row, monthLimit);
      if (!profile.canJudge) return;
      const average = profile.average!;
      const anomalies = profile.months.filter((item) => item.status === '偏高' || item.status === '偏低');
      const selected = period.grain === 'month'
        ? anomalies.find((item) => item.month === period.month)
        : [...anomalies].sort((left, right) => Math.abs(right.deviation!) - Math.abs(left.deviation!))[0];
      if (selected) candidates.push({
        energyTypeName: row.energyTypeName,
        month: selected.month,
        value: selected.standardCoalAmount!,
        average,
        deviation: selected.deviation!,
        direction: selected.status as '偏高' | '偏低',
        validMonthCount: profile.validMonthCount,
      });
    });
    result.set(unit.energyUnitId, candidates.sort((left, right) => Math.abs(right.deviation) - Math.abs(left.deviation))[0] ?? null);
  });
  return result;
}

export function buildStrategyEfficiencySignals(year: number, period: FlowPeriod) {
  const intensity = buildIntensityDeviationMap(year, period, '同比');
  const benchmark = buildBenchmarkDeviationMap(year, period);
  const completeness = buildDataCompletenessMap(year, period);
  return new Map(listEnergyUnits().filter((unit) => unit.parentEnergyUnitId === null).map((unit) => {
    const intensityRow = intensity.get(unit.energyUnitId);
    const benchmarkRow = benchmark.get(unit.energyUnitId);
    const complete = completeness.get(unit.energyUnitId);
    const benchmarkRisk = benchmarkRow?.deviation === null || benchmarkRow?.deviation === undefined
      ? null
      : benchmarkRow.direction === 'high' ? -benchmarkRow.deviation : benchmarkRow.deviation;
    const trendRisk = Math.max(Math.abs(intensityRow?.yoyDeviation ?? 0), Math.abs(intensityRow?.momDeviation ?? 0));
    const trendHigh = trendRisk >= ENERGY_DEVIATION_HIGH
      || (trendRisk >= ENERGY_DEVIATION_ATTENTION && (intensityRow?.attentionStreak ?? 0) >= 2);
    const benchmarkRiskLevel = benchmarkRisk !== null && benchmarkRisk >= ENERGY_DEVIATION_HIGH
      ? '高风险'
      : benchmarkRisk !== null && benchmarkRisk >= ENERGY_DEVIATION_ATTENTION
        ? '对标关注'
        : null;
    const trendRiskLevel = trendHigh
      ? '趋势恶化'
      : trendRisk >= ENERGY_DEVIATION_ATTENTION
        ? '趋势关注'
        : null;
    const status = complete?.status !== 'complete'
      ? '待完善'
      : benchmarkRiskLevel
        ?? trendRiskLevel
        ?? '正常';
    const ruleCode = status === '待完善'
      ? 'METRIC_PERIOD_INCOMPLETE'
      : benchmarkRiskLevel
        ? 'BENCHMARK_DEVIATION'
        : trendRiskLevel
          ? 'INTENSITY_TREND_DEVIATION'
          : 'NO_DIAGNOSIS';
    const actionCode = status === '待完善'
      ? 'GO_INTENSITY'
      : benchmarkRiskLevel
        ? 'GO_BENCHMARK'
        : trendRiskLevel
          ? 'GO_INTENSITY'
          : 'VIEW_DETAIL';
    const evidence = status === '待完善'
      ? '能效指标数据待完善'
      : benchmarkRiskLevel && benchmarkRow
        ? `${benchmarkRow.metricName}对标${(benchmarkRisk ?? 0) >= 0 ? '+' : ''}${format(benchmarkRisk ?? 0, 1)}%`
        : trendRiskLevel && intensityRow?.yoyDeviation !== null && intensityRow?.yoyDeviation !== undefined
          ? `${intensityRow.metricName}同比${intensityRow.yoyDeviation >= 0 ? '+' : ''}${format(intensityRow.yoyDeviation, 1)}%`
          : '能效指标已计算，暂无明显偏差';
    return [unit.energyUnitId, {
      status,
      ruleCode,
      actionCode,
      evidence,
      dataIssue: complete?.reason ?? '缺少能源数据或运营数据',
      dataIssues: complete?.issues ?? [complete?.reason ?? '缺少能源数据或运营数据'],
      metricName: intensityRow?.metricName ?? benchmarkRow?.metricName ?? '能耗指标',
      value: intensityRow?.value ?? null,
      unit: intensityRow?.unit ?? '—',
    }];
  }));
}

function format(value: number | null, digits = 0) {
  return (value ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

function Page({ children, toast }: { children: ReactNode; toast: string }) {
  return <div className={`${styles.page} ${styles.balancePage}`}>{children}<Toast message={toast} /></div>;
}

const balanceIcons = {
  input: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  scale: 'M12 3v18m-5 0h10M4 7h16M6 7l-4 8h8L6 7Zm12 0-4 8h8l-4-8Z',
  warning: 'm10.4 4.3-8 13.5A2 2 0 0 0 4.1 21h15.8a2 2 0 0 0 1.7-3.2l-8-13.5a1.8 1.8 0 0 0-3.2 0ZM12 9v4m0 4h.01',
  confirmed: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM8 12l3 3 5-6',
  flow: 'M12 3v5m-7 9v-5h14v5M9 3h6v5H9ZM2 17h6v5H2Zm14 0h6v5h-6Z',
  diagnosis: 'M4 21v-7h3v7m4 0V4h3v17m4 0V9h3v12',
  production: 'M3 20V9l6 4V8l6 4V5h5l1 15H3Zm4-4h.01m5 0h.01m5 0h.01',
  conversion: 'M4 12a8 8 0 0 1 14-5m0-4v4h-4m6 5a8 8 0 0 1-14 5m0 4v-4h4',
  auxiliary: 'm12 2 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 15l9 5 9-5',
  external: 'M8 3v7m8-7v7M6 10h12v3a6 6 0 0 1-12 0v-3Zm6 9v3',
};

function BalanceIcon({ name }: { name: keyof typeof balanceIcons }) {
  return <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={balanceIcons[name]} /></svg>;
}

function Kpi({
  label,
  value,
  unit,
  sub,
  icon,
  rate,
}: {
  label: string;
  value: string;
  unit: string;
  sub: ReactNode;
  icon: 'input' | 'scale' | 'warning';
  rate?: number | null;
}) {
  return <div className={`${styles.card} ${styles.balanceKpi}`} data-icon={icon}>
    <div className={styles.balanceKpiIcon}><BalanceIcon name={icon} /></div>
    <div className={styles.balanceKpiCopy}>
      <span>{label}</span>
      <strong>{value}<small>{unit}</small></strong>
      <p>{sub}</p>
    </div>
    {icon === 'input' && <div className={styles.balanceKpiDecoration}><BalanceIcon name="input" /></div>}
    {rate != null && <svg className={styles.balanceKpiRing} viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="26" />
      <circle cx="32" cy="32" r="26" pathLength="100" strokeDasharray={`${Math.min(100, Math.max(0, rate))} 100`} />
    </svg>}
  </div>;
}

function buildUnitBalanceRows(
  sourceRows: FlowLevelTwoBalanceRow[],
  units: ReturnType<typeof listEnergyUnits>,
  dataset: FlowAnalysisDataset,
  intensityDeviations: ReturnType<typeof buildIntensityDeviationMap>,
  benchmarkDeviations: ReturnType<typeof buildBenchmarkDeviationMap>,
  dataCompleteness: ReturnType<typeof buildDataCompletenessMap>,
  consumptionFluctuations: ReturnType<typeof buildConsumptionFluctuationMap>,
) {
  return units.map<UnitBalanceRow>((unit) => {
    const rows = sourceRows.filter((row) => row.level1EnergyUnitId === unit.energyUnitId);
    const energyInputStandardAmount = rows.reduce((total, row) => total + row.distributionStandardAmount, 0);
    // The phase-one object balance stops at level-one allocation. Missing
    // level-two decomposition is data-completeness evidence, not an allocation
    // loss attributed to the parent unit.
    const effectiveUseStandardAmount = energyInputStandardAmount;
    const recoveredStandardAmount = 0;
    const externalOutputStandardAmount = dataset.detailRows
      .filter((row) => row.stage === '外部输出' && row.energyUnitName === unit.energyUnitName)
      .reduce((total, row) => total + row.standardCoalAmount, 0);
    const balanceDifferenceStandardAmount = 0;
    const deviationRate = energyInputStandardAmount > 0
      ? balanceDifferenceStandardAmount / energyInputStandardAmount * 100
      : null;
    const status: UnitBalanceStatus = energyInputStandardAmount <= 0 ? '待完善' : '正常';
    return {
      energyUnitId: unit.energyUnitId,
      energyUnitName: unit.energyUnitName,
      unitType: unit.unitType,
      energyInputStandardAmount,
      effectiveUseStandardAmount,
      recoveredStandardAmount,
      externalOutputStandardAmount,
      balanceDifferenceStandardAmount,
      deviationRate,
      status,
      sourceRows: rows,
      intensityMetricName: intensityDeviations.get(unit.energyUnitId)?.metricName ?? '暂无已计算能耗指标',
      intensityMetricValue: intensityDeviations.get(unit.energyUnitId)?.value ?? null,
      intensityMetricUnit: intensityDeviations.get(unit.energyUnitId)?.unit ?? '—',
      intensityDeviation: intensityDeviations.get(unit.energyUnitId)?.deviation ?? null,
      intensityDeviationLabel: intensityDeviations.get(unit.energyUnitId)?.label ?? '—',
      intensityYoYDeviation: intensityDeviations.get(unit.energyUnitId)?.yoyDeviation ?? null,
      intensityMoMDeviation: intensityDeviations.get(unit.energyUnitId)?.momDeviation ?? null,
      intensityTrendAttentionStreak: intensityDeviations.get(unit.energyUnitId)?.attentionStreak ?? 0,
      intensityMonthlyValues: intensityDeviations.get(unit.energyUnitId)?.monthlyValues ?? [],
      intensityMonthlyMomChanges: intensityDeviations.get(unit.energyUnitId)?.monthlyMomChanges ?? [],
      intensityMonthlyYoyChanges: intensityDeviations.get(unit.energyUnitId)?.monthlyYoyChanges ?? [],
      intensitySource: intensityDeviations.get(unit.energyUnitId)?.source ?? '能耗指标数据待完善',
      benchmarkMetricName: benchmarkDeviations.get(unit.energyUnitId)?.metricName ?? '—',
      benchmarkMetricUnit: benchmarkDeviations.get(unit.energyUnitId)?.unit ?? '—',
      benchmarkDeviation: benchmarkDeviations.get(unit.energyUnitId)?.deviation ?? null,
      benchmarkActual: benchmarkDeviations.get(unit.energyUnitId)?.actual ?? null,
      benchmarkTarget: benchmarkDeviations.get(unit.energyUnitId)?.target ?? null,
      benchmarkDirection: benchmarkDeviations.get(unit.energyUnitId)?.direction ?? null,
      benchmarkMonthlyActuals: benchmarkDeviations.get(unit.energyUnitId)?.monthlyActuals ?? [],
      benchmarkMonthlyTargets: benchmarkDeviations.get(unit.energyUnitId)?.monthlyTargets ?? [],
      dataCompletenessStatus: rows.length && dataCompleteness.get(unit.energyUnitId)?.status === 'complete' ? 'complete' : 'incomplete',
      dataCompletenessReason: rows.length ? dataCompleteness.get(unit.energyUnitId)?.reason ?? '缺少可追溯的能耗指标数据' : '当前期间未找到能源消费记录',
      dataCompletenessIssues: rows.length
        ? dataCompleteness.get(unit.energyUnitId)?.issues?.length
          ? dataCompleteness.get(unit.energyUnitId)!.issues
          : [dataCompleteness.get(unit.energyUnitId)?.reason ?? '缺少可追溯的能耗指标数据']
        : ['当前期间未找到能源消费记录'],
      consumptionFluctuation: consumptionFluctuations.get(unit.energyUnitId) ?? null,
    };
  });
}

function initialBalanceFilters(search: string) {
  const params = new URLSearchParams(search);
  const requestedYear = Number(params.get('year'));
  const requestedMonth = Number(params.get('month'));
  return {
    year: isDataYear(String(requestedYear)) ? requestedYear : 2026,
    period: params.get('grain') === 'year' ? 'year' as const : 'month' as const,
    month: Number.isInteger(requestedMonth) && requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : 6,
  };
}

export function BalanceOptimizationPage() {
  const { search } = useLocation();
  const navigate = useNavigate();
  const [initialFilters] = useState(() => initialBalanceFilters(search));
  const [toast, setToast] = useState('');
  const [selectedUnit, setSelectedUnit] = useState<UnitBalanceRow | null>(null);
  const [selectedTrackingUnit, setSelectedTrackingUnit] = useState<TrackingSelection | null>(null);
  const issueListRef = useRef<HTMLDivElement>(null);
  const [selectedDiagnosisMode, setSelectedDiagnosisMode] = useState<DiagnosisMode>('benchmark');
  const [taskStatuses, setTaskStatuses] = useState<Record<string, BalanceTaskStatus>>(() => listBalanceTaskStatuses({
    year: initialFilters.year,
    grain: initialFilters.period,
    month: initialFilters.month,
  }));
  const [taskRecords, setTaskRecords] = useState<Record<string, BalanceTaskRecord>>(() => listBalanceTaskRecords({
    year: initialFilters.year,
    grain: initialFilters.period,
    month: initialFilters.month,
  }));
  const [year, setYear] = useState(initialFilters.year);
  const [period, setPeriod] = useState<'month' | 'year'>(initialFilters.period);
  const [month, setMonth] = useState(initialFilters.month);
  const [applied, setApplied] = useState({
    ...initialFilters,
  });
  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 1800);
  };
  const levelOneUnits = useMemo(
    () => listEnergyUnits(applied.year).filter((unit) => unit.unitLevel === 'level1'),
    [applied.year],
  );
  const analysisPeriod = useMemo<FlowPeriod>(() => ({
    year: applied.year,
    grain: applied.period,
    month: applied.month,
  }), [applied.month, applied.period, applied.year]);
  const levelOneDataset = useMemo(
    () => buildFlowAnalysisDataset(analysisPeriod, 'level1'),
    [analysisPeriod],
  );
  const levelTwoDataset = useMemo(
    () => buildFlowAnalysisDataset(analysisPeriod, 'level2'),
    [analysisPeriod],
  );
  const intensityDeviations = useMemo(
    () => buildIntensityDeviationMap(applied.year, analysisPeriod, '同比'),
    [analysisPeriod, applied.year],
  );
  const benchmarkDeviations = useMemo(
    () => buildBenchmarkDeviationMap(applied.year, analysisPeriod, true),
    [analysisPeriod, applied.year],
  );
  const dataCompleteness = useMemo(
    () => buildDataCompletenessMap(applied.year, analysisPeriod),
    [analysisPeriod, applied.year],
  );
  const consumptionFluctuations = useMemo(
    () => buildConsumptionFluctuationMap(applied.year, analysisPeriod),
    [analysisPeriod, applied.year],
  );
  const allUnitRows = useMemo(
    () => buildUnitBalanceRows(levelTwoDataset.levelTwoBalanceRows, levelOneUnits, levelOneDataset, intensityDeviations, benchmarkDeviations, dataCompleteness, consumptionFluctuations),
    [benchmarkDeviations, consumptionFluctuations, dataCompleteness, intensityDeviations, levelOneDataset, levelOneUnits, levelTwoDataset.levelTwoBalanceRows],
  );
  const assistantObjects = useMemo(() => buildBalanceAiObjects(analysisPeriod.year, analysisPeriod.grain, analysisPeriod.month), [analysisPeriod]);
  const assistantFacts = useMemo(() => ({
    ...buildBalanceAiFacts(analysisPeriod, levelOneDataset, assistantObjects),
    sourceDescription: '当前页面已应用的能流、能耗指标、能效对标和能源消费数据',
    ruleVersion: '能效平衡诊断规则 2026-11-25 A',
    ruleCoverage: {
      units: allUnitRows.length,
      benchmark: allUnitRows.filter((row) => row.benchmarkDeviation !== null && benchmarkGap(row) !== null).length,
      intensityTrend: allUnitRows.filter((row) => row.intensityYoYDeviation !== null || row.intensityMoMDeviation !== null).length,
    },
  }), [analysisPeriod, levelOneDataset, assistantObjects, allUnitRows]);
  const decision = useMemo(() => evaluateBalance(assistantFacts), [assistantFacts]);
  const visibleUnitRows = allUnitRows.map(row => ({...row, findings: decision.highlights.find(h => h.objectId === row.energyUnitId)?.reportFindings ?? []}));
  const totals = useMemo(() => {
    const summary = summarizeFlowBalance(levelOneDataset, levelTwoDataset, 'enterprise');
    return {
      input: summary.inputStandardCoalAmount,
      available: summary.availableStandardCoalAmount,
      effectiveUse: summary.effectiveUseStandardCoalAmount,
      external: summary.externalOutputStandardCoalAmount,
      directExternal: summary.directExternalOutputStandardCoalAmount,
      difference: summary.differenceStandardCoalAmount,
      overAllocated: summary.overAllocatedStandardCoalAmount,
    };
  }, [levelOneDataset, levelTwoDataset]);
  const confirmedAmount = totals.effectiveUse + totals.directExternal;
  const confirmationRate = totals.available > 0 ? confirmedAmount / totals.available * 100 : null;
  const unmatchedEnergy = totals.difference;
  const overAllocatedEnergy = totals.overAllocated;
  const enterpriseIssueEvidence = decision.highlights.find(h=>h.objectId==='enterprise')?.evidence ?? '';
  const diagnosticRows = visibleUnitRows.filter((row) => diagnosticSignals(row).issue !== '暂无明显异常');
  const enterpriseFlowStatus = taskStatuses[ENTERPRISE_BALANCE_ID] ?? '待核查';
  const exceptionCount = diagnosticRows.filter((row) => (taskStatuses[row.energyUnitId] ?? '待核查') !== '已完成').length
    + (enterpriseIssueEvidence && enterpriseFlowStatus !== '已完成' ? 1 : 0);
  const allocation = useMemo(() => levelOneDataset.levelOneDistributionByUnit.reduce((result, row) => {
    const unitType = levelOneUnits.find((unit) => unit.energyUnitId === row.energyUnitId)?.unitType;
    if (unitType === '生产单元') result.production += row.standardCoalAmount;
    else if (unitType === '能源转换系统' || unitType === '能源转换子系统') result.power += row.standardCoalAmount;
    else result.auxiliary += row.standardCoalAmount;
    return result;
  }, { production: 0, power: 0, auxiliary: 0 }), [levelOneDataset, levelOneUnits]);
  const applyPeriod = (next: typeof applied) => {
    setApplied(next);
    setTaskStatuses(listBalanceTaskStatuses({ year: next.year, grain: next.period, month: next.month }));
    setTaskRecords(listBalanceTaskRecords({ year: next.year, grain: next.period, month: next.month }));
    navigate({ pathname: '/asset-strategy/balance', search: `?${new URLSearchParams({ year: String(next.year), grain: next.period, month: String(next.month) })}` }, { replace: true });
    const periodLabel = next.period === 'year' ? `${next.year} 年度` : `${next.year} 年 ${next.month} 月`;
    notify(`已更新至${periodLabel}`);
  };
  const applyFilters = () => applyPeriod({ year, period, month });

  const changePeriod = (nextPeriod: 'month' | 'year') => {
    if (nextPeriod === applied.period) return;
    setPeriod(nextPeriod);
    applyPeriod({ ...applied, period: nextPeriod });
  };

  const resetFilters = () => {
    setYear(2026);
    setPeriod('month');
    setMonth(6);
    setApplied({ year: 2026, period: 'month', month: 6 });
    setTaskStatuses(listBalanceTaskStatuses({ year: 2026, grain: 'month', month: 6 }));
    setTaskRecords(listBalanceTaskRecords({ year: 2026, grain: 'month', month: 6 }));
    navigate('/asset-strategy/balance', { replace: true });
    notify('筛选条件已重置');
  };

  const openDiagnosis = (row: UnitBalanceRow, mode?: DiagnosisMode) => {
    const nextMode = mode ?? (row.consumptionFluctuation
      ? 'consumption'
      : row.benchmarkDeviation !== null && (benchmarkGap(row) ?? 0) >= ENERGY_DEVIATION_ATTENTION
        ? 'benchmark'
        : 'trend');
    setSelectedDiagnosisMode(nextMode);
    setSelectedUnit(row);
  };
  const openTracking = (row: UnitBalanceRow) => {
    setSelectedUnit(null);
    const signal = diagnosticSignals(row);
    setSelectedTrackingUnit({
      energyUnitId: row.energyUnitId,
      energyUnitName: row.energyUnitName,
      unitType: row.unitType,
      intensityMetricName: row.intensityMetricName,
      issueSource: diagnosticSource(row),
      issueType: signal.issue === '能流异常' ? '能源分配缺失' : signal.issue === '能效偏离' ? '能效对标偏离' : signal.issue,
      evidence: diagnosisBasis(row),
      action: optimizationDirection(row),
    });
  };
  const openEnterpriseTracking = () => {
    setSelectedUnit(null);
    setSelectedTrackingUnit({
      energyUnitId: ENTERPRISE_BALANCE_ID,
      energyUnitName: '全企业',
      unitType: '企业级问题',
      intensityMetricName: '能源平衡',
      issueSource: '能源平衡',
      issueType: '能源分配异常',
      evidence: enterpriseIssueEvidence,
      action: '核对能源分配、终端利用和外部输出记录',
    });
  };
  const saveTaskProgressById = (energyUnitId: string, energyUnitName: string, record: BalanceTaskRecord) => {
    const savedRecord = saveBalanceTaskRecord(analysisPeriod, energyUnitId, record);
    setTaskRecords((current) => ({ ...current, [energyUnitId]: savedRecord }));
    setTaskStatuses((current) => ({ ...current, [energyUnitId]: savedRecord.status }));
    notify(`${energyUnitName}处理进展已保存`);
  };
  const navigateFromDiagnosis = (path: string, targetRow?: UnitBalanceRow) => {
    const targetUnitId = targetRow?.energyUnitId ?? selectedUnit?.energyUnitId ?? 'enterprise';
    const params = new URLSearchParams({
      year: String(applied.year),
      grain: applied.period,
      month: String(applied.month),
      scope: targetUnitId,
      returnTo: `/asset-strategy/balance?${new URLSearchParams({ year: String(applied.year), grain: applied.period, month: String(applied.month) })}`,
    });
    if (path === '/energy-analysis/benchmarking') {
      params.set('objectType', 'unit');
      params.set('objectId', targetUnitId);
    }
    if (path === '/data-management/energy-data' || path === '/data-management/operations') {
      params.set('scopeLevel', '一级用能单元');
      params.set('unitId', targetUnitId);
      params.set('keyword', targetRow?.energyUnitName ?? selectedUnit?.energyUnitName ?? '');
    }
    if (path === '/energy-analysis/intensity') params.set('objectId', targetUnitId);
    setSelectedUnit(null);
    navigate(`${path}?${params}`);
  };

  return <Page toast={toast}>
    <BalanceFilters
      setYear={setYear}
      period={period}
      year={year}
      setPeriod={changePeriod}
      month={month}
      setMonth={setMonth}
      onQuery={applyFilters}
      onReset={resetFilters}
    />
    <div className={`${styles.kpiThree} ${styles.balanceKpiThree}`}>
      <Kpi icon="input" label="能源输入量" value={format(totals.input, 1)} unit="tce" sub="当前统计范围内的能源输入" />
      <Kpi icon="scale" label="能源平衡率" value={confirmationRate === null ? '—' : format(confirmationRate, 2)} unit={confirmationRate === null ? '' : '%'} rate={confirmationRate} sub="已确认去向 ÷ 可供分配能源" />
      <Kpi icon="warning" label="待处理问题" value={String(exceptionCount)} unit="个" sub="当前统计范围内未完成的问题" />
    </div>
    <div className={`${styles.twoColumns} ${styles.balanceColumns}`}>
      <section className={`${styles.card} ${styles.panel}`}>
        <div className={styles.panelHead}>
          <h2><BalanceIcon name="flow" />能源分配平衡概览</h2>
          <span className={styles.balancePanelTools}>单位 tce <span className={styles.balanceInfo} role="img" aria-label="统计口径说明" tabIndex={0} aria-describedby="balance-flow-basis">
            <span aria-hidden="true">ⓘ</span>
            <span id="balance-flow-basis" role="tooltip">流带宽度与节点高度按能源量绘制，零值只显示去向标签。占比＝该去向能源量 ÷ 可供分配能源。系统分配按一级用能单元归属统计，未匹配能源对应未分配量。外供输出合计包含直接外供和能源转换后的外供。可供量与图示去向总量有差异时，源节点按图示去向总量绘制。</span>
          </span></span>
        </div>
        <BalanceOverview
          key={`${applied.year}-${applied.period}-${applied.month}`}
          available={totals.available}
          confirmed={confirmedAmount}
          production={allocation.production}
          power={allocation.power}
          auxiliary={allocation.auxiliary}
          external={totals.directExternal}
          unmatched={unmatchedEnergy}
        />
        <BalanceIssueHint external={totals.external} directExternal={totals.directExternal} />
      </section>
      <section className={`${styles.card} ${styles.panel}`}>
        <div className={styles.panelHead}>
          <h2><BalanceIcon name="diagnosis" />能效与能耗诊断状态</h2>
        </div>
        <EnergyDiagnosisPanel rows={visibleUnitRows} period={analysisPeriod} onOpen={openDiagnosis}
          onInspectData={() => navigate(`/energy-analysis/intensity?year=${applied.year}&grain=${applied.period}&month=${applied.month}&objectType=unit`)} />
      </section>
    </div>
    <section className={`${styles.card} ${styles.tableCard}`}>
      <div className={styles.panelHead}>
        <h2>异常问题清单</h2>
        <span>按对象汇总对标、指标变化和消费波动</span>
      </div>
      <UnitBalanceTable
        issueListRef={issueListRef}
        rows={diagnosticRows}
        taskStatuses={taskStatuses}
        enterpriseFlow={enterpriseIssueEvidence ? { evidence: enterpriseIssueEvidence, status: enterpriseFlowStatus } : undefined}
        onOpenTracking={openTracking}
        onEnterpriseTracking={openEnterpriseTracking}
      />
    </section>
    <BalanceAiAssistant notify={notify} pageFilters={applied} onApplyHistoryFilters={({ year, period, month }) => {
      setYear(year);
      setPeriod(period);
      setMonth(month);
      applyPeriod({ year, period, month });
    }} context={{
      organization: DEMO_ORGANIZATION_NAME,
      facts: assistantFacts,
      objects: assistantObjects.map((object) => {
        const row = allUnitRows.find((item) => item.energyUnitId === object.id);
        return {
          ...object,
          evidence: [...object.evidence, ...(object.id === 'enterprise' ? [
            { label: '能源输入量', value: `${format(totals.input, 1)} tce`, note: '能源平衡统一聚合；父子层级不重复相加' },
            { label: '能源去向确认率', value: confirmationRate === null ? '—' : `${format(confirmationRate, 2)} %`, note: '已确认去向 ÷ 可供分配能源，不代表物理效率' },
            { label: '未匹配能源', value: `${format(unmatchedEnergy, 1)} tce`, note: '管理差额，不等同物理损失；各能源原始差额需另核对，不能据净额判定平衡' },
            { label: '超分配能源', value: `${format(overAllocatedEnergy, 1)} tce`, note: '读取既有能流聚合，不与未匹配量抵消' },
          ] : []), ...(row ? [
            { label: row.intensityMetricName, value: row.intensityMetricValue === null ? '暂不可计算' : `${format(row.intensityMetricValue, 3)} ${row.intensityMetricUnit}`, note: row.intensitySource },
            { label: '能效对标', value: row.benchmarkActual === null ? '暂不可比较' : `${format(row.benchmarkActual, 3)} ${row.benchmarkMetricUnit}`, note: `${row.benchmarkMetricName}；目标 ${row.benchmarkTarget === null ? '未配置' : format(row.benchmarkTarget, 3)}；来源：既有对标程序` },
          ] : [])],
          gaps: [...object.gaps, ...(row ? row.dataCompletenessStatus === 'incomplete' ? row.dataCompletenessIssues : [] : ['本对象尚未接入完整的同口径指标、对标和能流核查；已有消费事实不代表能效判断已完成。'])],
        };
      }),
      period: applied.period === 'year' ? `${applied.year} 年度` : `${applied.year} 年 ${applied.month} 月`,
      cutoff: '',
      evidence: [
        { label: '能源输入量', value: `${format(totals.input, 1)} tce`, note: '当前期间能源输入' },
        { label: '可供分配能源', value: `${format(totals.available, 1)} tce`, note: '当前企业分配口径' },
        { label: '能源平衡率', value: confirmationRate === null ? '—' : `${format(confirmationRate, 2)} %`, note: '已确认去向 ÷ 可供分配能源' },
        { label: '未匹配能源', value: `${format(unmatchedEnergy, 1)} tce`, note: '管理差额，不等同于物理损失' },
      ],
      pendingCount: exceptionCount,
      issues: [
        ...(enterpriseIssueEvidence ? [{ objectId: 'enterprise', object: '全企业', issue: '能源分配异常', evidence: enterpriseIssueEvidence, action: '核对能源分配、终端利用和外部输出记录', status: enterpriseFlowStatus }] : []),
        ...diagnosticRows.map((row) => ({
          objectId: row.energyUnitId, object: row.energyUnitName, issue: diagnosticSignals(row).issue,
          evidence: diagnosisBasis(row), action: optimizationDirection(row), status: taskStatuses[row.energyUnitId] ?? '待核查',
          codes: buildDiagnosticIssues(row).map((item) => item.code),
          consumptionSignal: row.consumptionFluctuation ?? undefined,
          efficiencyMetricNames: applied.period === 'year' ? [row.intensityMetricName, row.benchmarkMetricName] : undefined,
        })),
      ],
    }} />
    {selectedUnit && <BalanceDiagnosisDrawer
      selection={selectedUnit}
      mode={selectedDiagnosisMode}
      period={analysisPeriod}
      onClose={() => setSelectedUnit(null)}
      onNavigate={navigateFromDiagnosis}
    />}
    {selectedTrackingUnit && <BalanceTrackingModal
      selection={selectedTrackingUnit}
      period={analysisPeriod}
      taskRecord={taskRecords[selectedTrackingUnit.energyUnitId] ?? { status: '待核查', handlingNote: '', completionEvidence: '' }}
      onClose={() => setSelectedTrackingUnit(null)}
      onSaveTaskRecord={(record) => saveTaskProgressById(selectedTrackingUnit.energyUnitId, selectedTrackingUnit.energyUnitName, record)}
    />}
  </Page>;
}

function BalanceFilters({
  period,
  year,
  setYear,
  setPeriod,
  month,
  setMonth,
  onQuery,
  onReset,
}: {
  period: 'month' | 'year';
  year: number;
  setYear: (year: number) => void;
  setPeriod: (period: 'month' | 'year') => void;
  month: number;
  setMonth: (month: number) => void;
  onQuery: () => void;
  onReset: () => void;
}) {
  return <section className={`${styles.card} ${styles.filters}`}>
    <div className={styles.filterField}>
      <span>分析周期</span>
      <div className={styles.segment}>
        <button type="button" aria-pressed={period === 'month'} className={period === 'month' ? styles.segmentActive : ''} onClick={() => setPeriod('month')}>月度</button>
        <button type="button" aria-pressed={period === 'year'} className={period === 'year' ? styles.segmentActive : ''} onClick={() => setPeriod('year')}>年度</button>
      </div>
    </div>
    <Field label="年份"><YearInput aria-label="分析年度" value={String(year)} onChange={(value) => setYear(Number(value))} /></Field>
    {period === 'month' && <Field label="月份"><select value={month} onChange={(event) => setMonth(Number(event.target.value))}>{monthLabels.map((label, index) => <option value={index + 1} key={label}>{label}</option>)}</select></Field>}
    <div className={styles.filterSpacer} />
    <Button primary onClick={onQuery}>查询</Button>
    <Button onClick={onReset}>重置</Button>
  </section>;
}

function BalanceOverview({
  available,
  confirmed,
  production,
  power,
  auxiliary,
  external,
  unmatched,
}: {
  available: number;
  confirmed: number;
  production: number;
  power: number;
  auxiliary: number;
  external: number;
  unmatched: number;
}) {
  const [hoveredDestination, setHoveredDestination] = useState<string | null>(null);
  const [focusedDestination, setFocusedDestination] = useState<string | null>(null);
  const destinations = [
    { label: '生产系统', amount: production, tone: styles.balanceProduction, icon: 'production' as const },
    { label: '能源转换系统', amount: power, tone: styles.balanceConversion, icon: 'conversion' as const },
    { label: '辅助系统', amount: auxiliary, tone: styles.balanceAuxiliary, icon: 'auxiliary' as const },
    { label: '直接外供', amount: external, tone: styles.balanceExternal, icon: 'external' as const },
    { label: '未匹配能源', amount: unmatched, tone: styles.balanceUnmatched, icon: 'warning' as const },
  ].map((destination) => ({
    ...destination,
    share: available > 0 ? destination.amount / available * 100 : null,
  }));
  const positiveDestinations = destinations.filter(({ amount }) => amount > 0);
  const activeDestination = positiveDestinations.find(
    ({ label }) => label === (hoveredDestination ?? focusedDestination),
  );
  const flowTotal = positiveDestinations.reduce((total, { amount }) => total + amount, 0);
  const flowHeight = 152;
  const gap = 10;
  const sourceTop = (200 - flowHeight) / 2;
  const targetTop = sourceTop - (positiveDestinations.length - 1) * gap / 2;
  let sourceOffset = 0;
  const bands = positiveDestinations.map((destination, index) => {
    const height = destination.amount / flowTotal * flowHeight;
    const from = sourceTop + sourceOffset;
    const to = targetTop + sourceOffset + index * gap;
    sourceOffset += height;
    return { ...destination, height, from, to };
  });
  const sourceMatchesAvailable = Math.abs(flowTotal - available) < 0.000001;

  return <div className={styles.balanceOverview}>
    <dl className={styles.balanceOverviewMetrics}>
      <div><dt><span className={styles.balanceMetricIcon}><BalanceIcon name="input" /></span>可供分配能源</dt><dd>{format(available, 1)}</dd></div>
      <div><dt><span className={styles.balanceMetricIcon}><BalanceIcon name="confirmed" /></span>已确认去向</dt><dd>{format(confirmed, 1)}</dd></div>
      <div className={styles.balanceUnmatchedMetric}><dt><span className={styles.balanceMetricIcon}><BalanceIcon name="warning" /></span>未匹配能源</dt><dd>{format(unmatched, 1)}</dd></div>
    </dl>
    <figure className={styles.balanceFlowFigure}>
      <figcaption>能源分配流向</figcaption>
      <div className={styles.balanceSankeyViewport}>
        <div className={styles.balanceSankey}>
          <div className={styles.balanceSourceCard}>
            <BalanceIcon name="input" />
            <span>{sourceMatchesAvailable ? '可供分配能源' : '图示去向总量'}</span>
            <strong>{format(sourceMatchesAvailable ? available : flowTotal, 1)}</strong>
            <small>100%</small>
          </div>
          <div className={styles.balanceFlowPlot}>
            {bands.length > 0
              ? <svg viewBox="0 0 340 200" preserveAspectRatio="none" role="img" aria-label="能源去向桑基图，流带宽度与能源量成比例">
                {bands.map(({ label, amount, tone, height, from, to, share }) => {
                  const destinationIndex = destinations.findIndex((destination) => destination.label === label);
                  const labelCenter = (18 + destinationIndex * 38) * 200 / 188;
                  return <g key={label} className={tone}
                    data-highlighted={activeDestination ? activeDestination.label === label : undefined}
                    onMouseEnter={() => setHoveredDestination(label)}
                    onMouseLeave={() => setHoveredDestination(null)}
                  >
                    <title>{label} {format(amount, 1)} tce（{share === null ? '—' : `${share.toFixed(1)}%`}）</title>
                    <path d={`M0 ${from} C98 ${from} 172 ${to} 286 ${to} V${to + height} C172 ${to + height} 98 ${from + height} 0 ${from + height} Z`} />
                    <rect x="286" y={to} width="10" height={height} />
                    <path className={styles.balanceFlowLeader} d={`M296 ${to + height / 2} C317 ${to + height / 2} 316 ${labelCenter} 340 ${labelCenter}`} />
                  </g>;
                })}
                <rect className={styles.balanceFlowSource} x="0" y={sourceTop} width="8" height={flowHeight}>
                  <title>{sourceMatchesAvailable ? '可供分配能源' : '图示去向总量'} {format(flowTotal, 1)} tce（100%）</title>
                </rect>
              </svg>
              : <p className={styles.balanceOverviewEmpty}>当前期间无可绘制的能源流向</p>}
          </div>
          <ul className={styles.balanceDestinationNodes}>
            {destinations.map(({ label, amount, tone, share, icon }) => (
              <li key={label} className={tone}
                data-highlighted={activeDestination?.label === label ? true : undefined}
                tabIndex={amount > 0 ? 0 : undefined}
                onMouseEnter={() => setHoveredDestination(amount > 0 ? label : null)}
                onMouseLeave={() => setHoveredDestination(null)}
                onFocus={() => setFocusedDestination(label)}
                onBlur={() => setFocusedDestination(null)}
                title={`${label} ${format(amount, 1)} tce（${share === null ? '—' : `${share.toFixed(1)}%`}）`}
              >
                <span className={styles.balanceDestinationIcon}><BalanceIcon name={icon} /></span>
                <span className={styles.balanceDestinationName}>{label}</span>
                <strong>{format(amount, 1)}</strong>
                <span className={styles.balanceDestinationPercent}>{share === null ? '—' : `${share.toFixed(1)}%`}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <span className={styles.balanceFlowReadout} aria-live="polite">
        {activeDestination && `${activeDestination.label} ${format(activeDestination.amount, 1)} tce · ${activeDestination.share === null ? '—' : `${activeDestination.share.toFixed(1)}%`}`}
      </span>
    </figure>
  </div>;
}

function BalanceIssueHint({ external, directExternal }: {
  external: number;
  directExternal: number;
}) {
  return <div className={styles.balanceIssueHint}>
    <span className={styles.balanceExternalInfo} aria-hidden="true">ⓘ</span>
    <span>外供输出合计 {format(external, 1)} tce，其中直接外供 {format(directExternal, 1)} tce</span>
  </div>;
}

function EnergyDiagnosisPanel({
  rows,
  period,
  onOpen,
  onInspectData,
}: {
  rows: UnitBalanceRow[];
  period: FlowPeriod;
  onOpen: (row: UnitBalanceRow, mode?: DiagnosisMode) => void;
  onInspectData: () => void;
}) {
  const benchmarkIssueRows = rows.filter((row) => row.benchmarkDeviation !== null && (benchmarkGap(row) ?? 0) >= ENERGY_DEVIATION_ATTENTION);
  const trendIssueRows = rows.filter(trendNeedsAction);
  // 年度视图需要保留可下钻的月度聚合结果，即使全年偏差未达到异常阈值；
  // 否则用户无法查看年度趋势和明细来确认全年判断。
  const annualBenchmarkRows = period.grain === 'year' && !benchmarkIssueRows.length
    ? rows.filter((row) => row.benchmarkActual !== null && row.benchmarkTarget !== null)
    : benchmarkIssueRows;
  const annualTrendRows = period.grain === 'year' && !trendIssueRows.length
    ? rows.filter((row) => row.intensityMetricValue !== null)
    : trendIssueRows;
  const consumptionRows = rows
    .filter((row) => row.consumptionFluctuation !== null)
    .sort((left, right) => Math.abs(right.consumptionFluctuation?.deviation ?? 0) - Math.abs(left.consumptionFluctuation?.deviation ?? 0));
  const incompleteCount = rows.filter((row) => row.dataCompletenessStatus === 'incomplete').length;
  const groups = [
    {
      key: 'benchmark',
      label: '能效对标诊断',
      tone: 'blue',
      rows: annualBenchmarkRows.slice(0, 1),
      empty: '当前期间暂无可用能效对标数据',
      detail: (row: UnitBalanceRow) => row.benchmarkDeviation === null
        ? `${row.intensityMetricName} · 未配置目标`
        : `${row.benchmarkMetricName} · 对标${row.benchmarkDeviation > 0 ? '+' : ''}${format(row.benchmarkDeviation, 1)}%`,
    },
    {
      key: 'trend',
      label: '能耗指标变化',
      tone: 'orange',
      rows: annualTrendRows.slice(0, 1),
      empty: '本期未发现达到处理条件的指标变化',
      detail: (row: UnitBalanceRow) => {
        const trends = [
          row.intensityYoYDeviation === null ? null : `同比${row.intensityYoYDeviation > 0 ? '+' : ''}${format(row.intensityYoYDeviation, 1)}%`,
          row.intensityMoMDeviation === null ? null : `环比${row.intensityMoMDeviation > 0 ? '+' : ''}${format(row.intensityMoMDeviation, 1)}%`,
        ].filter(Boolean).join(' · ') || '同比/环比暂无对比';
        return `${row.intensityMetricName} · ${trends}`;
      },
    },
    {
      key: 'consumption',
      label: '能源消费异常波动',
      tone: 'purple',
      rows: consumptionRows.slice(0, 1),
      empty: '暂无消费波动提示；不足 3 个有效月份或均值为 0 时暂不判断',
      detail: (row: UnitBalanceRow) => {
        const fluctuation = row.consumptionFluctuation;
        return fluctuation
          ? `${fluctuation.energyTypeName}｜${fluctuation.month}月${fluctuation.direction} ${fluctuation.deviation >= 0 ? '+' : ''}${format(fluctuation.deviation, 1)}%（较有效月份均值）`
          : '暂无可判断的消费波动';
      },
    },
  ];

  return <div className={styles.energyDiagnosisPanel}>
    {incompleteCount > 0 && <details className={styles.energyDiagnosisDataStatus}>
      <summary>数据可用性：{incompleteCount} 个单元有暂不可计算的能效指标</summary>
      <ul>{rows.filter((row) => row.dataCompletenessStatus === 'incomplete').map((row) => <li key={row.energyUnitId}>
        <strong>{row.energyUnitName}：</strong>{row.dataCompletenessIssues[0] ?? row.dataCompletenessReason}
      </li>)}</ul>
      <button type="button" className={styles.energyDiagnosisAction} onClick={onInspectData}>查看能耗指标</button>
    </details>}
    {groups.map((group, index) => {
      return <section key={group.key} className={styles.energyDiagnosisGroup}>
      <div className={styles.energyDiagnosisGroupHead}><b className={`${styles.energyDiagnosisBadge} ${styles[`energyDiagnosis${group.tone}`]}`}>{String.fromCharCode(65 + index)}</b><strong>{group.label}</strong></div>
      {group.rows.length ? group.rows.slice(0, 1).map((row) => {
        const annualReference = period.grain === 'year' && (
          group.key === 'benchmark' && !benchmarkIssueRows.length || group.key === 'trend' && !trendIssueRows.length
        );
        const gap = benchmarkGap(row);
        const improvingTrend = row.intensityYoYDeviation !== null && row.intensityYoYDeviation < 0
          && (row.intensityMoMDeviation === null || row.intensityMoMDeviation <= 0);
        const favorableReference = group.key === 'benchmark' ? gap !== null && gap <= 0 : improvingTrend;
        const referenceLabel = group.key === 'benchmark'
          ? gap !== null && gap < 0 ? '优于目标' : gap === 0 ? '达到目标' : '未达目标'
          : improvingTrend ? '改善' : '趋势参考';
        const referenceTone = group.key === 'benchmark' && gap !== null && gap > 0
          ? 'orange' : group.key === 'trend' && !improvingTrend ? 'gray' : 'green';
        const detailClass = annualReference && favorableReference ? styles.energyDiagnosisFavorable
          : annualReference && group.key === 'trend' ? styles.energyDiagnosisReference : undefined;
        return <div className={styles.energyDiagnosisRow} key={row.energyUnitId}>
          <span>{row.energyUnitName}</span><em className={detailClass} title={group.detail(row)}>{group.detail(row)}</em>
          {annualReference
            ? <span title="年度诊断参考结果，未计入待处理问题"><Tag tone={referenceTone}>{referenceLabel}</Tag></span>
            : <Tag tone={group.key === 'consumption' ? 'orange' : diagnosticSignals(row).priority === '高' ? 'red' : 'orange'}>{group.key === 'consumption' ? row.consumptionFluctuation?.direction : diagnosticSignals(row).priority}</Tag>}
          <button type="button" className={styles.energyDiagnosisAction} onClick={() => onOpen(row, group.key as DiagnosisMode)}>查看详情</button>
        </div>;
      }) : <p className={styles.energyDiagnosisEmpty}>{group.empty}</p>}
    </section>;
    })}
  </div>;
}

function benchmarkGap(row: UnitBalanceRow) {
  if (row.benchmarkDeviation === null) return null;
  return row.benchmarkDirection === 'high' ? -row.benchmarkDeviation : row.benchmarkDeviation;
}

function trendRisk(row: UnitBalanceRow) {
  return Math.max(Math.abs(row.intensityYoYDeviation ?? 0), Math.abs(row.intensityMoMDeviation ?? 0));
}

function trendNeedsAction(row: UnitBalanceRow) {
  if (row.findings) return row.findings.some(f=>f.category === "intensity");
  const risk = trendRisk(row);
  // 摘要诊断需要保留当前周期的异常追踪；连续周期用于判断严重程度，
  // 不应阻止单次已超过关注阈值的同比/环比异常进入问题摘要。
  return risk >= ENERGY_DEVIATION_ATTENTION;
}

function diagnosticSignals(row: UnitBalanceRow) {
  const flowAbnormal = row.energyInputStandardAmount > 0 && Math.abs(row.deviationRate ?? 0) > 10;
  const flowAttention = row.energyInputStandardAmount > 0 && !flowAbnormal && Math.abs(row.deviationRate ?? 0) > 5;
  const benchmarkDeviation = row.benchmarkDeviation;
  const benchmarkRisk = benchmarkDeviation === null ? null : benchmarkGap(row);
  const benchmarkAbnormal = benchmarkRisk !== null && benchmarkRisk >= ENERGY_DEVIATION_HIGH;
  const benchmarkAttention = benchmarkRisk !== null && benchmarkRisk >= ENERGY_DEVIATION_ATTENTION;
  const trendMagnitude = trendRisk(row);
  const trendAbnormal = trendMagnitude >= ENERGY_DEVIATION_HIGH;
  const trendAttention = trendNeedsAction(row);
  const flowLabel = row.energyInputStandardAmount <= 0 ? '待完善' : flowAbnormal ? '未闭合' : flowAttention ? '需关注' : '基本闭合';
  const benchmarkLabel = benchmarkDeviation === null
    ? row.dataCompletenessStatus === 'incomplete' ? '指标数据缺失' : '未配置目标'
    : benchmarkAbnormal ? '明显偏离' : benchmarkAttention ? '轻度偏离' : '正常波动';
  const issueParts = [
    flowAbnormal || flowAttention ? '能源分配异常' : '',
    benchmarkAbnormal || benchmarkAttention ? '能效对标偏离' : '',
    trendAbnormal || trendAttention ? '能耗波动异常' : '',
    row.consumptionFluctuation ? '能源消费异常波动' : '',
  ].filter(Boolean);
  const issue = issueParts.length ? issueParts.join(' + ') : '暂无明显异常';
  const priority = benchmarkAbnormal || trendAbnormal || issueParts.length >= 2 || benchmarkAbnormal && flowAbnormal
    ? '高'
    : issueParts.length ? '中' : '低';
  return { flowLabel, benchmarkLabel, issue: row.findings ? row.findings.map(f=>f.title).join(" + ") || "暂无明显异常" : issue, priority };
}

function buildDiagnosticIssues(row: UnitBalanceRow): DiagnosticIssue[] {
  if (row.findings) return row.findings.map(f => ({
    code: f.category === 'consumption' ? 'ENERGY_CONSUMPTION_FLUCTUATION' : f.category === 'benchmark' ? 'BENCHMARK_DEVIATION' : 'INTENSITY_TREND_DEVIATION',
    evidence: f.judgement, action: f.action,
    actionCode: f.category === 'consumption' ? 'GO_ENERGY_QUERY' : f.category === 'benchmark' ? 'GO_BENCHMARK' : 'GO_INTENSITY',
  }));
  const signal = diagnosticSignals(row);
  const issues: DiagnosticIssue[] = [];

  // Object-level balance is not enabled in phase one. Keep this branch as a
  // future rule contract, but do not generate it from the enterprise-only
  // balance result used by the current page.
  if (signal.flowLabel === '未闭合' || signal.flowLabel === '需关注') {
    issues.push({
      code: 'OBJECT_BALANCE_REVIEW',
      evidence: `未匹配能源 ${format(Math.abs(row.balanceDifferenceStandardAmount), 1)} tce，占对象输入 ${format(Math.abs(row.deviationRate ?? 0), 1)}%`,
      action: '核查能源归属、分配记录与计量来源',
      actionCode: 'REVIEW_FLOW',
    });
  }

  if ((benchmarkGap(row) ?? 0) >= ENERGY_DEVIATION_ATTENTION && row.benchmarkDeviation !== null) {
    const risk = benchmarkGap(row) ?? 0;
    issues.push({
      code: 'BENCHMARK_DEVIATION',
      evidence: `${row.benchmarkMetricName === '—' ? row.intensityMetricName : row.benchmarkMetricName}不利对标偏差 ${format(risk, 1)}%`,
      action: '核对指标目标、统计期间和计算口径，再结合生产负荷与设备状态分析',
      actionCode: 'GO_BENCHMARK',
    });
  }

  const trendValues = [
    row.intensityYoYDeviation === null ? null : { label: '同比', value: row.intensityYoYDeviation },
    row.intensityMoMDeviation === null ? null : { label: '环比', value: row.intensityMoMDeviation },
  ].filter((item): item is { label: string; value: number } => item !== null && Math.abs(item.value) >= ENERGY_DEVIATION_ATTENTION);
  if (trendNeedsAction(row) && trendValues.length) {
    issues.push({
      code: 'INTENSITY_TREND_DEVIATION',
      evidence: `${row.intensityMetricName}${trendValues.map((item) => `${item.label}${item.value >= 0 ? '+' : ''}${format(item.value, 1)}%`).join('、')}`,
      action: '核对指标分子、分母和统计期间，再结合生产负荷分析变化原因',
      actionCode: 'GO_INTENSITY',
    });
  }

  if (row.consumptionFluctuation) {
    const fluctuation = row.consumptionFluctuation;
    issues.push({
      code: 'ENERGY_CONSUMPTION_FLUCTUATION',
      evidence: `${fluctuation.energyTypeName}${fluctuation.month}月消费量${fluctuation.direction}${fluctuation.deviation >= 0 ? '+' : ''}${format(fluctuation.deviation, 1)}%，较${fluctuation.validMonthCount}个有效月份均值`,
      action: '查看能耗查询，结合生产负荷和能源使用安排核实消费波动',
      actionCode: 'GO_ENERGY_QUERY',
    });
  }

  return issues;
}

function diagnosisBasis(row: UnitBalanceRow) {
  const issues = buildDiagnosticIssues(row);
  return issues.length ? issues.map((issue) => issue.evidence).join('、') : '暂无完整依据';
}

function optimizationDirection(row: UnitBalanceRow) {
  const issue = buildDiagnosticIssues(row)[0];
  if (issue) return issue.action;
  return '关注后续周期能耗强度及运行变化';
}

function diagnosticSource(row: UnitBalanceRow) {
  const codes = new Set(buildDiagnosticIssues(row).map((issue) => issue.code));
  const sources: string[] = [];
  if (codes.has('OBJECT_BALANCE_REVIEW')) sources.push('能源平衡');
  if (codes.has('BENCHMARK_DEVIATION')) sources.push('能效对标');
  if (codes.has('INTENSITY_TREND_DEVIATION')) sources.push('能耗指标');
  if (codes.has('ENERGY_CONSUMPTION_FLUCTUATION')) sources.push('能耗查询');
  return sources.join('、') || '能效诊断';
}

function UnitBalanceTable({
  issueListRef,
  rows,
  taskStatuses,
  enterpriseFlow,
  onOpenTracking,
  onEnterpriseTracking,
}: {
  issueListRef: React.RefObject<HTMLDivElement | null>;
  rows: UnitBalanceRow[];
  taskStatuses: Record<string, BalanceTaskStatus>;
  enterpriseFlow?: { evidence: string; status: BalanceTaskStatus };
  onOpenTracking: (row: UnitBalanceRow) => void;
  onEnterpriseTracking: () => void;
}) {
  const hasRows = Boolean(enterpriseFlow) || rows.length > 0;
  return <div ref={issueListRef} className={styles.tableWrap}><table className={styles.diagnosisTable}><thead><tr>
    <th>对象</th><th>对象类型</th><th>问题来源</th><th>问题类型</th><th>诊断依据</th><th>建议动作</th><th>处理进展</th>
  </tr></thead><tbody>{hasRows ? <>
    {enterpriseFlow && <tr key={ENTERPRISE_BALANCE_ID}>
      <td className={styles.diagnosisObject}>全企业</td>
      <td>企业级问题</td>
      <td>能源平衡</td>
      <td><Tag tone="red">能源分配异常</Tag></td>
      <td>{enterpriseFlow.evidence}</td>
      <td>核对能源分配、终端利用和外部输出记录</td>
      <td><button type="button" className={`${styles.diagnosisStatusButton} ${taskStatusButtonClass(enterpriseFlow.status)}`} aria-label={`${enterpriseFlow.status}，打开核查详情`} onClick={onEnterpriseTracking}>{taskStatusActionLabel(enterpriseFlow.status)}</button></td>
    </tr>}
    {rows.map((row) => {
      const signal = diagnosticSignals(row);
      const issueTone = signal.issue.includes('异常') || signal.issue.includes('偏离') ? 'red' : signal.issue.includes('缺少') || signal.issue.includes('待') ? 'orange' : 'green';
      const status = taskStatuses[row.energyUnitId] ?? '待核查';
      return <tr key={row.energyUnitId}>
        <td className={styles.diagnosisObject}>{row.energyUnitName}</td>
        <td>{row.unitType}</td>
        <td>{diagnosticSource(row)}</td>
        <td><Tag tone={issueTone}>{signal.issue === '能流异常' ? '能源分配缺失' : signal.issue === '能效偏离' ? '能效对标偏离' : signal.issue}</Tag></td>
        <td>{diagnosisBasis(row)}</td>
        <td>{optimizationDirection(row)}</td>
        <td><button type="button" className={`${styles.diagnosisStatusButton} ${taskStatusButtonClass(status)}`} aria-label={`${status}，打开核查详情`} onClick={() => onOpenTracking(row)}>{taskStatusActionLabel(status)}</button></td>
      </tr>;
    })}
  </> : <tr><td colSpan={7} className={styles.emptyCell}>当前范围暂无待跟进的异常问题</td></tr>}</tbody></table></div>;
}

function taskStatusActionLabel(status: BalanceTaskStatus) {
  if (status === '待核查') return '去核查';
  if (status === '处理中') return '查看进展';
  return '查看结果';
}

function taskStatusButtonClass(status: BalanceTaskStatus) {
  if (status === '待核查') return styles.diagnosisStatusPending;
  if (status === '处理中') return styles.diagnosisStatusProcessing;
  return styles.diagnosisStatusCompleted;
}

function BalanceDiagnosisDrawer({
  selection,
  mode,
  period,
  onClose,
  onNavigate,
}: {
  selection: UnitBalanceRow;
  mode: DiagnosisMode;
  period: FlowPeriod;
  onClose: () => void;
  onNavigate: (path: string) => void;
}) {
  const issues = buildDiagnosticIssues(selection);
  const metricIssue = issues.find((issue) => issue.code === (mode === 'benchmark' ? 'BENCHMARK_DEVIATION' : mode === 'trend' ? 'INTENSITY_TREND_DEVIATION' : 'ENERGY_CONSUMPTION_FLUCTUATION'));
  const isBenchmarkMode = mode === 'benchmark';
  const isConsumptionMode = mode === 'consumption';
  const benchmarkValue = selection.benchmarkDeviation;
  const fluctuation = selection.consumptionFluctuation;
  const consumptionMonthLimit = period.grain === 'month' ? period.month
    : period.year === ENERGY_QUERY_CURRENT_YEAR ? ENERGY_QUERY_REPORTED_MONTH : 12;
  const consumptionDetails = isConsumptionMode
    ? buildEnergyQueryDataset({ year: period.year, period: 'year', month: consumptionMonthLimit, energyUnitId: selection.energyUnitId }).rows.flatMap((row) => {
      const profile = getEnergyQueryConsumptionProfile(row, consumptionMonthLimit);
      return profile.months.filter((item) => (item.status === '偏高' || item.status === '偏低')
        && (period.grain === 'year' || item.month === period.month))
        .map((item) => ({ ...item, energyTypeName: row.energyTypeName, average: profile.average, validMonthCount: profile.validMonthCount }));
    }) : [];
  const periodText = period.grain === 'year' ? `${period.year}年度` : `${period.year}年${period.month}月`;
  const benchmarkMetricValue = selection.benchmarkActual === null
    ? '—'
    : `${format(selection.benchmarkActual, 2)} ${selection.benchmarkMetricUnit}`;
  const metricValue = selection.intensityMetricValue === null
    ? '—'
    : `${format(selection.intensityMetricValue, 2)} ${selection.intensityMetricUnit}`;
  const deviationValue = [
    selection.intensityYoYDeviation === null ? null : `同比${selection.intensityYoYDeviation >= 0 ? '+' : ''}${format(selection.intensityYoYDeviation, 1)}%`,
    selection.intensityMoMDeviation === null ? null : `环比${selection.intensityMoMDeviation >= 0 ? '+' : ''}${format(selection.intensityMoMDeviation, 1)}%`,
  ].filter(Boolean).join(' · ') || '—';
  const benchmarkDeviationValue = benchmarkValue === null
    ? '—'
    : `${benchmarkValue >= 0 ? '+' : ''}${format(benchmarkValue, 1)}%`;
  const consumptionValue = fluctuation === null ? '—' : `${format(fluctuation.value, 1)} tce`;
  const consumptionAverage = fluctuation === null ? '—' : `${format(fluctuation.average, 1)} tce`;
  const consumptionDeviation = fluctuation === null ? '—' : `${fluctuation.deviation >= 0 ? '+' : ''}${format(fluctuation.deviation, 1)}%`;
  const currentValueText = isBenchmarkMode
    ? selection.benchmarkActual === null ? '当前值缺失' : `当前值 ${format(selection.benchmarkActual, 2)} ${selection.benchmarkMetricUnit}`
    : isConsumptionMode
      ? fluctuation === null ? '当前期间暂无可判断的消费波动' : `${fluctuation.energyTypeName}${fluctuation.month}月消费量${fluctuation.direction}`
    : selection.intensityMetricValue === null ? '当前值缺失' : `当前值 ${format(selection.intensityMetricValue, 2)} ${selection.intensityMetricUnit}`;
  const targetValueText = selection.benchmarkTarget === null
    ? '未配置目标'
    : `${format(selection.benchmarkTarget, 2)} ${selection.benchmarkMetricUnit}`;
  const trendText = deviationValue === '—' ? '暂无可比趋势数据' : deviationValue;
  const judgement = isBenchmarkMode
      ? `${selection.intensityMetricName}${currentValueText}；${metricIssue
        ? `较目标值 ${targetValueText} 存在不利对标偏差 ${format(Math.max(0, benchmarkGap(selection) ?? Math.abs(selection.benchmarkDeviation ?? 0)), 1)}%`
        : selection.benchmarkTarget === null
          ? '尚未配置对标目标，仅展示当前指标事实'
          : `较目标值 ${targetValueText} 当前表现正常`}。`
      : isConsumptionMode
        ? fluctuation === null
          ? '当前期间暂无满足波动判断条件的能源消费数据。'
          : `${fluctuation.energyTypeName}${fluctuation.month}月消费量较${fluctuation.validMonthCount}个有效月份均值${fluctuation.direction}${Math.abs(fluctuation.deviation).toFixed(1)}%。该结果只表示消费量波动，需结合生产负荷和能源使用安排核实。`
      : `${selection.intensityMetricName}${currentValueText}；同比/环比变化为 ${trendText}。该视图用于确认指标变化趋势，不直接替代对标结论。`;
  const primaryPath = isBenchmarkMode
    ? '/energy-analysis/benchmarking'
    : isConsumptionMode
      ? '/energy-analysis/consumption-query'
      : '/energy-analysis/intensity';
  const primaryLabel = isBenchmarkMode ? '查看能效对标' : isConsumptionMode ? '查看能耗查询' : '查看能耗指标';
  const modalTitle = isBenchmarkMode ? '能效对标详情' : isConsumptionMode ? '能源消费波动详情' : '能耗指标变化详情';
  return <Modal
    title={`${modalTitle}｜${selection.energyUnitName}`}
    width={980}
    onClose={onClose}
    footer={<><Button onClick={onClose}>关闭</Button><Button primary onClick={() => onNavigate(primaryPath)}>{primaryLabel}</Button></>}
  >
    <div className={styles.diagnosisIntro}>
      <div><span>{periodText} · {selection.unitType} · {isBenchmarkMode ? '能效对标' : isConsumptionMode ? '能源消费异常波动' : '能耗指标变化'}</span><h3>{judgement}</h3></div>
    </div>
    {isBenchmarkMode ? <>
      <section className={`${styles.diagnosisSection} ${styles.diagnosisBenchmarkSection}`}>
        <div className={styles.diagnosisSectionHead}><strong>指标证据</strong><span>{selection.benchmarkMetricName === '—' ? selection.intensityMetricName : selection.benchmarkMetricName}</span></div>
        <div className={`${styles.diagnosisMetricGrid} ${styles.diagnosisMetricGridBenchmark}`}>
          <div><span>当前值</span><b>{benchmarkMetricValue}</b></div>
          <div><span>对标目标</span><b>{targetValueText}</b></div>
          <div><span>对标偏差</span><b>{benchmarkDeviationValue}</b></div>
        </div>
        {period.grain === 'month' ? <DailyDataUnavailable /> : <>
          <div className={styles.diagnosisContentHead}><strong>月度趋势</strong><span>按已填报月份汇总</span></div>
          <IntensityTrendChart
            values={selection.benchmarkMonthlyActuals}
            target={selection.benchmarkTarget}
            targets={selection.benchmarkMonthlyTargets}
            currentMonth={12}
            benchmarkStyle
          />
          <BenchmarkMonthlyDetailTable
            actuals={selection.benchmarkMonthlyActuals}
            targets={selection.benchmarkMonthlyTargets}
            unit={selection.benchmarkMetricUnit}
            direction={selection.benchmarkDirection}
          />
        </>}
      </section>
    </> : isConsumptionMode ? <>
      <section className={styles.diagnosisSection}>
        <div className={styles.diagnosisSectionHead}><strong>消费波动证据</strong><span>{fluctuation?.energyTypeName ?? '暂无可判断数据'}</span></div>
        <div className={styles.diagnosisMetricGrid}>
          <div><span>异常月份</span><b>{fluctuation === null ? '—' : `${fluctuation.month}月`}</b></div>
          <div><span>当月折标量</span><b>{consumptionValue}</b></div>
          <div><span>有效月份均值</span><b>{consumptionAverage}</b></div>
          <div><span>相对均值偏差</span><b>{consumptionDeviation}</b></div>
        </div>
        <div className={styles.diagnosisContentHead}><strong>判断边界</strong><span>沿用能耗查询页 ±12% 波动规则</span></div>
        <p className={styles.diagnosisChartEmpty}>该结果只表示已填报消费量相对有效月份均值的偏高或偏低，不直接代表设备故障、能源浪费或经营异常。</p>
        <div className={styles.tableWrap}><table aria-label="消费波动明细">
          <thead><tr><th>能源品种</th><th>月份</th><th>折标量（tce）</th><th>均值（tce）</th><th>偏差</th><th>提示</th><th>有效月份数</th></tr></thead>
          <tbody>{consumptionDetails.map((item) => <tr key={`${item.energyTypeName}:${item.month}`}>
            <td>{item.energyTypeName}</td><td>{item.month}月</td><td>{format(item.standardCoalAmount, 1)}</td>
            <td>{format(item.average, 1)}</td><td>{item.deviation === null ? '—' : `${item.deviation >= 0 ? '+' : ''}${format(item.deviation, 1)}%`}</td>
            <td>{item.status}</td><td>{item.validMonthCount}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
    </> : <>
      <section className={styles.diagnosisSection}>
        <div className={styles.diagnosisSectionHead}><strong>指标趋势</strong><span>{selection.intensityMetricName}</span></div>
        <div className={styles.diagnosisMetricGrid}>
          <div><span>当前值</span><b>{metricValue}</b></div>
          <div><span>同比/环比变化</span><b>{deviationValue}</b></div>
        </div>
        {period.grain === 'month' ? <DailyDataUnavailable /> : <>
          <div className={styles.diagnosisContentHead}><strong>月度趋势</strong><span>用于确认全年指标变化</span></div>
          <IntensityTrendChart values={selection.intensityMonthlyValues} target={null} currentMonth={12} />
          <IntensityMonthlyDetailTable
            values={selection.intensityMonthlyValues}
            momChanges={selection.intensityMonthlyMomChanges}
            yoyChanges={selection.intensityMonthlyYoyChanges}
            currentMonth={12}
            unit={selection.intensityMetricUnit}
          />
        </>}
      </section>
    </>}
  </Modal>;
}

function DailyDataUnavailable() {
  return <div className={styles.diagnosisDailyEmpty}>
    <div className={styles.diagnosisDailyEmptyIcon}>日</div>
    <div><strong>日度趋势与明细暂不可用</strong>
      <p>当前月份仅维护月度汇总数据，暂未接入日度计量数据。</p>
      <small>月度能耗指标仍可正常使用；后续接入日度数据后将支持下钻查看。</small>
    </div>
  </div>;
}

function BalanceTrackingModal({
  selection,
  period,
  taskRecord,
  onClose,
  onSaveTaskRecord,
}: {
  selection: TrackingSelection;
  period: FlowPeriod;
  taskRecord: BalanceTaskRecord;
  onClose: () => void;
  onSaveTaskRecord: (record: BalanceTaskRecord) => void;
}) {
  const [trackingStatus, setTrackingStatus] = useState<BalanceTaskStatus>(taskRecord.status);
  const [handlingNote, setHandlingNote] = useState(taskRecord.handlingNote);
  const periodText = period.grain === 'year' ? `${period.year}年度` : `${period.year}年${period.month}月`;
  const saveTracking = () => {
    onSaveTaskRecord({
      status: trackingStatus,
      handlingNote: handlingNote.trim(),
      completionEvidence: '',
      completedAt: trackingStatus === '已完成' ? taskRecord.completedAt : undefined,
    });
    onClose();
  };
  return <Modal
    title={`问题核查｜${selection.energyUnitName}`}
    width={760}
    onClose={onClose}
    footer={<><Button onClick={onClose}>关闭</Button><Button primary onClick={saveTracking}>保存处理结果</Button></>}
  >
    <section className={`${styles.diagnosisSection} ${styles.diagnosisTrackingSection}`}>
      <div className={styles.diagnosisTrackingSectionHead}>
        <div><strong>处理记录</strong><span>{periodText} · {selection.unitType}</span></div>
        <small>记录核查结论、原因和后续安排</small>
      </div>
      <label className={styles.diagnosisTrackingField}>
        <span>核查结论 / 处理记录</span>
        <textarea value={handlingNote} onChange={(event) => setHandlingNote(event.target.value)} placeholder="例如：已核对数据口径，确认问题原因，或记录后续处理安排" rows={5} />
      </label>
      <div className={styles.diagnosisTrackingFooter}>
        <label className={styles.diagnosisTrackingField}>
          <span>处理进展</span>
          <select value={trackingStatus} onChange={(event) => setTrackingStatus(event.target.value as BalanceTaskStatus)}><option>待核查</option><option>处理中</option><option>已完成</option></select>
        </label>
        {taskRecord.completedAt && trackingStatus === '已完成' && <div className={styles.diagnosisTrackingMeta}>完成时间：{taskRecord.completedAt}</div>}
        {taskRecord.updatedAt && <div className={styles.diagnosisTrackingMeta}>最近更新：{taskRecord.updatedBy ?? '当前用户'} · {taskRecord.updatedAt}</div>}
      </div>
    </section>
  </Modal>;
}

function IntensityTrendChart({ values, target, targets, currentMonth, benchmarkStyle = false }: { values: Array<number | null>; target: number | null; targets?: Array<number | null>; currentMonth: number; benchmarkStyle?: boolean }) {
  const visibleValues = values.slice(0, currentMonth);
  const points = visibleValues.map((value, index) => value === null ? null : { value, index }).filter((point): point is { value: number; index: number } => point !== null);
  if (points.length < 2) return <p className={styles.diagnosisChartEmpty}>当前期间暂无足够的月度指标数据形成趋势图。</p>;
  const visibleTargets = (targets ?? []).slice(0, currentMonth).filter((value): value is number => value !== null);
  const targetValues = visibleTargets.length ? visibleTargets : target === null ? [] : [target];
  const min = Math.min(...points.map((point) => point.value), ...targetValues);
  const max = Math.max(...points.map((point) => point.value), ...targetValues);
  const span = Math.max(max - min, 1);
  const low = benchmarkStyle ? min - span * 0.12 : min - span * 0.08;
  const high = benchmarkStyle ? max + span * 0.12 : max + span * 0.08;
  const x = (index: number) => 24 + index / Math.max(1, visibleValues.length - 1) * 452;
  const y = (value: number) => 28 + (high - value) / (high - low) * 88;
  const axisValues = benchmarkStyle
    ? [0, 0.25, 0.5, 0.75, 1].map((tick) => high - tick * (high - low))
    : [max, (max + min) / 2, min];
  const latestTarget = visibleTargets.length ? visibleTargets[visibleTargets.length - 1] : target;
  const latestPoint = points[points.length - 1];
  const targetY = latestTarget === null ? null : y(latestTarget);
  const targetLabelY = targetY === null
    ? null
    : Math.max(12, Math.min(126, targetY - (latestPoint && Math.abs(targetY - y(latestPoint.value)) < 18 ? -14 : 4)));
  return <div className={styles.diagnosisTrendChart}>
    <div className={styles.diagnosisChartLegend}><span><i className={benchmarkStyle ? styles.diagnosisChartBenchmarkActual : styles.diagnosisChartActual} />实际值</span>{targetValues.length > 0 && <span><i className={benchmarkStyle ? styles.diagnosisChartBenchmarkTarget : styles.diagnosisChartTarget} />对标目标</span>}</div>
    <svg viewBox="0 0 500 140" preserveAspectRatio="none" role="img" aria-label="能耗指标月度趋势图">
      {(benchmarkStyle ? [28, 50, 72, 94, 116] : [28, 72, 116]).map((line) => <line key={line} x1="24" x2="476" y1={line} y2={line} className={styles.diagnosisChartGrid} />)}
      {axisValues.map((value, index) => <text key={index} x="1" y={(benchmarkStyle ? [28, 50, 72, 94, 116] : [28, 72, 116])[index]} className={styles.diagnosisChartScaleLabel}>{format(value, benchmarkStyle ? 1 : 2)}</text>)}
      {targetValues.length > 0 && <polyline points={visibleTargets.length ? visibleTargets.map((value, index) => `${x(index)},${y(value)}`).join(' ') : `24,${y(target!)}` } className={benchmarkStyle ? styles.diagnosisChartBenchmarkTargetLine : styles.diagnosisChartTargetLine} />}
      {targetValues.length > 0 && targetLabelY !== null && <text x="476" y={targetLabelY} textAnchor="end" className={benchmarkStyle ? styles.diagnosisChartBenchmarkTargetLabel : styles.diagnosisChartTargetLabel}>{benchmarkStyle ? '年度目标' : '目标'} {format(latestTarget!, 2)}</text>}
      <polyline points={points.map((point) => `${x(point.index)},${y(point.value)}`).join(' ')} className={benchmarkStyle ? styles.diagnosisChartBenchmarkLine : styles.diagnosisChartLine} />
      {points.map((point) => <g key={point.index}><circle cx={x(point.index)} cy={y(point.value)} r={benchmarkStyle ? 3.5 : 3} className={benchmarkStyle ? styles.diagnosisChartBenchmarkDot : styles.diagnosisChartDot} />{benchmarkStyle && <text x={x(point.index)} y={Math.max(12, y(point.value) - 7)} textAnchor="middle" className={styles.diagnosisChartPointLabel}>{format(point.value, 1)}</text>}</g>)}
    </svg>
    <div className={styles.diagnosisChartAxis} style={{ gridTemplateColumns: `repeat(${visibleValues.length}, minmax(0, 1fr))` }}>{visibleValues.map((_, index) => <span key={index}>{index + 1}月</span>)}</div>
  </div>;
}

function diagnosisChangeClass(adverseDeviation: number | null) {
  if (adverseDeviation === null) return '';
  if (adverseDeviation < 0) return styles.diagnosisValueFavorable;
  return adverseDeviation >= ENERGY_DEVIATION_ATTENTION ? styles.diagnosisValueDanger : '';
}

function IntensityMonthlyDetailTable({
  values,
  momChanges,
  yoyChanges,
  currentMonth,
  unit,
}: {
  values: Array<number | null>;
  momChanges: Array<number | null>;
  yoyChanges: Array<number | null>;
  currentMonth: number;
  unit: string;
}) {
  const rows = values.slice(0, currentMonth).map((value, index) => ({ value, mom: momChanges[index] ?? null, yoy: yoyChanges[index] ?? null, index }));
  return <div className={styles.diagnosisDetailTableWrap}>
    <div className={styles.diagnosisDetailTableTitle}>月度明细</div>
    <table className={styles.diagnosisDetailTable}><thead><tr><th>月份</th><th>指标值（{unit}）</th><th>环比变化</th><th>同比变化</th><th>变化状态</th></tr></thead><tbody>
      {rows.map((row) => {
        const mom = row.mom ?? 0;
        const yoy = row.yoy ?? 0;
        const risk = Math.max(mom, yoy);
        const improved = risk <= 0 && (mom < 0 || yoy < 0);
        const status = risk >= ENERGY_DEVIATION_HIGH ? '高风险' : risk >= ENERGY_DEVIATION_ATTENTION ? '关注' : improved ? '改善' : '正常';
        return <tr key={row.index}>
          <td>{monthLabels[row.index]}</td>
          <td>{row.value === null ? '—' : format(row.value, 2)}</td>
          <td className={diagnosisChangeClass(row.mom)}>{row.mom === null ? '—' : `${row.mom >= 0 ? '+' : ''}${format(row.mom, 1)}%`}</td>
          <td className={diagnosisChangeClass(row.yoy)}>{row.yoy === null ? '—' : `${row.yoy >= 0 ? '+' : ''}${format(row.yoy, 1)}%`}</td>
          <td><Tag tone={status === '高风险' ? 'red' : status === '关注' ? 'orange' : 'green'}>{status}</Tag></td>
        </tr>;
      })}
    </tbody></table>
  </div>;
}

function BenchmarkMonthlyDetailTable({
  actuals,
  targets,
  unit,
  direction,
}: {
  actuals: Array<number | null>;
  targets: Array<number | null>;
  unit: string;
  direction: 'low' | 'high' | null;
}) {
  const rows = monthLabels.map((month, index) => {
    const actual = actuals[index] ?? null;
    const target = targets[index] ?? null;
    const deviation = actual === null || target === null || target === 0 ? null : (actual - target) / target * 100;
    const adverseDeviation = deviation === null || direction === null ? null : direction === 'high' ? -deviation : deviation;
    const risk = adverseDeviation ?? 0;
    const status = adverseDeviation === null ? '待补齐' : risk >= ENERGY_DEVIATION_HIGH ? '高风险' : risk >= ENERGY_DEVIATION_ATTENTION ? '关注' : risk < 0 ? '优于目标' : '正常';
    return { month, actual, target, deviation, adverseDeviation, status };
  });
  return <div className={styles.diagnosisDetailTableWrap} aria-label="年度能效对标月度明细">
    <div className={styles.diagnosisDetailTableTitle}>月度明细</div>
    <table className={styles.diagnosisDetailTable}><thead><tr><th>月份</th><th>实际值（{unit}）</th><th>对标目标（{unit}）</th><th>对标偏差</th><th>变化状态</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.month}>
        <td>{row.month}</td>
        <td>{row.actual === null ? '—' : format(row.actual, 2)}</td>
        <td>{row.target === null ? '—' : format(row.target, 2)}</td>
        <td className={diagnosisChangeClass(row.adverseDeviation)}>{row.deviation === null ? '—' : `${row.deviation >= 0 ? '+' : ''}${format(row.deviation, 1)}%`}</td>
        <td><Tag tone={row.status === '高风险' ? 'red' : row.status === '关注' || row.status === '待补齐' ? 'orange' : 'green'}>{row.status}</Tag></td>
      </tr>)}
    </tbody></table>
  </div>;
}
