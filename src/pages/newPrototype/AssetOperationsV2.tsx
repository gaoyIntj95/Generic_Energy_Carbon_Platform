import { YearInput } from './YearInput';
import { EnergyBudgetProgress, EnergyBudgetSummary, EnergyBudgetTrend } from './EnergyBudgetOverview';
import budgetStyles from './EnergyBudgetOverview.module.css';
import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import { budgetAmount, calculateBudget, type BudgetInput, type BudgetModelForecast } from '../../modules/energy-efficiency/budgetAnalysis';
import { assistantBudgetPair, buildBudgetInput, carbonBudgetDemoDate, carbonBudgetDemoPair, carbonBudgetDemoYear, carbonBudgetScopeOptions } from './budgetAiSnapshot';
import { AnalysisAssistant } from './BalanceAiAssistant';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { buildCostAiSnapshot } from './costAiSnapshot';
/* eslint-disable no-irregular-whitespace */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import {
  deleteCarbonAsset,
  getBudgetTarget,
  latestCarbonSnapshot,
  listCarbonAssets,
  saveBudgetTarget,
  saveCarbonAsset,
} from '../../mocks/platformMockStore';
import {
  buildFlowAnalysisDataset,
  type FlowLevelOneBalanceRow,
  type FlowLevelTwoBalanceRow,
  type FlowPeriod,
  type FlowViewLevel,
} from '../../mocks/energyFlowSelector';
import {
  DEMO_ORGANIZATION_ID,
  DEMO_ORGANIZATION_NAME,
  listEnergyUnits,
} from '../../mocks/energyUnitMockStore';
import { listV11EnergyCosts } from '../../mocks/dataManagementV11Store';
import { listV11OperationMetrics } from '../../mocks/dataManagementV11Store';
import { buildEnergyQueryDataset } from '../../mocks/energyQuerySelector';
import { ENERGY_ANALYSIS_CURRENT_YEAR, ENERGY_ANALYSIS_REPORTED_MONTH } from '../../mocks/energyAnalysisPeriod';
import { buildIntensityCalculationView } from '../../mocks/energyIntensitySelector';
import type { BudgetType, CarbonAsset, CarbonAssetType } from '../../types/platformDomain';
import { Button, Drawer, Field, Modal, Tag, Toast } from './PrototypeUI';
import { BalanceOptimizationPage, buildStrategyEfficiencySignals } from './BalanceOptimizationPage';
import styles from './AssetOperationsV2.module.css';
import { EVIDENCE_FILE_ACCEPT, isEvidenceFile } from '../../utils/evidenceFile';

const months = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const scopes = ['全企业', '生产车间A', '生产车间B', '动力中心', '仓储物流区域', '办公区域'];
const ENERGY_CHANGE_ATTENTION = 8;

const strategyActionLabels = {
  GO_ENERGY_DATA: '核查能源数据',
  GO_OPERATION_DATA: '核查运营数据',
  GO_INTENSITY: '查看能耗指标',
  GO_BENCHMARK: '查看能效对标',
  VIEW_DETAIL: '查看问题详情',
} as const;

export type CarbonForecastScenario = {
  productionChange: number;
  productIntensityChange: number;
  industryBalanceChange: number;
};

export type IndustryAllocationRule = {
  ruleId: string;
  ruleType: 'formal' | 'scenario';
  applicableIndustry: string;
  referenceYear: number;
  ruleVersion: string;
  allocationMethod: string;
  deviationRule: string;
  coefficientRule: string;
  coefficientMin: number;
  coefficientMax: number;
  source: string;
  status: string;
  calculateAlpha: (intensityDeviation: number) => number;
};

const steelCementAluminiumAllocationRule: IndustryAllocationRule = {
  ruleId: 'steel-cement-aluminium-2026',
  ruleType: 'formal',
  applicableIndustry: '钢铁 / 水泥 / 铝冶炼',
  referenceYear: 2026,
  ruleVersion: '2026年度正式配额方案',
  allocationMethod: '强度基准法',
  deviationRule: 'X =（行业平衡值 − 企业预计排放强度）÷ 行业平衡值',
  coefficientRule: '−20% < X < 20% 时 α = 0.15 × X；X ≥ 20% 时 α = +3%；X ≤ −20% 时 α = −3%',
  coefficientMin: -0.03,
  coefficientMax: 0.03,
  source: '生态环境部《全国碳排放权交易市场2025、2026年度发电行业以及2026年度钢铁、水泥、铝冶炼行业配额总量和分配方案》',
  status: '正式规则',
  calculateAlpha: (intensityDeviation) => intensityDeviation >= 0.2
    ? 0.03
    : intensityDeviation <= -0.2
      ? -0.03
      : 0.15 * intensityDeviation,
};

const genericScenarioAllocationRule: IndustryAllocationRule = {
  ...steelCementAluminiumAllocationRule,
  ruleId: 'generic-intensity-scenario-v2',
  ruleType: 'scenario',
  applicableIndustry: '通用工业企业（规则待匹配）',
  allocationMethod: '通用工业排放情景（配额规则未匹配）',
  ruleVersion: '排放测算，不计算配额',
  source: '平台管理估算模型（非正式核定）',
  status: '配额规则待配置',
};

export function getIndustryAllocationRule(industry?: string, context?: { year: number; coveredBoundaryConfirmed: boolean }): IndustryAllocationRule | null {
  if (context?.year === 2026 && context.coveredBoundaryConfirmed && industry && ['钢铁', '水泥', '铝冶炼'].some((name) => industry.includes(name))) {
    return steelCementAluminiumAllocationRule;
  }
  return genericScenarioAllocationRule;
}

export function calculateCarbonForecast({
  baseProduction,
  baseUnitProductIntensity,
  baseIndustryBalance,
  carryoverAssets,
  industryAllocationRule,
  forecastYear,
  scenario,
}: {
  baseProduction: number;
  baseUnitProductIntensity: number;
  baseIndustryBalance: number;
  carryoverAssets: number;
  industryAllocationRule: IndustryAllocationRule | null;
  forecastYear: number;
  scenario: CarbonForecastScenario;
}) {
  const expectedProduction = Math.max(0, baseProduction * (1 + scenario.productionChange));
  const expectedUnitProductIntensity = Math.max(0, baseUnitProductIntensity * (1 + scenario.productIntensityChange));
  const expectedIndustryBalance = Math.max(0, baseIndustryBalance * (1 + scenario.industryBalanceChange));
  const emissionReady = Number.isFinite(baseProduction) && baseProduction > 0
    && Number.isFinite(baseUnitProductIntensity) && baseUnitProductIntensity >= 0
    && Number.isFinite(scenario.productionChange) && scenario.productionChange >= -1
    && Number.isFinite(scenario.productIntensityChange) && scenario.productIntensityChange >= -1
    && Number.isFinite(expectedProduction * expectedUnitProductIntensity);
  const expectedEmission = emissionReady ? Math.max(0, Math.round(expectedProduction * expectedUnitProductIntensity)) : null;
  const ruleReady = industryAllocationRule?.ruleType === 'formal'
    && industryAllocationRule.referenceYear === forecastYear
    && Number.isFinite(expectedIndustryBalance) && expectedIndustryBalance > 0;
  const intensityDeviation = ruleReady
    ? (expectedIndustryBalance - expectedUnitProductIntensity) / expectedIndustryBalance
    : null;
  const quotaAdjustmentCoefficient = ruleReady && intensityDeviation !== null
    ? industryAllocationRule.calculateAlpha(intensityDeviation)
    : null;
  const expectedQuota = expectedEmission !== null && quotaAdjustmentCoefficient !== null
    ? Math.max(0, Math.round(expectedEmission * (1 + quotaAdjustmentCoefficient)))
    : null;
  const expectedCarryover = Number.isFinite(carryoverAssets) && carryoverAssets >= 0 ? Math.round(carryoverAssets) : null;
  const balance = expectedQuota !== null && expectedEmission !== null && expectedCarryover !== null ? expectedQuota + expectedCarryover - expectedEmission : null;
  return {
    expectedProduction: Math.round(expectedProduction),
    expectedUnitProductIntensity,
    expectedIndustryBalance,
    expectedEmission,
    expectedQuota,
    intensityDeviation,
    quotaAdjustmentCoefficient,
    expectedCarryover,
    balance,
    gap: balance === null ? null : Math.max(0, -balance),
    surplus: balance === null ? null : Math.max(0, balance),
  };
}

function annualOperationValue(metric: ReturnType<typeof listV11OperationMetrics>[number]) {
  return metric.entryMode === 'monthly' && metric.monthlyValues.length
    ? metric.monthlyValues.reduce((sum, value) => sum + value, 0)
    : metric.annualValue;
}

export function listNextCycleCarryoverAssets(assets: CarbonAsset[], currentCycle: string) {
  return assets.filter((asset) => (
    asset.complianceCycle === currentCycle
    && asset.assetState !== '待核验'
    && asset.assetState !== '已用尽'
    && (asset.carryoverEligibleAmount ?? 0) > 0
  ));
}

type Overlay =
  | { kind: 'budget'; type: BudgetType; energyUnitId: string | null; scopeName: string }
  | { kind: 'asset'; asset?: CarbonAsset }
  | { kind: 'assetDelete'; asset: CarbonAsset; error?: string }
  | { kind: 'assetDetail'; asset: CarbonAsset }
  | { kind: 'quotaRules' }
  | { kind: 'carryoverDetail'; assets: CarbonAsset[] }
  | { kind: 'rules' }
  | null;

type StrategyAnalysisRow = ReturnType<typeof buildStrategyAnalysis>['rows'][number];

function useFeedback() {
  const [toast, setToast] = useState('');
  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 1800);
  };
  return { toast, notify };
}

