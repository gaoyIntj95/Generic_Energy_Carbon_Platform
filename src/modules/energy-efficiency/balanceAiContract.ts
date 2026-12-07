export interface BalanceIssue {
  objectId?: string;
  object: string;
  issue: string;
  evidence: string;
  action: string;
  status: string;
  codes?: string[];
  consumptionSignal?: { energyTypeName: string; month: number };
  efficiencyMetricNames?: string[];
}

interface Evidence {
  label: string;
  value: string;
  note?: string;
}

export interface BalancePeriod {
  year: number;
  grain: 'month' | 'year';
  month: number;
}

export interface BalanceSupplementInput {
  objectId: string;
  provider: string;
  source: string;
  eventPeriod?: string;
  correctsRequestId?: string;
}

export interface BalanceOperatingLog {
  object: string;
  period: string;
  rowCount: number;
  stoppedPoweredRows: number;
  excerpts: Array<{ location: string; text: string }>;
}

export interface BalanceSupplement extends BalanceSupplementInput {
  object: string;
  period: string;
  status: '待核实';
  operatingLog?: BalanceOperatingLog;
}

export interface BalanceAllocation {
  energyTypeId: string;
  name: string;
  unit: string;
  distributed: number;
  unallocated: number;
  unallocatedTce: number;
  overAllocated: number;
  overAllocatedTce: number;
  externalOutput: number;
  directExternalOutput?: number;
  externalInput?: number;
  conversionInput?: number;
  internalConversionOutput?: number;
  confirmedLoss: number;
  coverageMonths?: number[];
  sourceIds: string[];
}

export interface BalanceConsumption {
  energyTypeId: string;
  name: string;
  unit: string;
  sourceIds: string[];
  annual?: { amount: number; months: number[]; hasAnnualEntry: boolean };
  months: Array<{
    month: number;
    closed: boolean;
    physicalAmount: number | null;
    standardCoalAmount: number | null;
    deviation: number | null;
  }>;
}

export interface BalanceIntensity {
  metricId?: string;
  name: string;
  unit: string;
  denominatorName: string;
  denominatorSource?: string;
  productBased: boolean;
  sourceIds: string[];
  months: Array<{ month: number; energy: number; output: number; basisVersion?: string }>;
  annualBaseline?: { throughMonth: number; months: BalanceIntensity['months']; sourceIds: string[] };
}

export interface BalanceObjectFacts {
  id: string;
  name: string;
  parent: string;
  kind: string;
  evidence: Evidence[];
  gaps: string[];
  consumption: BalanceConsumption[];
  intensity?: BalanceIntensity;
  intensityMetrics?: BalanceIntensity[];
  benchmarks?: Array<{ id: string; name: string; unit: string; actual: number; target: number; direction: 'low' | 'high'; sourceLabel?: string; sourceIds: string[];
    annualCoverage?: { throughMonth: number; targetApplicable: boolean }; coverageLabel?: string }>;
  blockers?: Array<{ metricId: string; reason: string }>;
}

export interface BalanceFacts {
  period: BalancePeriod;
  periodState?: 'closed' | 'open' | 'future';
  annualThroughMonth?: number;
  analysisRules?: {
    allocationPercent?: number;
    reverseChange?: { outputDropPercent: number; energyRisePercent: number };
    opportunityMateriality?: { relativePercent: number; impactTce: number };
  };
  sourceDescription?: string;
  ruleVersion?: string;
  ruleCoverage?: { units: number; benchmark: number; intensityTrend: number };
  objects: BalanceObjectFacts[];
  allocations: Array<{ month: number; rows: BalanceAllocation[] }>;
  annualAllocations?: BalanceAllocation[];
}

export function balanceAllocationRows(facts: BalanceFacts) {
  if (facts.period.grain === 'year') return (facts.annualAllocations ?? []).filter(row =>
    row.coverageMonths?.length && row.coverageMonths.every(month => Number.isInteger(month) && month >= 1 && month <= 12));
  return facts.allocations.find(entry => entry.month === facts.period.month)?.rows ?? [];
}

export function isApplicableBenchmark(facts: BalanceFacts, benchmark: NonNullable<BalanceObjectFacts['benchmarks']>[number]) {
  if (facts.period.grain === 'month') return true;
  const coverage = benchmark.annualCoverage;
  return coverage?.targetApplicable === true && Number.isInteger(coverage.throughMonth)
    && coverage.throughMonth >= 1 && coverage.throughMonth <= 12;
}

export interface BalanceHighlight {
  objectId?: string;
  object: string;
  issue: string;
  summary: string;
  conclusion: string;
  evidence: string;
  limitation: string;
  action: string;
  decomposition?: BalanceDecomposition & { baseMonth: number; month: number };
  reportFindings?: BalanceReportFinding[];
  ruleEvidence?: string;
}

export interface BalanceDecomposition {
  scale: number;
  intensity: number;
  net: number;
}

export interface BalanceAnnualComparison {
  objectId: string;
  object: string;
  year: number;
  throughMonth: number;
  denominatorName: string;
  productBased: boolean;
  unit: string;
  current: { energy: number; output: number };
  previous: { energy: number; output: number };
  decomposition: BalanceDecomposition;
  sourceIds: string[];
}