function format(value: number | null, digits = 0) {
  if (value === null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

function Page({ children, toast }: { children: ReactNode; toast: string }) {
  return <div className={styles.page}>{children}<Toast message={toast} /></div>;
}

function CommonFilters({
  cycle = false,
  yearLabel,
  compare = false,
  comparison, setComparison,
  period,
  setPeriod,
  scope,
  setScope,
  showScope = true,
  year, setYear, month, setMonth,
  onQuery,
  onReset,
}: {
  cycle?: boolean;
  yearLabel?: string;
  compare?: boolean;
  comparison?: boolean;
  setComparison?: (yearOnYear: boolean) => void;
  period?: 'month' | 'year';
  setPeriod?: (period: 'month' | 'year') => void;
  scope?: string;
  setScope?: (scope: string) => void;
  showScope?: boolean;
  year?: number;
  setYear?: (year: number) => void;
  month?: number;
  setMonth?: (month: number) => void;
  onQuery: () => void;
  onReset: () => void;
}) {
  return <section className={`${styles.card} ${styles.filters}`}>
    {!cycle && <div className={styles.filterField}><span>分析周期</span><div className={styles.segment}><button type="button" className={period === 'month' ? styles.segmentActive : ''} onClick={() => setPeriod?.('month')}>月度</button><button type="button" className={period === 'year' ? styles.segmentActive : ''} onClick={() => setPeriod?.('year')}>年度</button></div></div>}
    <Field label={yearLabel ?? (cycle ? '履约周期' : '年份')}><YearInput aria-label="分析年份" value={String(year ?? ENERGY_ANALYSIS_CURRENT_YEAR)} onChange={(nextYear) => setYear?.(Number(nextYear))} /></Field>
    {!cycle && period !== 'year' && <Field label="月份"><select aria-label="分析月份" value={month ?? ENERGY_ANALYSIS_REPORTED_MONTH} onChange={(event) => setMonth?.(Number(event.target.value))}>{months.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}</select></Field>}
    {showScope && <Field label="统计范围"><select value={scope} onChange={(event) => setScope?.(event.target.value)}>{scopes.map((value) => <option key={value}>{value}</option>)}</select></Field>}
    {setComparison && period === 'month' && <Field label="成本比较基期"><select aria-label="成本比较基期" value={comparison ? 'year' : 'month'} onChange={e => setComparison(e.target.value === 'year')}><option value="month">上月</option><option value="year">上年同月</option></select></Field>}
    {compare && <Field label="对比口径"><select><option>同比</option><option>环比</option></select></Field>}
    <div className={styles.filterSpacer} />
    <Button primary onClick={onQuery}>查询</Button><Button onClick={onReset}>重置</Button>
  </section>;
}

function Kpi({ label, value, unit, sub, danger = false, icon, hideSub = false }: { label: string; value: string; unit: string; sub: ReactNode; danger?: boolean; icon?: string; hideSub?: boolean }) {
  return <div className={`${styles.card} ${styles.kpi} ${danger ? styles.kpiDanger : ''}`}>{icon && <i>{icon}</i>}<span>{label}</span><strong>{value}<small>{unit}</small></strong>{!hideSub && <p>{sub}</p>}</div>;
}

function Status({ value }: { value: string }) {
  const tone = value.includes('异常') || value.includes('超预算')
    ? 'red'
    : ['正常', '已平衡', '已归集'].includes(value)
      ? 'green'
      : 'orange';
  return <Tag tone={tone}>{value}</Tag>;
}

export function AssetOperationsV2({ pathname }: { pathname: string }) {
  if (pathname.endsWith('/balance')) return <BalanceOptimizationPage />;
  if (pathname.endsWith('/analysis')) return <AnalysisPage />;
  if (pathname.endsWith('/budget')) return <BudgetPage />;
  return <CarbonAssetsPage />;
}

type BalanceSelection =
  | { level: 'level1'; row: FlowLevelOneBalanceRow }
  | { level: 'level2'; row: FlowLevelTwoBalanceRow };

type DiagnosisRank = {
  id: string;
  name: string;
  description: string;
  amount: number;
  rate: number;
  issueType: string;
  selection: BalanceSelection;
};

export function BalancePage() {
  const { toast, notify } = useFeedback();
  const [period, setPeriod] = useState<'month' | 'year'>('month');
  const [month, setMonth] = useState(6);
  const [scope, setScope] = useState('enterprise');
  const [diagnosisLevel, setDiagnosisLevel] = useState<FlowViewLevel>('level1');
  const [applied, setApplied] = useState({
    period: 'month' as 'month' | 'year',
    month: 6,
    scope: 'enterprise',
  });
  const [selection, setSelection] = useState<BalanceSelection | null>(null);
  const levelOneUnits = useMemo(
    () => listEnergyUnits().filter((unit) => unit.unitLevel === 'level1'),
    [],
  );
  const analysisPeriod = useMemo<FlowPeriod>(() => ({
    year: 2026,
    grain: applied.period,
    month: applied.month,
  }), [applied.month, applied.period]);
  const levelOneDataset = useMemo(
    () => buildFlowAnalysisDataset(analysisPeriod, 'level1'),
    [analysisPeriod],
  );
  const levelTwoDataset = useMemo(
    () => buildFlowAnalysisDataset(analysisPeriod, 'level2'),
    [analysisPeriod],
  );
  const effectiveScope = diagnosisLevel === 'level1' ? 'enterprise' : applied.scope;
  const levelTwoRows = effectiveScope === 'enterprise'
    ? levelTwoDataset.levelTwoBalanceRows
    : levelTwoDataset.levelTwoBalanceRows.filter((row) => row.level1EnergyUnitId === effectiveScope);
  const levelTwoAllocated = levelTwoRows.reduce(
    (total, row) => total + row.distributionStandardAmount,
    0,
  );
  const levelTwoUtilized = levelTwoRows.reduce(
    (total, row) => total + row.utilizationStandardAmount,
    0,
  );
  const levelTwoPending = levelTwoRows.reduce(
    (total, row) => total + row.pendingStandardAmount,
    0,
  );
  const levelTwoOver = levelTwoRows.reduce(
    (total, row) => total + row.overAllocatedStandardAmount,
    0,
  );
  const levelOneAllocated = levelOneDataset.utilizationStandardCoalAmount;
  const levelOneRate = levelOneDataset.internalAvailableStandardCoalAmount > 0
    ? levelOneAllocated / levelOneDataset.internalAvailableStandardCoalAmount * 100
    : 0;
  const levelTwoRate = levelTwoAllocated > 0 ? levelTwoUtilized / levelTwoAllocated * 100 : 0;
  const anomalyCount = diagnosisLevel === 'level1'
    ? levelOneDataset.levelOneBalanceRows.filter((row) => row.status !== '已分配').length
    : levelTwoRows.filter((row) => row.status !== '已归集').length;
  const ranks = buildDiagnosisRanks(
    diagnosisLevel,
    levelOneDataset.levelOneBalanceRows,
    levelTwoRows,
  );
  const issueValues = [
    {
      label: '一级未分配',
      value: effectiveScope === 'enterprise' ? levelOneDataset.differenceStandardCoalAmount : 0,
      tone: 'blue',
    },
    { label: '二级待分解', value: levelTwoPending, tone: 'orange' },
    { label: '二级超额', value: levelTwoOver, tone: 'red' },
    {
      label: '转换待校验差额',
      value: effectiveScope === 'enterprise'
        ? levelOneDataset.conversionDifferenceStandardCoalAmount
        : 0,
      tone: 'purple',
    },
  ] as const;

  const applyFilters = () => {
    setApplied({
      period,
      month,
      scope: diagnosisLevel === 'level1' ? 'enterprise' : scope,
    });
    notify('已按当前条件更新能源平衡诊断');
  };

  const changePeriod = (nextPeriod: 'month' | 'year') => {
    setPeriod(nextPeriod);
    setApplied((current) => ({ ...current, period: nextPeriod }));
    setSelection(null);
  };

  const resetFilters = () => {
    setPeriod('month');
    setMonth(6);
    setScope('enterprise');
    setDiagnosisLevel('level1');
    setApplied({ period: 'month', month: 6, scope: 'enterprise' });
    notify('筛选条件已重置');
  };

  return <Page toast={toast}>
    <BalanceFilters
      period={period}
      setPeriod={changePeriod}
      month={month}
      setMonth={setMonth}
      scope={scope}
      setScope={setScope}
      level={diagnosisLevel}
      setLevel={(level) => {
        setDiagnosisLevel(level);
        if (level === 'level1') setScope('enterprise');
      }}
      levelOneUnits={levelOneUnits}
      onQuery={applyFilters}
      onReset={resetFilters}
    />
    <div className={styles.balanceLevelSummary}>
      <strong>{diagnosisLevel === 'level1' ? '一级分配平衡' : '二级利用归集'}</strong>
      <span>
        {applied.period === 'year' ? '2026年度' : `2026年${applied.month}月`}
        {' · '}
        {effectiveScope === 'enterprise'
          ? '全企业'
          : levelOneUnits.find((unit) => unit.energyUnitId === effectiveScope)?.energyUnitName}
      </span>
    </div>
    <div className={styles.kpiFive}>
      {diagnosisLevel === 'level1' ? <>
        <Kpi label="厂内可分配量" value={format(levelOneDataset.internalAvailableStandardCoalAmount, 1)} unit="tce" sub={<>统一读取能流聚合结果</>} />
        <Kpi label="一级已分配量" value={format(levelOneAllocated, 1)} unit="tce" sub={<>一级用能单元归集量</>} />
        <Kpi label="一级未分配量" value={format(levelOneDataset.differenceStandardCoalAmount, 1)} unit="tce" danger={levelOneDataset.differenceStandardCoalAmount > 0.01} sub={<>另有外部输出 {format(levelOneDataset.externalStandardCoalAmount, 1)} tce</>} />
        <Kpi label="一级分配率" value={format(levelOneRate, 1)} unit="%" sub={<>已分配量 ÷ 厂内可分配量</>} />
        <Kpi label="异常对象数" value={String(anomalyCount)} unit="项" danger={anomalyCount > 0} sub={<>按能源品种识别勾稽问题</>} />
      </> : <>
        <Kpi label="一级分配量" value={format(levelTwoAllocated, 1)} unit="tce" sub={<>当前范围的一级控制量</>} />
        <Kpi label="二级已归集量" value={format(levelTwoUtilized, 1)} unit="tce" sub={<>已归集至工序、系统或区域</>} />
        <Kpi label="待分解量" value={format(levelTwoPending, 1)} unit="tce" danger={levelTwoPending > 0.01} sub={<>仅统计一级大于二级的正差额</>} />
        <Kpi label="二级归集率" value={format(levelTwoRate, 1)} unit="%" sub={<>二级利用量 ÷ 一级分配量</>} />
        <Kpi label="层级异常量" value={format(levelTwoOver, 1)} unit="tce" danger={levelTwoOver > 0.01} sub={<>二级利用超出一级分配的部分</>} />
      </>}
    </div>
    <div className={styles.twoColumns}>
      <section className={`${styles.card} ${styles.panel}`}>
        <div className={styles.panelHead}>
          <h2>平衡问题构成</h2>
          <span>不同问题使用独立管理口径</span>
        </div>
        <BalanceIssueBars items={issueValues} />
      </section>
      <section className={`${styles.card} ${styles.panel}`}>
        <div className={styles.panelHead}>
          <h2>{diagnosisLevel === 'level1' ? '一级分配异常对象 TOP5' : '二级归集异常对象 TOP5'}</h2>
          <span>差额量（tce）　归集/分配率</span>
        </div>
        <DiagnosisRankList rows={ranks} onOpen={setSelection} />
      </section>
    </div>
    <section className={`${styles.card} ${styles.tableCard}`}>
      <h2>能源平衡诊断清单</h2>
      {diagnosisLevel === 'level1'
        ? <LevelOneDiagnosisTable
            rows={levelOneDataset.levelOneBalanceRows}
            onOpen={(row) => setSelection({ level: 'level1', row })}
          />
        : <LevelTwoDiagnosisTable
            rows={levelTwoRows}
            onOpen={(row) => setSelection({ level: 'level2', row })}
          />}
      <div className={styles.formula}>
        ⓘ　本页复用能流分析统一聚合结果；未分配、待分解、层级超额和转换差额分别统计，不将管理差额直接定义为能源损失。
      </div>
    </section>
    <BalanceRuleGuide />
    {selection && <BalanceDiagnosisDrawer
      selection={selection}
      period={analysisPeriod}
      onClose={() => setSelection(null)}
      onNavigate={(path) => {
        setSelection(null);
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }}
    />}
  </Page>;
}

function BalanceFilters({
  period,
  setPeriod,
  month,
  setMonth,
  scope,
  setScope,
  level,
  setLevel,
  levelOneUnits,
  onQuery,
  onReset,
}: {
  period: 'month' | 'year';
  setPeriod: (period: 'month' | 'year') => void;
  month: number;
  setMonth: (month: number) => void;
  scope: string;
  setScope: (scope: string) => void;
  level: FlowViewLevel;
  setLevel: (level: FlowViewLevel) => void;
  levelOneUnits: ReturnType<typeof listEnergyUnits>;
  onQuery: () => void;
  onReset: () => void;
}) {
  return <section className={`${styles.card} ${styles.filters}`}>
    <div className={styles.filterField}>
      <span>分析周期</span>
      <div className={styles.segment}>
        <button type="button" className={period === 'month' ? styles.segmentActive : ''} onClick={() => setPeriod('month')}>月度</button>
        <button type="button" className={period === 'year' ? styles.segmentActive : ''} onClick={() => setPeriod('year')}>年度</button>
      </div>
    </div>
    <Field label="年份"><YearInput aria-label="分析年度" value="2026" disabled /></Field>
    {period === 'month' && <Field label="月份"><select value={month} onChange={(event) => setMonth(Number(event.target.value))}>{months.map((label, index) => <option value={index + 1} key={label}>{label}</option>)}</select></Field>}
    <Field label="统计范围">
      <select value={level === 'level1' ? 'enterprise' : scope} disabled={level === 'level1'} onChange={(event) => setScope(event.target.value)}>
        <option value="enterprise">全企业</option>
        {levelOneUnits.map((unit) => <option key={unit.energyUnitId} value={unit.energyUnitId}>{unit.energyUnitName}</option>)}
      </select>
    </Field>
    <div className={styles.filterField}>
      <span>诊断层级</span>
      <div className={styles.segment}>
        <button type="button" className={level === 'level1' ? styles.segmentActive : ''} onClick={() => setLevel('level1')}>一级分配平衡</button>
        <button type="button" className={level === 'level2' ? styles.segmentActive : ''} onClick={() => setLevel('level2')}>二级利用归集</button>
      </div>
    </div>
    <div className={styles.filterSpacer} />
    <Button primary onClick={onQuery}>查询</Button>
    <Button onClick={onReset}>重置</Button>
  </section>;
}

function buildDiagnosisRanks(
  level: FlowViewLevel,
  levelOneRows: FlowLevelOneBalanceRow[],
  levelTwoRows: FlowLevelTwoBalanceRow[],
): DiagnosisRank[] {
  if (level === 'level1') {
    return levelOneRows
      .filter((row) => row.status !== '已分配')
      .map((row) => {
        const over = Math.max(
          row.distributionStandardAmount + row.externalOutputStandardAmount - row.availableStandardAmount,
          0,
        );
        const amount = row.unallocatedStandardAmount || over;
        const rate = row.availableStandardAmount > 0
          ? amount / row.availableStandardAmount * 100
          : 0;
        return {
          id: row.energyTypeId,
          name: row.energyTypeName,
          description: row.status === '存在未分配' ? '一级未分配' : '一级分配超出可用量',
          amount,
          rate,
          issueType: row.status === '存在未分配' ? '待分配' : '层级异常',
          selection: { level: 'level1' as const, row },
        };
      })
      .sort((left, right) => right.amount - left.amount)
      .slice(0, 5);
  }
  return levelTwoRows
    .filter((row) => row.status !== '已归集')
    .map((row) => ({
      id: row.rowId,
      name: row.level1EnergyUnitName,
      description: row.energyTypeName,
      amount: row.pendingStandardAmount || row.overAllocatedStandardAmount,
      rate: Number.isFinite(row.collectionRate) ? row.collectionRate : 0,
      issueType: row.status === '层级异常'
        ? '二级超额'
        : row.utilizationStandardAmount === 0
          ? '未维护二级数据'
          : '待分解',
      selection: { level: 'level2' as const, row },
    }))
    .sort((left, right) => right.amount - left.amount)
    .slice(0, 5);
}

function BalanceIssueBars({
  items,
}: {
  items: ReadonlyArray<{ label: string; value: number; tone: 'blue' | 'orange' | 'red' | 'purple' }>;
}) {
  const max = Math.max(...items.map((item) => item.value), 1);
  return <div className={styles.issueBars}>
    {items.map((item) => <div key={item.label}>
      <span>{item.label}</span>
      <div><i className={styles[`issue${item.tone}`]} style={{ width: `${item.value / max * 100}%` }} /></div>
      <strong>{format(item.value, 1)}</strong>
      <small>tce</small>
    </div>)}
    <p>转换差额仅表示投入与产出尚待核验的折标差额，不默认等同于实际损失。</p>
  </div>;
}

function DiagnosisRankList({
  rows,
  onOpen,
}: {
  rows: DiagnosisRank[];
  onOpen: (selection: BalanceSelection) => void;
}) {
  const colors = ['#3478F6', '#0AA06C', '#FF8700', '#7A54E8', '#37B5C3'];
  const max = Math.max(...rows.map((row) => row.amount), 1);
  return <div className={styles.ranks}>
    <div className={styles.rankHead}><span /><span>对象</span><span /><span>差额量</span><span>比率</span></div>
    {rows.length ? rows.map((row, index) => <button type="button" key={row.id} onClick={() => onOpen(row.selection)}>
      <i style={{ background: colors[index] }}>{index + 1}</i>
      <b title={`${row.name}｜${row.description}`}>{row.name}<small>{row.description}</small></b>
      <span><em style={{ width: `${row.amount / max * 100}%`, background: colors[index] }} /></span>
      <strong>{format(row.amount, 1)}</strong>
      <small>{format(row.rate, 1)}%</small>
    </button>) : <div className={styles.rankEmpty}>当前范围未识别到平衡异常对象</div>}
  </div>;
}

function levelOneDisplayStatus(row: FlowLevelOneBalanceRow) {
  if (row.status === '已分配') return '已平衡';
  if (row.status === '存在未分配') return '待分配';
  return '层级异常';
}

function levelTwoDisplayStatus(row: FlowLevelTwoBalanceRow) {
  if (row.status === '层级异常') return '层级异常';
  if (row.distributionStandardAmount > 0 && row.utilizationStandardAmount === 0) return '未维护二级数据';
  if (row.status === '待分解') return '待分解';
  return row.status === '已归集' ? '已归集' : '数据不完整';
}

function LevelOneDiagnosisTable({
  rows,
  onOpen,
}: {
  rows: FlowLevelOneBalanceRow[];
  onOpen: (row: FlowLevelOneBalanceRow) => void;
}) {
  return <div className={styles.tableWrap}><table><thead><tr>
    <th>能源品种</th><th>厂内可分配量（tce）</th><th>一级已分配量（tce）</th><th>外部输出量（tce）</th><th>一级未分配量（tce）</th><th>分配率</th><th>状态</th><th>操作</th>
  </tr></thead><tbody>{rows.length ? rows.map((row) => <tr key={row.energyTypeId}>
    <td>{row.energyTypeName}</td>
    <td>{format(row.availableStandardAmount, 1)}</td>
    <td>{format(row.distributionStandardAmount, 1)}</td>
    <td>{format(row.externalOutputStandardAmount, 1)}</td>
    <td className={row.unallocatedStandardAmount > 0.01 ? styles.warningNumber : ''}>{format(row.unallocatedStandardAmount, 1)}</td>
    <td>{format(row.distributionRate, 1)}%</td>
    <td><Status value={levelOneDisplayStatus(row)} /></td>
    <td><button type="button" className={styles.link} onClick={() => onOpen(row)}>查看详情</button></td>
  </tr>) : <tr><td colSpan={8} className={styles.emptyCell}>当前期间暂无一级能源平衡数据</td></tr>}</tbody></table></div>;
}

function LevelTwoDiagnosisTable({
  rows,
  onOpen,
}: {
  rows: FlowLevelTwoBalanceRow[];
  onOpen: (row: FlowLevelTwoBalanceRow) => void;
}) {
  return <div className={styles.tableWrap}><table><thead><tr>
    <th>一级用能单元</th><th>能源品种</th><th>一级分配量（tce）</th><th>二级利用量（tce）</th><th>待分解量（tce）</th><th>超出量（tce）</th><th>二级归集率</th><th>状态</th><th>操作</th>
  </tr></thead><tbody>{rows.length ? rows.map((row) => <tr key={row.rowId}>
    <td>{row.level1EnergyUnitName}</td>
    <td>{row.energyTypeName}</td>
    <td>{format(row.distributionStandardAmount, 1)}</td>
    <td>{format(row.utilizationStandardAmount, 1)}</td>
    <td className={row.pendingStandardAmount > 0.01 ? styles.warningNumber : ''}>{format(row.pendingStandardAmount, 1)}</td>
    <td className={row.overAllocatedStandardAmount > 0.01 ? styles.dangerNumber : ''}>{format(row.overAllocatedStandardAmount, 1)}</td>
    <td>{Number.isFinite(row.collectionRate) ? `${format(row.collectionRate, 1)}%` : '—'}</td>
    <td><Status value={levelTwoDisplayStatus(row)} /></td>
    <td><button type="button" className={styles.link} onClick={() => onOpen(row)}>查看详情</button></td>
  </tr>) : <tr><td colSpan={9} className={styles.emptyCell}>当前范围暂无二级利用归集数据</td></tr>}</tbody></table></div>;
}

function BalanceRuleGuide() {
  const rules = [
    ['一级未分配', '厂内可分配量大于一级分配量及外部输出', '检查一级用能单元数据或分配规则'],
    ['二级待分解', '一级分配量大于二级利用量', '补充下级工序、系统或区域利用数据'],
    ['二级超额', '二级利用量大于一级分配量', '检查重复录入、期间及单位'],
    ['转换差额偏高', '转换投入与产出折标差额待核验', '检查转换计量、输出记录及损失数据'],
    ['数据缺失', '月度记录不完整', '补录缺失月份'],
    ['单位异常', '上下级单位或折标逻辑不一致', '检查能源品种、单位及折标系数'],
  ];
  return <section className={`${styles.card} ${styles.ruleGuide}`}>
    <div><h2>规则说明与异常处置建议</h2><p>一期采用明确规则生成处置建议，不将管理差额包装为设备效率或泛化结论。</p></div>
    <div className={styles.ruleGrid}>{rules.map(([type, rule, action]) => <article key={type}><strong>{type}</strong><span>{rule}</span><p>{action}</p></article>)}</div>
  </section>;
}

function BalanceDiagnosisDrawer({
  selection,
  period,
  onClose,
  onNavigate,
}: {
  selection: BalanceSelection;
  period: FlowPeriod;
  onClose: () => void;
  onNavigate: (path: string) => void;
}) {
  const periodText = period.grain === 'year' ? `${period.year}年度` : `${period.year}年${period.month}月`;
  let objectName: string;
  let status: string;
  let values: Array<[string, string]>;
  let judgement: string;
  let actions: string[];
  if (selection.level === 'level1') {
    const row = selection.row;
    objectName = row.energyTypeName;
    status = levelOneDisplayStatus(row);
    values = [
      ['分析期间', periodText],
      ['诊断对象', row.energyTypeName],
      ['诊断层级', '一级分配平衡'],
      ['数据来源', '能源数据及能源转换与输出'],
      ['厂内可分配量', `${format(row.availableStandardAmount, 1)} tce`],
      ['一级已分配量', `${format(row.distributionStandardAmount, 1)} tce`],
      ['外部输出量', `${format(row.externalOutputStandardAmount, 1)} tce`],
      ['一级未分配量', `${format(row.unallocatedStandardAmount, 1)} tce`],
    ];
    judgement = row.status === '存在未分配'
      ? `${row.energyTypeName}仍有 ${format(row.unallocatedStandardAmount, 1)} tce 未归集到一级用能单元。`
      : `${row.energyTypeName}的一级分配及外部输出超过当前可分配量，需要核查重复记录或统计口径。`;
    actions = [
      '核对一级用能单元能源记录是否已录入',
      '检查能源品种、期间与折标单位是否一致',
      '核查外部输出与一级分配是否重复统计',
    ];
  } else {
    const row = selection.row;
    objectName = row.level1EnergyUnitName;
    status = levelTwoDisplayStatus(row);
    values = [
      ['分析期间', periodText],
      ['诊断对象', row.level1EnergyUnitName],
      ['能源品种', row.energyTypeName],
      ['诊断层级', '二级利用归集'],
      ['一级分配量', `${format(row.distributionStandardAmount, 1)} tce`],
      ['二级利用量', `${format(row.utilizationStandardAmount, 1)} tce`],
      ['待分解量', `${format(row.pendingStandardAmount, 1)} tce`],
      ['二级归集率', Number.isFinite(row.collectionRate) ? `${format(row.collectionRate, 1)}%` : '无法计算'],
    ];
    judgement = row.status === '层级异常'
      ? `${row.level1EnergyUnitName}的二级利用量超过一级分配量 ${format(row.overAllocatedStandardAmount, 1)} tce。`
      : `${row.level1EnergyUnitName}仍有 ${format(row.pendingStandardAmount, 1)} tce 能源未归集到下级工序、系统或区域。`;
    actions = row.status === '层级异常'
      ? ['检查一级和二级能源数据是否重复录入', '检查上下级记录期间与单位是否一致', '核查用能单元父子关系是否正确']
      : ['核对是否已维护对应二级用能单元', '核对二级能源记录与分析期间是否一致', '检查能源品种与单位是否一致'];
  }
  return <Drawer
    title={`${objectName}｜能源平衡诊断`}
    width={560}
    onClose={onClose}
    footer={<>
      <Button onClick={() => onNavigate('/energy-analysis/flow-analysis')}>查看能流图</Button>
      <Button primary onClick={() => onNavigate('/data-management/energy-data')}>前往数据管理</Button>
    </>}
  >
    <h3 className={styles.detailTitle}>关键证据</h3>
    <DetailGrid values={values} />
    <h3 className={styles.detailTitle}>问题判断</h3>
    <div className={styles.diagnosisJudgement}><Status value={status} /><p>{judgement}</p></div>
    <h3 className={styles.detailTitle}>建议动作</h3>
    <ul className={styles.diagnosisActions}>{actions.map((action) => <li key={action}>{action}</li>)}</ul>
  </Drawer>;
}

export function buildStrategyAnalysis(period: 'month' | 'year', scopeName: string, year = ENERGY_ANALYSIS_CURRENT_YEAR, month = ENERGY_ANALYSIS_REPORTED_MONTH, costSnapshot?: ReturnType<typeof buildCostAiSnapshot>) {
  const STRUCTURE_COST_GAP_THRESHOLD = 10;
  const HIGH_CARBON_SHARE_THRESHOLD = 40;
  const allUnits = listEnergyUnits(year).filter((unit) => unit.parentEnergyUnitId === null);
  const selectedUnit = scopeName === '全企业' ? undefined : allUnits.find((unit) => unit.energyUnitName === scopeName);
  const query = buildEnergyQueryDataset({ year, period, month, energyUnitId: selectedUnit?.energyUnitId });
  const previousQuery = buildEnergyQueryDataset({ year: year - 1, period, month, energyUnitId: selectedUnit?.energyUnitId });
  const unitQueries = allUnits.map((unit) => ({ unit, query: buildEnergyQueryDataset({ year, period, month, energyUnitId: unit.energyUnitId }) }));
  const typeConsumption = new Map<string, number>();
  unitQueries.forEach(({ query: unitQuery }) => unitQuery.rows.forEach((row) => {
    typeConsumption.set(row.energyTypeName, (typeConsumption.get(row.energyTypeName) ?? 0) + row.standardCoalAmount);
  }));
  const costs = listV11EnergyCosts().filter((item) => item.year === year);
  const costByType = new Map<string, number>();
  costs.forEach((cost) => {
    const energyRow = query.rows.find((row) => row.energyQueryRowId.includes(`:${cost.energyTypeId}`));
    const unitRows = unitQueries.flatMap((item) => item.query.rows);
    const source = energyRow ?? unitRows.find((row) => row.energyQueryRowId.includes(`:${cost.energyTypeId}`));
    if (!source) return;
    const value = period === 'month' ? (cost.monthlyCosts[month - 1] ?? 0) : cost.monthlyCosts.reduce((sum, amount) => sum + amount, 0);
    costByType.set(source.energyTypeName, value);
  });
  if (costSnapshot) {
    costByType.clear();
    for (const row of costSnapshot.rows) {
      if (row.recordedCost != null) costByType.set(row.name, row.recordedCost);
    }
  }
  const totalCost = [...costByType.values()].reduce((sum, value) => sum + value, 0);
  const costStructure = [...costByType.entries()].map(([name, value], index) => ({
    name,
    value,
    share: totalCost ? value / totalCost * 100 : 0,
    color: ['#2878FF', '#14AA72', '#FF8A00', '#7657F6', '#8D98A8'][index % 5],
  })).sort((a, b) => b.value - a.value);
  const structureDiagnosis = query.structure.map((item) => {
    const previousShare = previousQuery.structure.find((previous) => previous.label === item.label)?.share ?? 0;
    const shareChange = item.share - previousShare;
    const cost = costStructure.find((entry) => entry.name === item.label);
    const costValue = cost?.value ?? 0;
    const costShare = cost?.share ?? 0;
    const unitCost = item.amount > 0 ? costValue / item.amount * 10000 : null;
    const costGap = costShare - item.share;
    const isFossil = ['原煤', '天然气', '燃油', '焦炭'].includes(item.label);
    const isAlternative = ['RDF', '生物质', '绿电', '可再生能源'].includes(item.label);
    if (costGap >= STRUCTURE_COST_GAP_THRESHOLD) {
      return {
        ...item,
        shareChange,
        costValue,
        costShare,
        unitCost,
        priority: '重点优化',
        diagnosis: `成本占比高出 ${costGap.toFixed(1)} pp，优先核查价格与使用时段`,
        tone: 'red' as const,
      };
    }
    if (isFossil && item.share >= 40) {
      return {
        ...item,
        shareChange,
        costValue,
        costShare,
        unitCost,
        priority: '重点关注',
        diagnosis: `高碳能源占比 ${item.share.toFixed(1)}%，关注替代能源与工艺优化空间`,
        tone: 'orange' as const,
      };
    }
    if (isAlternative && shareChange > 0) {
      return {
        ...item,
        shareChange,
        costValue,
        costShare,
        unitCost,
        priority: '表现改善',
        diagnosis: `替代能源占比较上年同期提升 ${shareChange.toFixed(1)} 个百分点`,
        tone: 'green' as const,
      };
    }
    return {
      ...item,
      shareChange,
      costValue,
      costShare,
      unitCost,
      priority: Math.abs(shareChange) >= 1 ? '持续观察' : '结构稳定',
      diagnosis: Math.abs(shareChange) >= 1
        ? `占比较上年同期${shareChange > 0 ? '上升' : '下降'} ${Math.abs(shareChange).toFixed(1)} 个百分点`
        : '占比与上年同期基本持平',
      tone: Math.abs(shareChange) >= 1 ? 'blue' as const : 'gray' as const,
    };
  }).sort((left, right) => {
    const order = { red: 0, orange: 1, blue: 2, green: 3, gray: 4 };
    return order[left.tone] - order[right.tone] || right.share - left.share;
  });
  const costMismatch = [...structureDiagnosis]
    .filter((item) => item.costShare - item.share >= STRUCTURE_COST_GAP_THRESHOLD)
    .sort((left, right) => (right.costShare - right.share) - (left.costShare - left.share))[0];
  const fossilDependency = [...structureDiagnosis]
    .filter((item) => ['原煤', '天然气', '燃油', '焦炭'].includes(item.label) && item.share >= HIGH_CARBON_SHARE_THRESHOLD)
    .sort((left, right) => right.share - left.share)[0];
  const highestUnitCost = [...structureDiagnosis]
    .filter((item) => item.unitCost !== null)
    .sort((left, right) => (right.unitCost ?? 0) - (left.unitCost ?? 0))[0];
  const efficiencySignals = buildStrategyEfficiencySignals(year, { year, grain: period, month });
  const totalUnitConsumption = unitQueries.reduce((sum, item) => sum + item.query.total, 0);
  const rows = (selectedUnit ? unitQueries.filter((item) => item.unit.energyUnitId === selectedUnit.energyUnitId) : unitQueries)
    .filter((item) => item.query.total > 0)
    .map(({ unit, query: unitQuery }) => {
      const referenceCost = unitQuery.rows.reduce((sum, row) => {
        const totalForType = typeConsumption.get(row.energyTypeName) ?? 0;
        return sum + (costByType.get(row.energyTypeName) ?? 0) * (totalForType ? row.standardCoalAmount / totalForType : 0);
      }, 0);
      const efficiency = efficiencySignals.get(unit.energyUnitId);
      const efficiencyRisk = efficiency?.status === '高风险' || efficiency?.status === '趋势恶化';
      const efficiencyAttention = efficiency?.status === '对标关注' || efficiency?.status === '趋势关注';
      const efficiencyStatus = !efficiency || efficiency.status === '正常'
        ? '正常'
        : efficiency.status === '待完善'
          ? '数据待完善'
          : efficiency.status === '高风险'
            ? '高风险'
            : efficiency.status === '趋势恶化'
              ? '趋势恶化'
              : '需关注';
      return {
        name: unit.energyUnitName,
        consumption: unitQuery.total,
        share: totalUnitConsumption ? unitQuery.total / totalUnitConsumption * 100 : 0,
        cost: referenceCost,
        unitCost: unitQuery.total > 0 ? referenceCost / unitQuery.total * 10000 : null,
        change: unitQuery.yearOnYear,
        monthChange: period === 'month' ? unitQuery.monthOnMonth ?? null : null,
        attention: unitQuery.total / Math.max(totalUnitConsumption, 1) >= 0.2 ? '重点关注' : '一般关注',
        efficiency,
        efficiencyStatus,
        efficiencyRisk,
        efficiencyAttention,
      };
    }).sort((a, b) => b.consumption - a.consumption)
    .map((row) => {
      const highConcentration = row.share >= 50;
      const issueCode = row.efficiency?.ruleCode !== 'NO_DIAGNOSIS'
        ? row.efficiency?.ruleCode
        : Math.abs(row.change) >= ENERGY_CHANGE_ATTENTION
          ? 'ENERGY_CHANGE'
          : highConcentration
            ? 'LARGE_CONSUMER'
            : 'NO_DIAGNOSIS';
      const actionCode = row.efficiency?.actionCode !== 'VIEW_DETAIL'
        ? row.efficiency?.actionCode
        : issueCode === 'ENERGY_CHANGE'
          ? 'GO_OPERATION_DATA'
          : 'VIEW_DETAIL';
      const problem = issueCode === 'METRIC_PERIOD_INCOMPLETE'
        ? '能效数据待完善'
        : issueCode === 'BENCHMARK_DEVIATION'
          ? '能效对标偏差'
          : issueCode === 'INTENSITY_TREND_DEVIATION'
            ? '能效趋势偏差'
            : issueCode === 'ENERGY_CHANGE'
              ? '能耗量变化，需结合业务量判断'
              : issueCode === 'LARGE_CONSUMER'
                ? '能耗规模较大，能效正常'
                : '暂无明确异常';
      return {
        ...row,
        issueCode,
        actionCode,
        problem,
        action: strategyActionLabels[actionCode as keyof typeof strategyActionLabels] ?? strategyActionLabels.VIEW_DETAIL,
      };
    });
  const intensityView = buildIntensityCalculationView(year, selectedUnit ? 'unit' : 'factory', selectedUnit?.energyUnitId ?? 'factory');
  const intensity = intensityView.metrics.find((metric) => metric.name === '单位产品综合能耗');
  const intensityValue = period === 'month'
    ? intensity?.monthlyMetrics.find((item) => item.month === month)?.value ?? intensity?.value ?? null
    : intensity?.value ?? null;
  const coreFindings = [
    costMismatch && {
      category: '成本结构',
      categoryClass: 'findingCategoryCost',
      icon: '¥',
      title: `${costMismatch.label}成本结构差异`,
      evidence: <>成本占比明显高于能耗占比，结构差异 <b>+{(costMismatch.costShare - costMismatch.share).toFixed(1)} pp</b></>,
      action: '采购单价、峰谷时段及基本费用',
    },
    fossilDependency && {
      category: '能源结构',
      categoryClass: 'findingCategoryEnergy',
      icon: '◒',
      title: `${fossilDependency.label}高碳能源占比高`,
      evidence: <>原煤是当前主要高碳能源，需关注能源替代与重点工序优化</>,
      action: '替代能源比例和重点工序优化空间',
    },
    highestUnitCost && {
      category: '单位成本',
      categoryClass: 'findingCategoryUnitCost',
      icon: '↗',
      title: `${highestUnitCost.label}单位用能成本最高`,
      evidence: <>电力是当前单位用能成本最高的能源品种</>,
      action: '采购价格、计价方式及使用时段',
    },
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));
  return { query, totalCost, costStructure, structureDiagnosis, coreFindings, rows, intensity: intensityValue, intensityUnit: intensity?.unit ?? 'kgce/t' };
}

function AnalysisPage() {
  const { toast, notify } = useFeedback();
  const [period, setPeriod] = useState<'month' | 'year'>('month');
  const [year, setYear] = useState(ENERGY_ANALYSIS_CURRENT_YEAR);
  const [month, setMonth] = useState(ENERGY_ANALYSIS_REPORTED_MONTH);
  const [compareYear, setCompareYear] = useState(false);
  const [applied, setApplied] = useState({ compareYear: false, period: 'month' as 'month' | 'year', year: ENERGY_ANALYSIS_CURRENT_YEAR, month: ENERGY_ANALYSIS_REPORTED_MONTH });
  const [selectedRow, setSelectedRow] = useState<StrategyAnalysisRow | null>(null);
  const navigateTo = (path: string) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  const costSnapshot = useMemo(() => buildCostAiSnapshot(applied, DEMO_ORGANIZATION_NAME), [applied]);
  const analysis = useMemo(() => buildStrategyAnalysis(applied.period, '全企业', applied.year, applied.month, costSnapshot), [applied, costSnapshot]);
  const hasCosts = costSnapshot.rows.some(row => row.recordedCost != null);
  const completeCosts = hasCosts && costSnapshot.rows.every(row => row.recordedCost != null)
    && (applied.period === 'month' || applied.year < new Date().getFullYear());
  const changePeriod = (nextPeriod: 'month' | 'year') => {
    setPeriod(nextPeriod);
    setApplied((current) => ({ ...current, period: nextPeriod }));
    setSelectedRow(null);
  };
  return <Page toast={toast}>
    <CommonFilters comparison={compareYear} setComparison={setCompareYear} period={period} setPeriod={changePeriod} year={year} setYear={setYear} month={month} setMonth={setMonth} showScope={false} onQuery={() => { setApplied({ compareYear, period, year, month }); setSelectedRow(null); notify('查询条件已更新'); }} onReset={() => { setPeriod('month'); setYear(ENERGY_ANALYSIS_CURRENT_YEAR); setMonth(ENERGY_ANALYSIS_REPORTED_MONTH); setCompareYear(false); setApplied({ compareYear: false, period: 'month', year: ENERGY_ANALYSIS_CURRENT_YEAR, month: ENERGY_ANALYSIS_REPORTED_MONTH }); setSelectedRow(null); notify('已重置查询条件'); }} />
    <div className={styles.kpiThree}><Kpi label="能源消费总量" value={format(analysis.query.total, 1)} unit="tce" icon="◔" hideSub sub={<>同比　<b className={analysis.query.yearOnYear > 0 ? styles.up : styles.down}>{analysis.query.yearOnYear >= 0 ? '+' : ''}{analysis.query.yearOnYear.toFixed(1)}%</b></>} /><Kpi label={applied.period === 'year' ? '已记录综合能源成本' : '综合能源成本'} value={hasCosts ? format(analysis.totalCost, 1) : '—'} unit="万元" icon="◉" hideSub sub={<>来自数据管理－能源成本</>} /><Kpi label="单位综合用能成本" value={completeCosts && analysis.query.total > 0 ? format(analysis.totalCost / analysis.query.total * 10000, 2) : '—'} unit="元/tce" icon="¥" hideSub sub={<>综合能源成本 ÷ 能源消费总量</>} /><Kpi label="单位产品综合能耗" value={analysis.intensity === null ? '—' : format(analysis.intensity, 1)} unit={analysis.intensityUnit} icon="↗" hideSub sub={<>来自能耗指标</>} /></div>
    <div className={styles.analysisInsightGrid}>
      <section className={`${styles.card} ${styles.panel} ${styles.structureDiagnosisCard}`}>
        <div className={styles.panelHead}>
          <div><h2>能源品种消耗与成本对比</h2><p>对比各能源品种的能耗占比、成本占比及单位用能成本</p></div>
        </div>
        <StructureCostComparison rows={analysis.structureDiagnosis} />
      </section>
      <section className={`${styles.card} ${styles.panel} ${styles.coreFindingsCard}`}><div className={styles.panelHead}><div><h2>结构对比分析发现</h2><p>从能源结构、成本结构和单位成本三个角度列出本期发现</p></div><span className={styles.findingCount}>本期发现 {analysis.coreFindings.length} 项</span></div><CoreFindings rows={analysis.coreFindings} /></section>
    </div>
    <section className={`${styles.card} ${styles.tableCard}`}>
      <div className={styles.panelHead}><div><h2>重点用能单元分析</h2><p>集中查看各用能单元的能耗、能效和成本情况，简要识别需要关注的对象</p></div></div>
      <div className={styles.tableWrap}><table className={`${styles.priorityTable} ${styles.analysisPreparationTable}`}><thead><tr><th>用能单元</th><th>能耗量（tce）</th><th>能耗占比</th><th>估算成本（万元）</th><th>能效指标</th><th>分析结论</th><th>操作</th></tr></thead><tbody>{analysis.rows.map((row) => <tr key={row.name}>
        <td><strong>{row.name}</strong></td>
        <td>{format(row.consumption, 1)}</td>
        <td>{row.share.toFixed(1)}%</td>
        <td>{format(row.cost, 1)}</td>
        <td>{row.efficiency?.value === null || row.efficiency?.value === undefined ? '—' : `${format(row.efficiency.value, 1)} ${row.efficiency.unit}`}</td>
        <td>{row.problem}</td>
        <td><button type="button" className={`${styles.link} ${styles.actionLink}`} onClick={() => { if (row.efficiencyStatus === '数据待完善') { const action = incompleteDataAction(row); action.path ? navigateTo(`${action.path}?returnTo=/asset-strategy/analysis`) : setSelectedRow(row); } else setSelectedRow(row); }}>{row.efficiencyStatus === '数据待完善' ? incompleteDataAction(row).label : '查看分析'}　›</button></td>
      </tr>)}</tbody></table></div>
      <small className={styles.structureNote}>表格用于快速识别用能单元的分析状态；数据待完善对象根据缺失类型补充能源数据、运营数据或检查指标配置，其他对象可点击“查看分析”了解纳入原因、关键指标（含能耗量同比/环比）和判断依据。成本为参考估算值，不代表用能单元实际财务成本。</small>
    </section>
    <AnalysisAssistant context={{ cost: costSnapshot, period: costSnapshot.period, organization: costSnapshot.scope }}
      notify={notify} pageFilters={applied} onApplyHistoryFilters={({ year, period, month, compareYear = false }) => {
        setYear(year);
        setPeriod(period);
        setMonth(month);
        setCompareYear(compareYear);
        setApplied({ year, period, month, compareYear });
        setSelectedRow(null);
      }} />
    {selectedRow && <StrategyAnalysisModal row={selectedRow} onClose={() => setSelectedRow(null)} onNavigate={(path) => { setSelectedRow(null); navigateTo(path); }} />}
  </Page>;
}

type UnitAnalysisStatus = 'normal' | 'attention' | 'incomplete';

type UnitAnalysisDetail = {
  status: UnitAnalysisStatus;
  statusLabel: string;
  headline: string;
  explanation: string;
  inclusionReason: string;
  metrics: Array<[string, string, string]>;
  judgement: string;
  judgementSource: string;
  nextStep: string;
  checks: string[];
  actionCode: keyof typeof strategyActionLabels;
};

const strategyActionRoutes: Partial<Record<keyof typeof strategyActionLabels, string>> = {
  GO_BENCHMARK: '/energy-analysis/benchmarking',
  GO_OPERATION_DATA: '/data-management/operations',
  GO_ENERGY_DATA: '/data-management/energy-data',
  GO_INTENSITY: '/energy-analysis/intensity',
};

function incompleteDataAction(row: StrategyAnalysisRow) {
  const reason = (row.efficiency?.dataIssues ?? [row.efficiency?.dataIssue ?? '']).join('、');
  if (/能源消费记录|能源数据|能源分子/.test(reason)) {
    return { label: '补充能源数据', path: strategyActionRoutes.GO_ENERGY_DATA! };
  }
  if (/运营分母|产量|产值|面积|吞吐量|供气量|蒸汽产量/.test(reason)) {
    return { label: '补充运营数据', path: strategyActionRoutes.GO_OPERATION_DATA! };
  }
  if (/指标配置|适用性|计算口径/.test(reason)) {
    return { label: '检查指标配置', path: strategyActionRoutes.GO_INTENSITY! };
  }
  if (/单位产品|单位建筑面积|单位物流作业量|单位供气|单位蒸汽|单位供能量|单位运行能耗/.test(row.efficiency?.metricName ?? '')) {
    return { label: '补充运营数据', path: strategyActionRoutes.GO_OPERATION_DATA! };
  }
  return { label: '查看缺失数据', path: undefined };
}

function buildUnitAnalysisDetail(row: StrategyAnalysisRow): UnitAnalysisDetail {
  const isIncomplete = row.efficiencyStatus === '数据待完善';
  const isAttention = row.efficiencyRisk || row.efficiencyAttention || row.issueCode === 'ENERGY_CHANGE';
  const status: UnitAnalysisStatus = isIncomplete ? 'incomplete' : isAttention ? 'attention' : 'normal';
  const statusLabel = status === 'incomplete' ? '数据待完善' : status === 'attention' ? '存在关注项' : '暂无明显偏差';
  const actionCode = (isIncomplete
    ? row.efficiency?.dataIssues?.some((issue) => /能源消费记录|能源数据|能源分子/.test(issue))
      ? 'GO_ENERGY_DATA'
      : row.efficiency?.dataIssues?.some((issue) => /运营分母|产量|产值|面积|吞吐量|供气量|蒸汽产量/.test(issue))
        ? 'GO_OPERATION_DATA'
        : /单位产品|单位建筑面积|单位物流作业量|单位供气|单位蒸汽|单位供能量|单位运行能耗/.test(row.efficiency?.metricName ?? '')
          ? 'GO_OPERATION_DATA'
        : 'GO_INTENSITY'
    : row.actionCode && row.actionCode in strategyActionLabels ? row.actionCode : 'VIEW_DETAIL') as keyof typeof strategyActionLabels;
  const metricValue = row.efficiency?.value === null || row.efficiency?.value === undefined
    ? '—'
    : `${format(row.efficiency.value, 1)} ${row.efficiency.unit}`;
  const headline = isIncomplete
    ? `${row.name}当前数据待完善`
    : row.issueCode === 'LARGE_CONSUMER' || row.issueCode === 'NO_DIAGNOSIS'
      ? `${row.name}暂未发现明显能效偏差`
      : row.problem;
  const inclusionReason = isIncomplete
    ? '当前期间缺少形成能效指标所需的数据，因此需要补充数据后再判断。'
    : row.issueCode === 'BENCHMARK_DEVIATION'
      ? `${row.name}的能效对标结果存在偏差，因此列入分析对象。`
      : row.issueCode === 'INTENSITY_TREND_DEVIATION'
        ? `${row.name}的单位产品综合能耗变化值得关注，因此列入分析对象。`
        : row.issueCode === 'ENERGY_CHANGE'
          ? `${row.name}的能耗量发生变化，需要结合业务量进一步分析。`
          : row.issueCode === 'LARGE_CONSUMER'
            ? `${row.name}能耗规模较大，占当前分析范围的 ${row.share.toFixed(1)}%，因此列入分析对象。`
            : '当前对象已纳入本期用能单元分析，暂未命中明确异常规则。';
  const judgement = isIncomplete
    ? '能效指标数据待完善'
    : row.efficiency?.evidence ?? (row.issueCode === 'ENERGY_CHANGE'
      ? `能耗量同比变化 ${row.change >= 0 ? '+' : ''}${row.change.toFixed(1)}%`
      : '当前没有命中异常规则。');
  const checks = isIncomplete
    ? ['当前期间能源数据是否已录入', '产量、产值等运营分母是否已维护', '指标适用性和计算口径是否正确']
    : row.issueCode === 'BENCHMARK_DEVIATION' || row.issueCode === 'INTENSITY_TREND_DEVIATION'
      ? ['指标目标、统计期间和计算口径', '生产负荷与产量变化', '对应能源数据和运营数据是否属于同一期间']
      : row.issueCode === 'ENERGY_CHANGE'
        ? ['生产负荷、产量或运行时长是否发生变化', '能耗数据与运营数据是否属于同一期间']
        : ['生产负荷与产量变化是否匹配', '当前期间能耗数据是否与分析范围一致'];
  const nextStep = isIncomplete
    ? '补充当前期间能耗指标数据后重新计算'
    : actionCode === 'VIEW_DETAIL'
      ? '继续观察单位产品综合能耗变化'
      : row.action ?? strategyActionLabels.VIEW_DETAIL;
  return {
    status,
    statusLabel,
    headline,
    explanation: isIncomplete
      ? '请先补充当前期间所需数据，再重新计算能效指标。'
      : isAttention
        ? '已识别到需要关注的指标，建议查看下方判断依据。'
        : '当前指标已完成计算，可继续观察后续变化。',
    inclusionReason,
    metrics: [
      ['能耗量', `${format(row.consumption, 1)} tce`, '能源数据'],
      ['能耗占比', `${row.share.toFixed(1)}%`, '当前分析范围'],
      ['能耗量环比变化', row.monthChange === null ? '年度分析不适用' : `${row.monthChange >= 0 ? '+' : ''}${row.monthChange.toFixed(1)}%`, '能源数据'],
      ['能耗量同比变化', `${row.change >= 0 ? '+' : ''}${row.change.toFixed(1)}%`, '同期对比'],
      ['单位产品综合能耗', metricValue, row.efficiency?.metricName ?? '能耗指标'],
      ['单位用能成本（参考）', row.unitCost === null ? '—' : `${format(row.unitCost, 2)} 元/tce`, '企业级成本按用量折算'],
    ],
    judgement,
    judgementSource: isIncomplete
      ? '请补充当前期间能源数据和运营数据后重新计算'
      : row.efficiency?.metricName ? `指标：${row.efficiency.metricName}（${metricValue}）` : '依据：能耗规模和变化情况',
    nextStep,
    checks,
    actionCode,
  };
}

function StrategyAnalysisModal({ row, onClose, onNavigate }: { row: StrategyAnalysisRow; onClose: () => void; onNavigate: (path: string) => void }) {
  const detail = buildUnitAnalysisDetail(row);
  const targetPath = strategyActionRoutes[detail.actionCode];
  return <Modal title={`${row.name}｜用能分析详情`} width={720} onClose={onClose} footer={<><Button onClick={onClose}>关闭</Button>{targetPath && <Button primary onClick={() => onNavigate(targetPath)}>{strategyActionLabels[detail.actionCode]}</Button>}</>}>
    <div className={`${styles.strategyDetailSummary} ${styles[`strategyDetailSummary${detail.status === 'incomplete' ? 'incomplete' : detail.status === 'attention' ? 'attention' : 'normal'}`]}`}><span className={styles.strategyDetailBadge}>{detail.statusLabel}</span><div><strong>{detail.headline}</strong><p>{detail.explanation}</p></div></div>
    <section className={styles.strategyDetailSection}><h3>纳入分析原因</h3><div className={styles.strategyEvidence}><strong>{detail.inclusionReason}</strong></div></section>
    <section className={`${styles.strategyDetailSection} ${styles.strategyEvidenceSection}`}><h3>关键指标</h3><div className={styles.strategyEvidenceCards}>{detail.metrics.map(([label, value, source]) => <div key={label}><span>{label}</span><b>{value}</b><small>{source}</small></div>)}</div></section>
    <section className={styles.strategyDetailSection}><h3>判断依据</h3><div className={styles.strategyEvidence}><strong>{detail.judgement}｜{detail.judgementSource}</strong></div></section>
    <section className={`${styles.strategyDetailSection} ${styles.strategyActionSection}`}><h3>后续建议</h3><div className={styles.strategyActionBox}><strong>{detail.nextStep}</strong><ul>{detail.checks.map((item) => <li key={item}>{item}</li>)}</ul></div></section>
  </Modal>;
}

function StructureCostComparison({ rows }: { rows: ReturnType<typeof buildStrategyAnalysis>['structureDiagnosis'] }) {
  return <div className={styles.structureComparison}>
    <div className={styles.comparisonLegend}><span><i className={styles.energyShareDot} />能耗占比</span><span><i className={styles.costShareDot} />成本占比</span></div>
    <div className={styles.comparisonHeader}><span /><span /><span>能耗占比</span><span>成本占比</span><span>单位用能成本</span></div>
    {rows.map((row) => {
      return <div className={styles.comparisonRow} key={row.label}>
        <strong><i style={{ background: row.color }} />{row.label}</strong>
        <div className={styles.shareTracks}>
          <span><i style={{ width: `${row.share}%` }} /></span>
          <span><i style={{ width: `${row.costShare}%` }} /></span>
        </div>
        <span className={styles.shareValue}>{row.share.toFixed(1)}%</span>
        <span className={styles.shareValue}>{row.costShare.toFixed(1)}%</span>
        <span className={styles.unitCostValue}>{row.unitCost === null ? '—' : `${format(row.unitCost, 2)} 元/tce`}</span>
      </div>;
    })}
    <small className={styles.structureNote}>单位成本和成本结构差异用于提示进一步核查，不等同于能效偏差、能源浪费或节能潜力。</small>
  </div>;
}

function CoreFindings({ rows }: { rows: ReturnType<typeof buildStrategyAnalysis>['coreFindings'] }) {
  return <div className={styles.coreFindings}>{rows.map((row) => <article key={row.title} className={`${styles.findingNeutral} ${styles[row.categoryClass]}`}>
    <div className={styles.findingBody}><div className={styles.findingHeader}><span className={`${styles.findingCategory} ${styles[row.categoryClass]}`}><i>{row.icon}</i>{row.category}</span><strong>{row.title}</strong></div><p className={styles.findingEvidence}>{row.evidence}</p><span className={styles.findingAction}><b>建议核查</b>：{row.action}</span></div>
  </article>)}</div>;
}

function BudgetPage() {
  const { toast, notify } = useFeedback();
  const budgetTabId = useId();
  const scenario = new URLSearchParams(useLocation().search).get('carbon-demo');
  const readOnlySample = scenario === 'over' || scenario === 'missing' ? scenario : null;
  const initialYear = readOnlySample || scenario !== 'legacy' ? carbonBudgetDemoYear : ENERGY_ANALYSIS_CURRENT_YEAR;
  const [budgetType, setBudgetType] = useState<BudgetType>('carbon');
  const [year, setYear] = useState(initialYear);
  const [appliedYear, setAppliedYear] = useState(initialYear);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [trendScope, setTrendScope] = useState('全企业');
  const normalSample = !readOnlySample && scenario !== 'legacy' && appliedYear === carbonBudgetDemoYear;
  const asOf = normalSample || readOnlySample ? new Date(carbonBudgetDemoDate) : undefined;
  const assistantPair = readOnlySample ? carbonBudgetDemoPair(readOnlySample) : assistantBudgetPair(appliedYear, asOf, normalSample || undefined);
  const energyInput = budgetType === 'energy' && normalSample ? assistantBudgetPair(appliedYear).energy : assistantPair.energy;
  const enterprise = budgetType === 'energy' ? energyInput : assistantPair.carbon;
  const units = listEnergyUnits(appliedYear).filter((unit) => unit.parentEnergyUnitId === null);
  const unitInputs = units.map((unit) => buildBudgetInput(budgetType, appliedYear, unit.energyUnitName, unit.energyUnitId,
    budgetType === 'carbon' ? asOf : undefined, true, normalSample));
  // Prediction inputs exclude the budget target. Target edits only recompute the comparison.
  const forecastKey = JSON.stringify((budgetType === 'energy' && !readOnlySample ? [enterprise, ...unitInputs] : []).map(input => ({...input,target:null,monthlyTargetValues:undefined})));
  const [readings,setReadings] = useState<{key:string; rows:{forecast?:BudgetModelForecast; notice?:string}[]}>();
  useEffect(() => {
    let active = true;
    const series: BudgetInput[] = JSON.parse(forecastKey);
    if (!series.length) return;
    void Promise.all(series.map(input=>requestAssistant<{forecast?:BudgetModelForecast; notice?:string}>('budget-forecast',
      {input:{...input,target:null}}).catch(()=>({notice:'模型暂不可用，按原预算规则展示。'})))).then(rows=>{
      if(active) setReadings({key:forecastKey,rows});
    });
    return ()=>{active=false;};
  },[forecastKey]);
  const forecasts = readings?.key===forecastKey ? readings.rows : undefined;
  const metrics = calculateBudget(enterprise,forecasts?.[0]?.forecast);
  const forUnit = (input: BudgetInput) => calculateBudget(input,forecasts?.[unitInputs.indexOf(input)+1]?.forecast);
  const energyBudget = budgetType === 'energy';
  const trendInput = unitInputs.find((input) => input.scope === trendScope) ?? enterprise;
  const signed = (value: number | null) => value === null ? '—' : (value > 0 ? '+' : '') + budgetAmount(value);
  const targetAction = metrics.target === null ? '配置目标' : '调整目标';
  const refresh = (nextYear: number) => {
    setAppliedYear(nextYear);
    setOverlay(null);
    setTrendScope('全企业');
    notify('已按当前年度更新预算数据');
  };
  const budgetFilters = <CommonFilters cycle yearLabel={energyBudget ? undefined : '预算年度'} year={year} setYear={setYear} showScope={false}
    onQuery={() => refresh(year)} onReset={() => { setYear(ENERGY_ANALYSIS_CURRENT_YEAR); refresh(ENERGY_ANALYSIS_CURRENT_YEAR); }} />;
  const trendSelector = unitInputs.length > 0 && <div className={styles.chartActions}>
    <select aria-label="趋势对象" className={styles.trendScopeSelect} value={trendInput.scope}
      onChange={event => setTrendScope(event.target.value)}>
      {[enterprise, ...unitInputs].map(({ scope }) => <option key={scope} value={scope}>{scope}</option>)}
    </select>
  </div>;
  const scopeChanged = !energyBudget && budgetScopeChanged(
    getBudgetTarget('carbon', appliedYear, null, normalSample)?.carbonManagementScope,
    carbonBudgetScopeOptions(appliedYear, null, normalSample).defaultScope,
  );
  const configureEnterprise = !readOnlySample && <button type="button" className={styles.summaryAction}
    onClick={() => setOverlay({ kind: 'budget', type: budgetType, energyUnitId: null, scopeName: '全企业' })}>
    {targetAction}<span className={styles.srOnly}>目标预算配置</span>
  </button>;
  return <Page toast={toast}>
    <section className={`${styles.card} ${styles.budgetCard} ${budgetStyles.dashboard}`} data-prd="REQ-ASSET-BUDGET">
      {!readOnlySample && budgetFilters}
      {!energyBudget && (normalSample || readOnlySample) && <p className={styles.chartContext}>独立演示 · 企业预算初始范围为原煤、外购电力、天然气和外购蒸汽四类能源相关排放。</p>}
      {!energyBudget && scenario === 'legacy' && <p className={styles.chartContext}>历史目标范围核对示例</p>}
      <div className={styles.budgetTabs} role="group" aria-label="预算类型">
        <button type="button" aria-pressed={energyBudget} aria-labelledby={`${budgetTabId}-energy-label`}
          aria-describedby={`${budgetTabId}-energy-description`} onClick={() => setBudgetType('energy')}>
          <span className={styles.budgetTabIcon}><BalanceDrawerIcon name="energy" /></span>
          <span className={styles.budgetTabText}>
            <strong id={`${budgetTabId}-energy-label`}>能源预算管理</strong>
            <span id={`${budgetTabId}-energy-description`}>用能预算执行与全年预测</span>
          </span>
        </button>
        <button type="button" data-budget-kind="carbon" aria-pressed={!energyBudget} aria-labelledby={`${budgetTabId}-carbon-label`}
          aria-describedby={`${budgetTabId}-carbon-description`} onClick={() => setBudgetType('carbon')}>
          <span className={styles.budgetTabIcon}><BalanceDrawerIcon name="leaf" /></span>
          <span className={styles.budgetTabText}>
            <strong id={`${budgetTabId}-carbon-label`}>碳排放预算管理</strong>
            <span id={`${budgetTabId}-carbon-description`}>排放预算执行与全年预测</span>
          </span>
        </button>
      </div>
      {energyBudget && metrics.forecast !== null && <p className={styles.chartContext}>{enterprise.physical ? '按分品种实物量的历史同期变化预测' : forecasts?.[0]?.forecast?.model ?? (forecasts ? '历史同比降级预测' : '当前显示同比参照，正在读取模型预测')}</p>}
      <EnergyBudgetSummary metrics={metrics} targetAction={configureEnterprise} />
      {scopeChanged && <p className={styles.chartContext}>管理对象的排放范围已变化。请在「调整目标」中评估影响，当前按已保存范围比较。</p>}
      <div className={budgetStyles.middle}>
        <EnergyBudgetTrend metrics={trendInput === enterprise ? metrics : forUnit(trendInput)}
          scope={trendInput.scope} year={appliedYear} selector={trendSelector} />
        <EnergyBudgetProgress scope={trendInput.scope} metrics={trendInput === enterprise ? metrics : forUnit(trendInput)} conditionalNote={metrics.conditional && enterprise.kind === 'energy'
          ? '按当前折标口径 · ' + enterprise.excluded.join('、') + '待核对' : undefined} />
      </div>
      {unitInputs.length > 0 && <div className={`${styles.execution} ${budgetStyles.tablePanel}`}>
        <div className={styles.executionHead}><div>
          <h2>{energyBudget ? '用能单元预算执行' : '各单元碳预算执行'}</h2>
          <p>{energyBudget ? '各单元按独立配置的目标判断执行情况。' : '单元排放按各自台账估算，与企业台账的来源和预测方法可能不同，单元数值不用于加总企业排放。'}</p>
        </div>{<span className={styles.executionScope}>已配置目标 {unitInputs.filter(input => input.target?.value != null).length}/{unitInputs.length}</span>}</div>
        <div className={styles.tableWrap}><table>
          <thead><tr><th scope="col">管理对象</th><th scope="col">年度目标（{metrics.unit}）</th><th scope="col">当前累计（{metrics.unit}）</th>
            <th scope="col">预计全年（{metrics.unit}）</th><th scope="col">年末偏差（{metrics.unit}）</th><th scope="col">偏差（%）</th>
            <th scope="col">状态</th>{!readOnlySample && <th scope="col">操作</th>}</tr></thead>
          <tbody>{unitInputs.map((input, index) => {
            const row = forUnit(input);
            const monthly = input.kind === 'carbon' ? input.monthly : undefined;
            const annual = row.forecast ?? (monthly && row.actual.length === 12 ? row.used : null);
            const gap = row.gap;
            const gapRate = row.gapRate;
            const unitId = units[index].energyUnitId;
            const changed = input.kind === 'carbon' && budgetScopeChanged(getBudgetTarget('carbon', appliedYear, unitId, normalSample)?.carbonManagementScope,
              carbonBudgetScopeOptions(appliedYear, unitId, normalSample).defaultScope);
            const status = changed ? '管理范围已变化' : monthly && row.carbonRate?.kind === 'reference' ? '范围待核对' : row.status;
            return <tr key={units[index].energyUnitId}>
              <td>{input.scope}</td><td>{row.target === null ? '未配置' : budgetAmount(row.target)}</td>
              <td>{row.used === null ? '—' : budgetAmount(row.used)}{row.actual.length > 0 && <small>（至{row.actual.length}月）</small>}</td>
              <td>{annual === null ? '—' : budgetAmount(annual)}</td>
              <td className={(gap ?? 0) > 0 ? styles.up : ''}>{signed(gap)}</td>
              <td>{gapRate === null ? '—' : signed(gapRate) + '%'}</td><td><Status value={status} /></td>
              {!readOnlySample && <td><button type="button" className={styles.targetConfigButton}
                onClick={() => setOverlay({ kind: 'budget', type: input.kind, energyUnitId: units[index].energyUnitId, scopeName: input.scope })}>
                {row.target === null ? '配置目标' : '调整目标'}
              </button></td>}
            </tr>;
          })}</tbody>
        </table></div>
        {!energyBudget && <details className={styles.chartContext}>
          <summary>查看单元估算依据</summary>
          <p>用电统一采用购电因子。来源不明的热力和企业级过程、逸散排放不计入单元估算。</p>
          <ul>{unitInputs.map((input, index) => input.kind === 'carbon' && <li key={units[index].energyUnitId}>
            <strong>{input.scope}</strong> {input.monthly?.source ?? input.unavailable}
            {input.monthly?.omissions.length ? ' ' + input.monthly.omissions.join(' ') : ''}
          </li>)}</ul>
        </details>}
      </div>}
    </section>
    <AnalysisAssistant pageFilters={{ year: appliedYear, period: 'year', month: 1 }} onApplyHistoryFilters={({ year }, kind) => {
      if (kind !== 'energy' && kind !== 'carbon') return;
      if (readOnlySample && year !== carbonBudgetDemoYear) return;
      setYear(year);
      setBudgetType(kind);
      refresh(year);
    }} context={{ budget: { current: enterprise, units: energyBudget ? unitInputs : [] }, organization: normalSample || readOnlySample ? DEMO_ORGANIZATION_NAME + '（预算演示）' : DEMO_ORGANIZATION_NAME, period: appliedYear + '年度',
      alternateBudget: () => budgetType === 'energy'
        ? { current: assistantPair.carbon, units: [] }
        : { current: assistantPair.energy, units: listEnergyUnits(appliedYear)
          .filter((unit) => unit.parentEnergyUnitId === null)
          .map((unit) => buildBudgetInput('energy', appliedYear, unit.energyUnitName, unit.energyUnitId, asOf)) },
    }} notify={notify} />
    {overlay?.kind === 'budget' && <BudgetDialog year={appliedYear} type={overlay.type} energyUnitId={overlay.energyUnitId}
      scopeName={overlay.scopeName} demo={normalSample} onClose={() => setOverlay(null)}
      onSaved={() => { setOverlay(null); notify('目标配置已保存'); }} />}
  </Page>;
}

function budgetScopeChanged(saved: ReturnType<typeof carbonBudgetScopeOptions>['defaultScope'], applicable: typeof saved) {
  return Boolean(saved && (!applicable || saved.boundary !== applicable.boundary || saved.sourceIds.length !== applicable.sourceIds.length
    || saved.sourceIds.some(id => !applicable.sourceIds.includes(id))));
}

function BudgetDialog({ year, type, energyUnitId, scopeName, demo, onClose, onSaved }: { year: number; type: BudgetType; energyUnitId: string | null; scopeName: string; demo: boolean; onClose: () => void; onSaved: () => void }) {
  const current = getBudgetTarget(type, year, energyUnitId, demo);
  const initialTarget = current?.targetValue ?? (type === 'carbon' ? '' : 0);
  const [target, setTarget] = useState(String(initialTarget));
  const [monthlyTargets, setMonthlyTargets] = useState<(number | null)[]>(() => Array.from({ length: 12 }, (_, index) => current?.monthlyTargetValues?.[index] ?? null));
  const [description, setDescription] = useState('');
  const scopes = type === 'carbon' ? carbonBudgetScopeOptions(year, energyUnitId, demo) : undefined;
  const savedScope = current?.carbonScope;
  const defaultScope = scopes?.defaultScope;
  const scopeChanged = budgetScopeChanged(current?.carbonManagementScope, defaultScope);
  const [coverageMode, setCoverageMode] = useState(savedScope ? 'saved' : !current && defaultScope ? 'default' : 'custom');
  const [coverageIds, setCoverageIds] = useState(savedScope?.sourceIds ?? []);
  const carbonScope = coverageMode === 'saved' ? savedScope : coverageMode === 'default' ? defaultScope
    : coverageIds.length ? { boundary: energyUnitId ? '用能单元边界' : '企业法人边界', sourceIds: coverageIds } : undefined;
  const priorYearReference = scopes?.priorYearReference(carbonScope?.sourceIds);
  const validTarget = target.trim() !== '' && Number.isFinite(Number(target)) && Number(target) >= 0;
  const validCoverage = !scopes || Boolean(carbonScope);
  const fillMonthlyTargets = () => setMonthlyTargets(Array.from({ length: 12 }, () => Number(target) / 12));
  const save = () => {
    if (!validTarget || !validCoverage) return;
    saveBudgetTarget({
      budgetTargetId: current?.budgetTargetId ?? `bt-${type}-${year}`,
      budgetType: type,
      organizationId: DEMO_ORGANIZATION_ID,
      energyUnitId,
      year,
      targetValue: Number(target),
      ...(scopes && { carbonScope, carbonManagementScope: coverageMode === 'saved' ? current?.carbonManagementScope : defaultScope }),
      monthlyTargetValues: monthlyTargets.some(value => value !== null) ? monthlyTargets : undefined,
      warningThreshold: 0.95,
      targetUnit: type === 'energy' ? 'tce' : 'tCO₂e',
      description: type === 'energy' ? '年度能源消费预算' : '年度碳排放预算',
      version: current?.version ?? 1,
      versionState: '生效',
      forecastMethod: current?.forecastMethod ?? 'recentAverage',
      adjustmentReason: description,
    }, demo);
    onSaved();
  };
  return <Modal
    title={`${scopeName}｜目标预算配置`}
    width={860}
    onClose={onClose}
    footer={<><Button onClick={onClose}>取消</Button><Button primary disabled={!validTarget || !validCoverage} onClick={save}>保存配置</Button></>}
  >
    <div className={styles.budgetTargetForm}>
      <div className={styles.budgetAnnualTargetFields}>
        <Field label="年度目标" required><input aria-label="年度目标" type="number" min="0" value={target} onInput={(event) => setTarget(event.currentTarget.value)} onChange={(event) => setTarget(event.target.value)} /></Field>
        <Field label="单位"><input aria-label="目标单位" className={styles.budgetReadonlyInput} value={type === 'energy' ? 'tce' : 'tCO₂e'} readOnly /></Field>
        <Field label="目标年度"><YearInput aria-label="目标年度" value={String(year)} disabled /></Field>
      </div>
      {scopes && <div>
        <Field label="碳预算覆盖范围"><select aria-label="碳预算覆盖范围" value={coverageMode} onChange={event => {
          if (event.target.value === 'custom' && carbonScope) setCoverageIds([...carbonScope.sourceIds]);
          setCoverageMode(event.target.value);
        }}>
          {savedScope && <option value="saved">沿用已保存范围</option>}
          {defaultScope && <option value="default">采用管理对象适用范围</option>}
          <option value="custom">{!savedScope && current ? '核对排放来源' : '自定义排放来源'}</option>
        </select></Field>
        {scopeChanged && <p className={styles.budgetTargetNote}>管理范围与已保存范围不同。请评估影响后选择是否采用当前管理范围。</p>}
        {!carbonScope && <p className={styles.budgetTargetNote}>请核对并选择这笔预算包含的排放来源，再保存目标。</p>}
        {carbonScope && coverageMode !== 'custom' && <p className={styles.budgetTargetNote}>预算包含 {carbonScope.sourceIds.map(id => scopes.options.find(option => option.id === id)?.name ?? id).join('、')}。</p>}
        {priorYearReference !== undefined && <p className={styles.budgetTargetNote}>{year - 1} 年所选范围的已确认排放量参考为 {budgetAmount(priorYearReference)} tCO₂e。</p>}
        {coverageMode === 'custom' && <fieldset><legend>排放来源</legend>{[...scopes.options,
          ...coverageIds.filter(id => !scopes.options.some(option => option.id === id)).map(id => ({ id, name: id }))].map(({id, name}) =>
          <label key={id} style={{display:'inline-flex', gap:6, marginRight:16}}><input type="checkbox" checked={coverageIds.includes(id)}
            onChange={event => setCoverageIds(ids => event.target.checked ? [...ids,id] : ids.filter(value => value !== id))}/>{name}</label>)}</fieldset>}
      </div>}
      <section className={styles.monthlyBudgetPanel}><div className={styles.monthlyBudgetHead}><strong>▼ 配置月度目标（可选）</strong></div><div className={styles.monthlyBudgetIntro}><span>填写全年分月目标后可判断同期预算执行情况。留空表示尚未配置。</span><button type="button" className={styles.monthlyFillButton} onClick={fillMonthlyTargets}>按年度目标填充</button></div><div className={styles.monthlyBudgetGrid}>{monthlyTargets.map((value, index) => <Field key={months[index]} label={months[index]}><input aria-label={`${months[index]}目标`} type="number" min="0" value={value ?? ''} onChange={(event) => setMonthlyTargets((values) => values.map((item, itemIndex) => itemIndex === index ? (event.target.value === '' ? null : Number(event.target.value)) : item))} /></Field>)}</div></section>
      <div className={styles.budgetTargetNote}>年度目标用于年度结果判断；月度趋势默认以年度目标绘制水平参考线，配置月度目标后将优先展示月度目标线。</div>
      <Field label="调整说明"><textarea aria-label="调整说明" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="填写预算制定或调整说明" /></Field>
    </div>
  </Modal>;
}

function CarbonAssetsPage() {
  const { toast, notify } = useFeedback();
  const [cycle, setCycle] = useState('2026年度');
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [version, setVersion] = useState(0);
  const assets = listCarbonAssets(cycle);
  const snapshot = latestCarbonSnapshot(Number(cycle.slice(0, 4)));
  const quota = assets.find((asset) => asset.assetType === '碳配额');
  const ccerAssets = assets.filter((asset) => asset.assetType === 'CCER');
  const quotaAvailable = quota?.eligibleAmount ?? 0;
  const ccerAvailable = ccerAssets.reduce((sum, asset) => sum + asset.eligibleAmount, 0);
  const availableForFulfilment = quotaAvailable + ccerAvailable;
  const currentNeed = snapshot?.totalEmission ?? 0;
  const currentSurplus = availableForFulfilment - currentNeed;
  const currentCoverageRate = currentNeed > 0 ? Math.min(100, availableForFulfilment / currentNeed * 100) : 0;
  const nextCycleCarryoverAssets = listNextCycleCarryoverAssets(assets, cycle);
  const expectedCarryover = nextCycleCarryoverAssets.length
    ? nextCycleCarryoverAssets.reduce((sum, asset) => sum + (asset.carryoverEligibleAmount ?? 0), 0)
    : Number.NaN;
  const productionMetric = listV11OperationMetrics().find((metric) => metric.year === Number(cycle.slice(0, 4)) && metric.scopeLevel === '企业' && metric.metricCode === 'product_output' && metric.productId === null);
  const derivedBaseProduction = productionMetric ? annualOperationValue(productionMetric) : 0;
  const derivedBaseUnitProductIntensity = derivedBaseProduction > 0 && snapshot ? currentNeed / derivedBaseProduction : Number.NaN;
  const baseProduction = derivedBaseProduction;
  const baseUnitProductIntensity = derivedBaseUnitProductIntensity;
  const baseIndustryBalance = Number.NaN; // No verified industry/year reference configured for the demo organization.

  const [manualIndustryBalance, setManualIndustryBalance] = useState<number | null>(null);
  const effectiveIndustryBalance = manualIndustryBalance ?? baseIndustryBalance;
  const industryAllocationRule = getIndustryAllocationRule()!;
  const assetTypeAttribute = (type: CarbonAssetType) => type === '碳配额' ? '可履约' : type === 'CCER' ? '可抵销' : '暂不可用';
  const [assetTypeFilter, setAssetTypeFilter] = useState<'全部' | CarbonAssetType>('全部');
  const visibleAssets = assetTypeFilter === '全部' ? assets : assets.filter((asset) => asset.assetType === assetTypeFilter);
  const assetTypeStats = (['碳配额', 'CCER', '绿证折算减排量'] as CarbonAssetType[]).map((type) => {
    const rows = assets.filter((asset) => asset.assetType === type);
    return { type, total: rows.reduce((sum, asset) => sum + asset.totalAmount, 0), available: rows.reduce((sum, asset) => sum + asset.eligibleAmount, 0), used: rows.reduce((sum, asset) => sum + asset.usedAmount, 0), count: rows.length };
  });
  const coverageScale = Math.max(currentNeed, availableForFulfilment, 1);
  const demandPosition = Math.min(100, currentNeed / coverageScale * 100);
  const gapWidth = Math.min(100, Math.max(0, currentNeed - availableForFulfilment) / coverageScale * 100);
  const gapPosition = Math.min(100, availableForFulfilment / coverageScale * 100 + gapWidth / 2);
  void version;
  return <Page toast={toast}>
    <section className={`${styles.card} ${styles.filters}`}><Field label="履约周期"><YearInput aria-label="履约年度" value={cycle.replace(/年度$/, '')} onChange={(year) => { setCycle(`${year}年度`); setAssetTypeFilter('全部'); }} /></Field><div className={styles.filterSpacer} /><Button primary onClick={() => notify(`已刷新 ${cycle} 履约视图`)}>查询</Button><Button onClick={() => { setCycle('2026年度'); setAssetTypeFilter('全部'); notify('已重置履约视图'); }}>重置</Button></section>
    <section className={styles.referenceTwoCol}><section className={`${styles.card} ${styles.referenceSection}`}><div className={styles.referenceSectionHead}><h2>当前年度履约覆盖情况</h2><span className={`${styles.coverageStatus} ${currentSurplus >= 0 ? styles.coverageStatusOk : styles.coverageStatusAttention}`}>{cycle} · {currentSurplus >= 0 ? '履约状态：充足' : '履约状态：需关注'}</span></div><div className={styles.coverageMetrics}><div><small>预计履约需求</small><strong className={styles.blueText}>{format(currentNeed)} <em>tCO₂</em></strong></div><div><small>已确认可用资产</small><strong>{format(availableForFulfilment)} <em>tCO₂</em></strong></div><div><small>履约覆盖率</small><strong className={currentSurplus >= 0 ? styles.greenText : styles.redText}>{currentCoverageRate.toFixed(1)}%</strong></div><div><small>{currentSurplus >= 0 ? '预计结余' : '预计缺口'}</small><strong className={currentSurplus >= 0 ? styles.greenText : styles.redText}>{format(Math.abs(currentSurplus))} <em>tCO₂</em></strong></div></div><div className={styles.referenceCoverageFigure}><div className={styles.referenceCoverageBar}><i className={styles.coverageQuota} style={{ width: `${Math.min(100, quotaAvailable / coverageScale * 100)}%` }} /><i className={styles.coverageCcer} style={{ width: `${Math.min(100, ccerAvailable / coverageScale * 100)}%` }} />{gapWidth > 0 && <span className={styles.coverageGapLabel} style={{ left: `${gapPosition}%` }}>待补足 {format(Math.abs(currentSurplus))} tCO₂</span>}{gapWidth > 0 && <i className={styles.coverageGap} style={{ width: `${gapWidth}%` }} />}<i className={styles.coverageDemandMarker} style={{ left: `${demandPosition}%` }} /></div><div className={styles.referenceBarScale}><span>0</span><span className={styles.coverageDemandLabel} style={{ left: `${demandPosition}%` }}><strong>{format(currentNeed)} <em>tCO₂</em></strong></span></div></div><div className={styles.referenceLegend}><span><i className={styles.coverageQuota} />碳配额覆盖 {format(quotaAvailable)} tCO₂</span><span><i className={styles.coverageCcer} />CCER等抵销 {format(ccerAvailable)} tCO₂</span><span><i className={styles.coverageGap} />待补足 {format(Math.max(0, currentNeed - availableForFulfilment))} tCO₂</span></div></section><section className={`${styles.card} ${styles.referenceSection}`}><div className={styles.referenceSectionHead}><h2>履约状态提示</h2><button type="button" className={styles.link} onClick={() => setOverlay({ kind: 'rules' })}>查看规则说明</button></div><div className={styles.ruleList}><div className={styles.ruleItem}><span className={currentSurplus >= 0 ? styles.ruleBadgeOk : styles.ruleBadgeDanger}>{currentSurplus >= 0 ? '✓' : '!'}</span><span>当前周期{currentSurplus >= 0 ? '履约覆盖充足' : '履约需关注'}，已确认可用资产覆盖预计需求的 <strong>{currentCoverageRate.toFixed(1)}%</strong>。</span></div><div className={styles.ruleItem}><span className={currentSurplus >= 0 ? styles.ruleBadgeOk : styles.ruleBadgeWarn}>◷</span><span>预计{currentSurplus >= 0 ? '结余' : '缺口'} <strong>{format(Math.abs(currentSurplus))} tCO₂</strong>；待核验、过期或暂不可履约资产不计入当前覆盖。</span></div></div></section></section>
    <section className={`${styles.card} ${styles.referenceSection} ${styles.referenceAssets}`}><div className={styles.referenceSectionHead}><h2>履约资产构成</h2><span>点击资产类型查看台账明细</span></div><div className={styles.referenceAssetGrid}>{assetTypeStats.map((row) => <button type="button" key={row.type} className={styles.referenceAssetCard} onClick={() => { setAssetTypeFilter(row.type); document.querySelector(`.${styles.assetLedger}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}><div className={styles.referenceAssetTop}><div><b>{row.type}</b><strong>{format(row.total)} <em>tCO₂</em></strong></div></div><div className={styles.referenceAssetMeta}><span>已使用 <b>{format(row.used)}</b></span><span>当前可用 <b>{format(row.available)}</b></span><span>{row.type === '绿证折算减排量' ? '计入履约' : '可结转/可用'} <b>{format(row.available)}</b></span></div></button>)}</div></section>
    <section className={`${styles.card} ${styles.tableCard} ${styles.assetLedger}`}><div className={styles.panelHead}><div><h2>碳资产台账</h2><p className={styles.panelHint}>{assetTypeFilter === '全部' ? `2026年度资产明细：履约属性反映资产可用范围。` : `当前筛选：${assetTypeFilter}`}</p></div><Button primary onClick={() => setOverlay({ kind: 'asset' })}>录入碳资产</Button></div><div className={styles.tableWrap}><table className={styles.assetTable}><thead><tr><th>资产类型</th><th>履约周期</th><th>来源</th><th>取得量(tCO₂)</th><th>已使用</th><th>当前可用</th><th>履约属性</th><th>操作</th></tr></thead><tbody>{visibleAssets.map((asset) => <tr key={asset.carbonAssetId}><td>{asset.assetType}</td><td>{asset.complianceCycle}</td><td>{asset.assetSource}</td><td>{format(asset.totalAmount)}</td><td>{format(asset.usedAmount)}</td><td>{format(asset.eligibleAmount)}</td><td><Status value={assetTypeAttribute(asset.assetType)} /></td><td><div className={styles.assetActions}><button type="button" className={styles.link} onClick={() => asset.voucherNumber ? setOverlay({ kind: 'assetDetail', asset }) : setOverlay({ kind: 'asset', asset })}>{asset.voucherNumber ? '查看凭证' : '上传凭证'}</button><button type="button" className={styles.link} onClick={() => setOverlay({ kind: 'asset', asset })}>编辑</button><button type="button" className={`${styles.link} ${styles.redText}`} onClick={() => setOverlay({ kind: 'assetDelete', asset })}>删除</button></div></td></tr>)}</tbody></table></div></section>
    <NextCycleForecastModule cycle={cycle} baseProduction={baseProduction} baseIntensity={baseUnitProductIntensity} baseBalance={effectiveIndustryBalance} carryover={expectedCarryover} rule={industryAllocationRule} onAdjustIndustryBalance={() => setOverlay({ kind: 'quotaRules' })} />
    {overlay?.kind === 'asset' && <AssetDialog defaultCycle={cycle} asset={overlay.asset} onClose={() => setOverlay(null)} onSaved={() => { setOverlay(null); setVersion((value) => value + 1); notify('碳资产已保存'); }} />}
    {overlay?.kind === 'assetDelete' && <Modal title="删除碳资产" variant="delete" width={460} onClose={() => setOverlay(null)} footer={<><Button onClick={() => setOverlay(null)}>取消</Button><Button danger disabled={overlay.asset.usedAmount > 0 || overlay.asset.lockedAmount > 0} onClick={() => {
      const result = deleteCarbonAsset(overlay.asset.carbonAssetId);
      if (!result.ok) return setOverlay({ ...overlay, error: result.error });
      setOverlay(null);
      setVersion((value) => value + 1);
      notify('碳资产已删除');
    }}>确认删除</Button></>}>
      <p>确认删除“{overlay.asset.assetType}”吗？删除后不可恢复。</p>
      {(overlay.asset.usedAmount > 0 || overlay.asset.lockedAmount > 0) && <p className={styles.redText}>该资产有已使用或已冻结的数量，不能删除。</p>}
      {overlay.error && <p className={styles.error}>{overlay.error}</p>}
    </Modal>}
    {overlay?.kind === 'assetDetail' && <AssetDrawer asset={overlay.asset} onClose={() => setOverlay(null)} onReplace={() => setOverlay({ kind: 'asset', asset: overlay.asset })} />}
    {overlay?.kind === 'quotaRules' && <CarbonQuotaParametersDialog baseIndustryBalance={effectiveIndustryBalance} onClose={() => setOverlay(null)} onSave={(value) => { setManualIndustryBalance(value); setOverlay(null); notify('行业参考基准已应用于本次测算'); }} />}
    {overlay?.kind === 'carryoverDetail' && <Modal title="下一周期可用履约资产构成" width={620} onClose={() => setOverlay(null)} footer={<Button primary onClick={() => setOverlay(null)}>关闭</Button>}><div className={styles.tableWrap}><table className={styles.assetTable}><thead><tr><th>资产类型</th><th>来源</th><th>履约状态</th><th>可结转量(tCO₂)</th></tr></thead><tbody>{overlay.assets.length ? overlay.assets.map((asset) => <tr key={asset.carbonAssetId}><td>{asset.assetType}</td><td>{asset.assetSource}</td><td>{asset.assetState}</td><td>{format(asset.carryoverEligibleAmount ?? 0)}</td></tr>) : <tr><td colSpan={4}>暂无符合条件的下一周期可结转资产</td></tr>}</tbody></table></div></Modal>}
    {overlay?.kind === 'rules' && <Modal title="当前履约状态规则说明" width={600} onClose={() => setOverlay(null)} footer={<Button primary onClick={() => setOverlay(null)}>知道了</Button>}><div className={styles.referenceRuleModal}>
      <p><strong>当前履约状态规则</strong></p><p><strong>规则1｜当前履约覆盖：</strong>碳配额与符合规则的CCER等已确认可用资产之和，大于等于预计履约需求时，判断为“充足”；否则按差额形成预计缺口。</p><p><strong>规则2｜资产有效性：</strong>待核验、过期或暂不可履约的资产不计入当前履约覆盖量。</p><p><strong>规则3｜覆盖率与缺口：</strong>履约覆盖率 = 已确认可用资产 ÷ 预计履约需求；预计缺口 = 预计履约需求 − 已确认可用资产。</p></div></Modal>}
  </Page>;
}

function ForecastBasisDialog({
  cycle,
  baseProduction,
  baseIntensity,
  baseBalance,
  carryover,
  rule,
  onClose,
}: {
  cycle: string;
  baseProduction: number;
  baseIntensity: number;
  baseBalance: number;
  carryover: number;
  rule: IndustryAllocationRule;
  onClose: () => void;
}) {
  const isFormalRule = rule.ruleType === 'formal' && rule.referenceYear === Number(cycle.slice(0, 4)) + 1;
  const adjustmentLabel = isFormalRule ? '配额调整系数' : '情景调整系数';
  const modelNote = isFormalRule
    ? '本模块用于下一履约周期准备分析。测算结果基于适用行业规则及情景假设，不代表主管部门最终核定配额。'
    : '当前企业未匹配有效行业配额规则，本结果基于通用工业强度情景模型，仅用于内部履约准备，不代表主管部门最终核定配额。';
  return <Modal title="下一周期测算依据" width={720} onClose={onClose} footer={<Button primary onClick={onClose}>知道了</Button>}>
    <div className={`${styles.referenceRuleModal} ${styles.forecastBasisDialog}`}>
      <p><strong>企业基础数据</strong></p>
      <div className={styles.sourceCard}><span>基期产量</span><strong>{format(baseProduction)} t</strong><span>来源</span><span>运营数据 · {cycle}主产品产量</span><span>基期单位产品排放强度</span><strong>{format(baseIntensity, 4)} tCO₂/t</strong><span>来源</span><span>碳排放核算结果 ÷ 基期产品产量</span></div>
      <p><strong>政策规则参数</strong></p>
      <div className={styles.sourceCard}><span>适用范围</span><span>{rule.applicableIndustry}</span><span>配额规则</span><span>{rule.ruleVersion} · {isFormalRule ? '正式规则' : '管理估算'}</span><span>行业参考基准强度</span><strong>{format(baseBalance, 4)} tCO₂/t</strong><span>参数状态</span><span>{isFormalRule ? '行业规则参数' : '情景参考值 · 非正式核定'}</span><span>X计算公式</span><span>{rule.deviationRule}</span><span>{adjustmentLabel}计算规则</span><span>{rule.coefficientRule}</span></div>
      <p><strong>碳资产数据</strong></p>
      <div className={styles.sourceCard}><span>预计可结转资产（结算后）</span><strong>{format(carryover)} tCO₂</strong><span>来源</span><span>上一履约周期结算后已确认的可结转量；未确认时不计入</span><span>用户可调整项</span><span>预计产量变化、单位产品排放强度变化</span></div>
      <p className={styles.ruleModalNote}>{modelNote}</p>
    </div>
  </Modal>;
}

function NextCycleForecastModule({
  cycle,
  baseProduction,
  baseIntensity,
  baseBalance,
  carryover,
  rule,
  onAdjustIndustryBalance,
}: {
  cycle: string;
  baseProduction: number;
  baseIntensity: number;
  baseBalance: number;
  carryover: number;
  rule: IndustryAllocationRule;
  onAdjustIndustryBalance: () => void;
}) {
  const isFormalRule = rule.ruleType === 'formal';
  const quotaLabel = isFormalRule ? '预计配额' : '预计可取得配额';
  const adjustmentLabel = isFormalRule ? '配额调整系数' : '情景调整系数';
  const ruleBasisLabel = isFormalRule ? rule.ruleVersion : '尚未匹配本周期适用行业及边界的配额规则';
  const [productionChange, setProductionChange] = useState(0.1);
  const [intensityChange, setIntensityChange] = useState(-0.02);
  const [draftProductionChange, setDraftProductionChange] = useState(0.1);
  const [draftIntensityChange, setDraftIntensityChange] = useState(-0.02);
  const [productionCustom, setProductionCustom] = useState(false);
  const [intensityCustom, setIntensityCustom] = useState(false);
  const [showProcess, setShowProcess] = useState(true);
  const [hasCalculated, setHasCalculated] = useState(false);
  const result = calculateCarbonForecast({ baseProduction, baseUnitProductIntensity: baseIntensity, baseIndustryBalance: baseBalance, carryoverAssets: carryover, industryAllocationRule: rule, forecastYear: Number(cycle.slice(0, 4)) + 1, scenario: { productionChange, productIntensityChange: intensityChange, industryBalanceChange: 0 } });
  const calculationFeedback = result.expectedEmission === null
    ? '基期数据或情景参数不完整，暂无法测算预计排放，请核对后重试。'
    : `预计排放已测算：${format(result.expectedEmission)} tCO₂。${result.balance === null ? '配额规则或数据待完善，暂不能测算履约余量与缺口。' : '履约余量与缺口已同步更新。'}`;
  const hasPendingChanges = draftProductionChange !== productionChange || draftIntensityChange !== intensityChange;
  const runScenario = () => {
    setProductionChange(draftProductionChange);
    setIntensityChange(draftIntensityChange);
    setHasCalculated(true);
  };
  const marginRate = result.expectedEmission !== null && result.expectedEmission > 0 && result.balance !== null ? result.balance / result.expectedEmission : 0;
  const marginRatePercent = marginRate * 100;
  const isShortfall = result.balance !== null && result.balance < 0;
  const isLowMargin = result.balance !== null && !isShortfall && marginRate < 0.03;
  const risk = result.balance === null ? '规则或数据待完善' : isShortfall ? '需关注' : isLowMargin ? '低余量' : '余量正常';
  const coefficientBasis = result.intensityDeviation === null
    ? '无法计算'
    : result.intensityDeviation >= 0.2
      ? 'X≥20%时取+3%'
      : result.intensityDeviation <= -0.2
        ? 'X≤−20%时取−3%'
        : 'α取X的15%';
  const summary = result.balance === null
    ? '缺少适用的配额规则或基准数据，暂不判断履约余量与缺口。可独立核对预计排放，补齐依据后再测算资产覆盖。'
    : isShortfall
    ? `当前情景下预计存在履约缺口，建议提前准备补充履约资产。`
    : isLowMargin
      ? `预计不会形成履约缺口，但安全余量较低。若实际排放较当前预测增加约${(marginRate * 100).toFixed(1)}%以上，可能出现履约缺口。`
    : `${quotaLabel}与可结转资产可以覆盖下一履约周期预计排放，当前情景下履约保障度较好。`;
  return <section className={styles.forecastV2}>
    <div className={styles.forecastV2Head}><div><h2>下一履约周期情景测算 <span className={styles.planTag}>{Number(cycle.slice(0, 4)) + 1}年度</span></h2></div></div>
    <div className={styles.forecastBasis}><div><span>基期</span><strong>{cycle}实际数据</strong></div><div><span>适用范围</span><strong>{rule.applicableIndustry}</strong></div><div><span>配额规则</span><strong>{ruleBasisLabel}</strong></div><div><span>行业基准参数</span><span><strong className={styles.warningText}>{isFormalRule ? `${format(baseBalance, 4)} tCO₂/t · 情景参考值` : '参考基准待配置'}</strong> {isFormalRule && <button type="button" className={styles.link} onClick={onAdjustIndustryBalance}>调整参考值</button>}</span></div></div>
    <div className={styles.forecastV2Grid}>
      <div className={styles.scenarioV2}>
        <h3>情景设置</h3>
        <div className={styles.scenarioV2Controls}>
          <div className={styles.scenarioControlV2}>
            <label>预计产量变化</label>
            <select value={productionCustom ? 'custom' : String(draftProductionChange)} onChange={(event) => { if (event.target.value === 'custom') { setProductionCustom(true); return; } setProductionCustom(false); setDraftProductionChange(Number(event.target.value)); }}>
              <option value={-0.1}>-10%</option><option value={0}>0%</option><option value={0.05}>+5%</option><option value={0.1}>+10%</option><option value={0.15}>+15%</option><option value="custom">自定义</option>
            </select>
            {productionCustom && <div className={styles.customScenarioInput}><input type="number" value={draftProductionChange * 100} min={-100} max={100} step={0.1} onChange={(event) => setDraftProductionChange(Number(event.target.value) / 100)} /><span>%</span></div>}
            <div>基期 {format(baseProduction)} t → 预计 <strong>{format(baseProduction * (1 + draftProductionChange))} t</strong></div>
          </div>
          <div className={styles.scenarioControlV2}>
            <label>单位产品排放强度变化</label>
            <select value={intensityCustom ? 'custom' : String(draftIntensityChange)} onChange={(event) => { if (event.target.value === 'custom') { setIntensityCustom(true); return; } setIntensityCustom(false); setDraftIntensityChange(Number(event.target.value)); }}>
              <option value={-0.1}>-10%</option><option value={-0.05}>-5%</option><option value={-0.02}>-2%</option><option value={0}>0%</option><option value={0.05}>+5%</option><option value="custom">自定义</option>
            </select>
            {intensityCustom && <div className={styles.customScenarioInput}><input type="number" value={draftIntensityChange * 100} min={-100} max={100} step={0.1} onChange={(event) => setDraftIntensityChange(Number(event.target.value) / 100)} /><span>%</span></div>}
            <div>基期 {format(baseIntensity, 4)} tCO₂/t → 预计 <strong>{format(baseIntensity * (1 + draftIntensityChange), 4)} tCO₂/t</strong></div>
          </div>
        </div>
        <div className={styles.scenarioHelper} role="status">{hasPendingChanges ? '情景参数已修改，点击“开始测算”更新右侧结果。' : hasCalculated ? calculationFeedback : '调整情景参数后，点击“开始测算”更新右侧结果；支持下拉预设或自定义百分比。'}</div>
        <div className={styles.scenarioV2Actions}>
          <button type="button" className={styles.primaryButtonV2} onClick={runScenario}>开始测算</button>
          <button type="button" className={styles.outlineButton} onClick={() => { setDraftProductionChange(0.1); setDraftIntensityChange(-0.02); setProductionChange(0.1); setIntensityChange(-0.02); setProductionCustom(false); setIntensityCustom(false); setHasCalculated(false); }}>恢复默认情景</button>
        </div>
      </div>
      <div className={`${styles.forecastResultV2} ${isShortfall ? styles.resultNegative : ''}`}><div className={styles.resultV2Top}><div><span>预计履约{isShortfall ? '缺口' : '余量'}</span><strong>{result.balance === null ? '—' : isShortfall ? format(Math.abs(result.balance)) : `+${format(result.balance)}`} <em>tCO₂</em></strong><small>余量率 {result.balance === null ? '—' : `${marginRatePercent.toFixed(2)}%`}{isLowMargin ? ' · 低于3%，安全余量偏低' : ''}</small></div><span className={`${styles.riskChipV2} ${isShortfall ? styles.riskWarnV2 : isLowMargin ? styles.riskLowV2 : styles.riskOkV2}`}>{risk}</span></div><div className={styles.balanceEquationV2}><div><span>{quotaLabel}</span><strong>{format(result.expectedQuota)}</strong></div><i>＋</i><div><span>预计可结转资产（结算后）</span><strong>{format(result.expectedCarryover)}</strong></div><i>−</i><div><span>预计排放</span><strong>{format(result.expectedEmission)}</strong></div><i>＝</i><div className={styles.equationResultV2}><span>预计{isShortfall ? '缺口' : '余量'}</span><strong>{format(Math.abs(result.balance ?? Number.NaN))}</strong></div></div><div className={styles.resultSummaryV2}><strong>当前判断：</strong>{summary}</div><div className={styles.actionTipV2}>建议持续关注产量及排放强度变化；若经营计划上调，提前准备补充履约资产。</div><div className={styles.resultLinksV2}><button type="button" className={styles.textActionV2} onClick={() => setShowProcess((value) => !value)}>{showProcess ? '收起测算过程' : '查看测算过程'}</button></div></div>
    </div>
    {showProcess && <div className={styles.calcDetailsV2}><p>① 预计排放：{format(result.expectedProduction)} t × {format(result.expectedUnitProductIntensity, 4)} tCO₂/t = {format(result.expectedEmission)} tCO₂</p>{!isFormalRule ? <p>② 未匹配有效行业及周期规则，配额、余量和缺口暂不计算。</p> : <><p>② 行业规则判断：企业预计强度 {format(result.expectedUnitProductIntensity, 4)} vs 行业参考基准 {format(result.expectedIndustryBalance, 4)} → X = {result.intensityDeviation !== null ? `${result.intensityDeviation >= 0 ? '+' : ''}${(result.intensityDeviation * 100).toFixed(2)}%` : '—'}</p><p>③ {adjustmentLabel}：α = {result.quotaAdjustmentCoefficient !== null ? `${result.quotaAdjustmentCoefficient >= 0 ? '+' : ''}${(result.quotaAdjustmentCoefficient * 100).toFixed(2)}%` : '—'}（{coefficientBasis}）</p><p>④ {quotaLabel} A：预计排放 ×（1 + α）= {format(result.expectedQuota)} tCO₂</p></>}</div>}
  </section>;
}

function CarbonQuotaParametersDialog({ baseIndustryBalance, onClose, onSave }: { baseIndustryBalance: number; onClose: () => void; onSave: (value: number) => void }) {
  const [industryBalance, setIndustryBalance] = useState(String(baseIndustryBalance));
  const [error, setError] = useState('');
  const save = () => {
    const value = Number(industryBalance);
    if (Number.isFinite(value) && value > 0) onSave(value);
    else setError('请输入大于0的有效参考值');
  };
  return <Modal title="调整行业参考基准" width={520} onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button onClick={() => onSave(baseIndustryBalance)}>恢复默认</Button><Button primary onClick={save}>应用测算</Button></>}>
    <div className={styles.referenceRuleModal}>
      {error && <p role="alert">{error}</p>}
      <p>当前值仅用于下一履约周期情景测算，不修改系统默认配置。</p>
      <Field label="行业参考基准（tCO₂/t）"><input type="number" min="0.0001" step="0.0001" value={industryBalance} onChange={(event) => setIndustryBalance(event.target.value)} /></Field>
      <p className={styles.forecastModelNote}>当前匹配模板参考值：{baseIndustryBalance} tCO₂/t；调整后将重新计算强度偏离度、配额调整系数和预计履约余量/缺口。</p>
    </div>
  </Modal>;
}
function AssetCoverage({ expectedEmission, quotaAvailable, ccer, gap }: { expectedEmission: number; quotaAvailable: number; ccer: number; gap: number }) {
  const covered = Math.min(expectedEmission, quotaAvailable + ccer);
  const max = Math.max(expectedEmission, quotaAvailable + ccer, 1);
  const quotaWidth = Math.min(100, quotaAvailable / max * 100);
  const ccerWidth = Math.min(100 - quotaWidth, ccer / max * 100);
  const gapWidth = Math.min(100, gap / max * 100);
  return <div className={styles.assetCoverage}>
    <div className={styles.coverageTrackWrap}><div className={styles.coverageTrack} aria-label="资产覆盖分析"><i className={styles.coverageQuota} style={{ width: `${quotaWidth}%` }} /><i className={styles.coverageCcer} style={{ width: `${ccerWidth}%` }} /><i className={styles.coverageGap} style={{ width: `${gapWidth}%` }} /></div><i className={styles.coverageDemandMarker} style={{ left: `${Math.min(100, expectedEmission / max * 100)}%` }}><b>{format(expectedEmission)}</b><span>预计需求</span></i></div>
    <div className={styles.coverageScale}><span>0</span><span>{format(max)} tCO₂</span></div>
    <div className={styles.coverageLegend}><span><i className={styles.coverageQuota} />可用配额 <b>{format(quotaAvailable)} tCO₂</b></span><span><i className={styles.coverageCcer} />可用CCER <b>{format(ccer)} tCO₂</b></span><span><i className={styles.coverageGap} />预计缺口 <b>{format(gap)} tCO₂</b></span></div>
    <p className={styles.coverageConclusion}>{gap > 0 ? `预计全年履约需求为 ${format(expectedEmission)} tCO₂，现有资产可覆盖 ${format(covered)} tCO₂，还需准备 ${format(gap)} tCO₂。` : `预计全年履约需求为 ${format(expectedEmission)} tCO₂，现有资产预计可全部覆盖。`}</p>
  </div>;
}

function AssetDialog({ asset, defaultCycle, onClose, onSaved }: { asset?: CarbonAsset; defaultCycle: string; onClose: () => void; onSaved: () => void }) {
  const [assetType, setAssetType] = useState<CarbonAssetType>(asset?.assetType ?? '碳配额');
  const [source, setSource] = useState(asset?.assetSource ?? '政府分配');
  const [assetYear, setAssetYear] = useState((asset?.complianceCycle ?? defaultCycle).replace(/年度$/, ''));
  const [amount, setAmount] = useState(String(asset?.totalAmount ?? ''));
  const [usedAmount, setUsedAmount] = useState(String(asset?.usedAmount ?? 0));
  const [remark, setRemark] = useState(asset?.remark ?? '');
  const [fileName, setFileName] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [fileSelected, setFileSelected] = useState(false);
  const [error, setError] = useState('');
  const selectFile = (file?: File) => {
    if (!file || !isEvidenceFile(file)) return;
    setFileName(file.name);
    setPreviewUrl(file.type.startsWith('image/') ? URL.createObjectURL(file) : '');
    setFileSelected(true);
    setError('');
  };
  return <Modal title={asset ? '编辑碳资产' : '录入碳资产'} width={620} onClose={onClose} onSubmit={() => {
    if (!(Number(amount) > 0)) return setError('请输入有效的资产数量。');
    const used = Number(usedAmount);
    if (usedAmount.trim() === '' || !Number.isFinite(used) || used < 0) return setError('请输入有效的已使用量（不小于0）。');
    const locked = asset?.lockedAmount ?? 0;
    const eligible = assetType === '绿证折算减排量' ? 0 : Math.max(0, Number(amount) - used - locked);
    const result = saveCarbonAsset({ complianceCycle: `${assetYear}年度`, assetType, assetSource: source, totalAmount: Number(amount), eligibleAmount: eligible, carryoverEligibleAmount: asset?.carryoverEligibleAmount ?? 0, lockedAmount: locked, usedAmount: used, voucherNumber: fileName || asset?.voucherNumber || `MOCK-${Date.now()}`, voucherPreviewUrl: fileSelected ? (previewUrl || undefined) : asset?.voucherPreviewUrl, bookedAt: asset?.bookedAt ?? '2026-07-28', remark }, asset?.carbonAssetId);
    if (!result.ok) return setError(result.error);
    onSaved();
  }}><div className={styles.formGrid}><Field label="资产类型" required><select value={assetType} onChange={(event) => setAssetType(event.target.value as CarbonAssetType)}><option>碳配额</option><option>CCER</option><option>绿证折算减排量</option></select></Field><Field label="履约周期" required><YearInput aria-label="资产所属年度" value={assetYear} onChange={setAssetYear} /></Field><Field label="资产来源" required><select value={source} onChange={(event) => setSource(event.target.value)}><option>政府分配</option><option>市场购买</option><option>内部转化</option></select></Field><Field label="资产数量（tCO₂）" required><input aria-label="资产数量（tCO₂）" required type="number" min="0" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="请输入数量" /></Field><Field label="已使用量（tCO₂）" required><input aria-label="已使用量（tCO₂）" required type="number" min="0" max={Math.max(0, Number(amount) - (asset?.lockedAmount ?? 0))} step="any" value={usedAmount} onChange={(event) => setUsedAmount(event.target.value)} /><small>累计已确认使用量，保存后自动扣减可用量。</small></Field><div className={styles.full}><div className={styles.voucherUploadSection}><span className={styles.voucherUploadLabel}>凭证材料</span><label className={styles.voucherDropzone} htmlFor="carbon-asset-voucher-file" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); selectFile(event.dataTransfer.files[0]); }}><span className={styles.voucherUploadIcon}>↑</span><strong>点击或拖拽文件到此处上传</strong><small>仅支持图片或PDF，单个文件不超过20MB</small><span className={styles.voucherChooseButton}>选择文件</span><input id="carbon-asset-voucher-file" className={styles.voucherFileInput} type="file" accept={EVIDENCE_FILE_ACCEPT} onChange={(event) => selectFile(event.target.files?.[0])} /></label>{previewUrl && <img className={styles.voucherUploadPreview} src={previewUrl} alt="待保存凭证预览" />}{fileName && <p className={styles.voucherSelected}>已选择凭证</p>}{!fileName && asset?.voucherNumber && <p className={styles.voucherExisting}>已有凭证，可重新选择文件进行更换</p>}</div></div><div className={styles.full}><Field label="备注"><textarea value={remark} onChange={(event) => setRemark(event.target.value)} placeholder="填写资产来源或使用限制说明" /></Field></div>{error && <div className={`${styles.error} ${styles.full}`}>{error}</div>}</div></Modal>;
}

function AssetDrawer({ asset, onClose, onReplace }: { asset: CarbonAsset; onClose: () => void; onReplace: () => void }) {
  const hasFile = Boolean(asset.voucherPreviewUrl);
  return <Modal title={`${asset.assetType}｜已上传凭证`} width={720} onClose={onClose} footer={<><Button onClick={onClose}>关闭</Button><Button primary onClick={onReplace}>更换凭证</Button></>}><div className={styles.voucherPreviewBody}>{hasFile ? <div className={styles.voucherFilePanel}><div className={styles.voucherFileIcon}>FILE</div><div className={styles.voucherFileMeta}><strong>{asset.voucherNumber || '已上传凭证文件'}</strong><span>已上传文件，可在线查看或下载</span><div className={styles.voucherFileActions}><a href={asset.voucherPreviewUrl} target="_blank" rel="noreferrer">查看文件</a><a href={asset.voucherPreviewUrl} download={asset.voucherNumber || `${asset.assetType}-凭证`}>下载文件</a></div></div></div> : <div className={styles.voucherPreviewEmpty}><span>暂无已上传凭证</span><small>当前资产没有可查看或下载的凭证文件。</small></div>}</div></Modal>;
}

function DetailGrid({ values }: { values: [string, string][] }) {
  return <div className={styles.detailGrid}>{values.map(([label,value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>;
}

function formatSignedPercent(value: number) {
  const rounded = value.toFixed(2);
  return `${value > 0 ? '+' : ''}${rounded}%`;
}