export interface BalanceReportFinding {
  triggerBasis?: BalanceTheme['basis'];
  consumptionComparison?: { month: number; sampleCount: number; previous?: { month: number; amountChange: number; percentChange: number | null; unit: string } };
  kind?: 'annual-efficiency';
  findingId?: string;
  category?: 'benchmark' | 'intensity' | 'allocation' | 'consumption' | 'boundary';
  level?: 1 | 2 | 3 | 4;
  impact?: number;
  duration?: number;
  metrics?: Array<{ label: string; value: number | null; unit: string }>;
  bars?: { title: string; unit: string; rows: Array<{ label: string; value: number }> };
  affectedMonths?: number[];
  title: string;
  judgement: string;
  facts: string[];
  priority: 'first' | 'follow-up';
  owner: string;
  action: string;
  verification: string;
  limitation: string;
  method: string[];
  sourceIds: string[];
  decomposition?: BalanceHighlight['decomposition'];
  trend?: { title: string; unit: string; points: Array<{ month: number; value: number }>; focusMonth?: number };
  analysis?: string[];
  hypothesis?: string;
  opportunity?: { measure: string; condition: string; potential: string };
  businessSource?: string;
}

export interface BalanceDiagnosis {
  /** Present only on snapshots generated with independent theme selection. */
  analysis?: BalanceAnalysis;
  summary: string;
  highlights: BalanceHighlight[];
  primaryFindingId?: string;
  observations?: Array<{ objectId: string; object: string; finding: BalanceReportFinding }>;
  findingCount?: number;
  relationships: string[];
  recommendations: string[];
  limitations: string[];
  annualComparison?: BalanceAnnualComparison;
  review?: {
    status: 'checked' | 'insufficient';
    checks: string[];
    gaps: Array<{ label: string; action: string }>;
    readings?: {
      object: string;
      basis?: string;
      rows: Array<{ energy: string; unit: string; month?: number; basis?: string; amount: number; previous?: number }>;
    };
  };
  reportContext?: {
    coverage: string;
    boundaries: string[];
    dataState?: string;
    source?: string;
    ruleVersion?: string;
    referenceTrends?: Array<{ object: string; trend: NonNullable<BalanceReportFinding['trend']> }>;
  };
}

export interface BalanceTheme {
  id: string;
  kind: 'decomposition' | 'intensity' | 'benchmark' | 'allocation' | 'consumption';
  objectId: string;
  object: string;
  metricId: string;
  metric: string;
  unit: string;
  period: BalancePeriod;
  basis: 'previous-month' | 'prior-year' | 'annual-comparable' | 'target' | 'valid-month-average' | 'allocation' | 'recorded';
  periodLabel: string;
  boundary: string;
  primaryChart: 'bars' | 'trend' | 'metrics';
  sourceIds: string[];
  findingIds: string[];
  observationIds: string[];
  conclusion: string;
  explanation?: string;
  metrics: NonNullable<BalanceReportFinding['metrics']>;
  bars?: BalanceReportFinding['bars'];
  trend?: BalanceReportFinding['trend'];
  decomposition?: BalanceDecomposition;
  comparison?: { current: { energy: number; output: number }; previous: { energy: number; output: number } };
  energyChanges?: Array<{ energyId: string; name: string; unit: string; previous: number; current: number; standardCoalChange: number }>;
  comparableOutput?: Array<{ month: number; output: number; intensity: number; energy?: string; unit: string }>;
  check: string;
  limitation: string;
  opportunity?: { condition: string; measure: string; evaluation: string };
}

export interface BalanceAnalysis {
  primaryThemeId?: string;
  selectionReason: string;
  themes: BalanceTheme[];
  topicIds: string[];
  topicEvidenceThemeIds?: Record<string,string[]>;
  opportunityThemeIds: string[];
  optimizationOpportunities?: BalanceOptimizationOpportunity[];
  allocationReviewThemeIds?: string[];
}

export interface BalanceOptimizationOpportunity {
  themeId: string;
  evidenceThemeIds: string[];
  title: string;
  unit: string;
  presentation?: {
    productBased: boolean;
    focus?: string;
    metrics: Array<{ label: string; value: number | null; unit: string; assessChange?: boolean }>;
    // Kept for reading saved report revisions created before automatic matching was removed.
    references?: Array<{ month: number; output: number; outputUnit: string; outputGapPercent: number; intensity: number; currentIntensity: number; intensityChangePercent: number | null; unit: string; metric: string }>;
    referenceBasis?: 'nearest' | 'within-window';
  };
  status: '可比较评估' | '待补现场证据';
  owner: string;
  check: string;
  condition: string;
  measure: string;
  evaluation: string;
  targetScenario?: { amount: number; unit: string; output: number; outputUnit: string; periodLabel?: string };
}

export function balanceOpportunityQuestion(opportunity: BalanceOptimizationOpportunity) {
  return `请研判「${opportunity.title}」（${opportunity.unit}），需要哪些记录，满足什么条件后可以评估措施？`;
}

export function balanceFindingQuestion(object: string, finding: BalanceReportFinding) {
  return `${object}，${finding.title}如何核查？`;
}
