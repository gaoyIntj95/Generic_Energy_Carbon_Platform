export interface CostReading {
  cost: number | null;
  quantity: number | null;
  costState?: "reported" | "unreported" | "unknown" | "notApplicable";
  costRecordId?: string;
  quantityRecordIds?: string[];
}

export type CostPeriodStatus = 'closed' | 'open' | 'future';

export interface CostProduction {
  current: number;
  previous: number;
  unit: string;
  sourceIds: string[];
}

export interface CostMeasure {
  id: string;
  name: string;
  energy: string;
  source: string;
  period: string;
  stage: 'technical' | 'estimated' | 'realized';
  quantity?: number;
  gross?: number;
  implementationCost?: number;
  investment?: number;
  annualNet?: number;
  cycle?: string;
  impact?: string;
}

export interface CostReportEvidence {
  production?: { comparable: boolean; basis: string; output?: CostProduction };
  energyCosts?: Record<string, { avoidableUnitCost?: number; variableElectricityUnitCost?: number;
    peakShift?: { quantity: number; fromRate: number; toRate: number };
    demand?: { reduction: number; rate: number; unit: 'kW' | 'kVA' };
    capacity?: { reduction: number; rate: number; unit: 'kVA' } }>;
  measures?: CostMeasure[];
}

export interface CostSnapshot {
  coverageNote?: string;
  matchedMonths?: number[];
  recordedTotal?: number | null;
  period: string;
  baseline: string | null;
  scope: string;
  currentStatus?: CostPeriodStatus;
  baselineStatus?: CostPeriodStatus;
  rows: Array<{ name: string; unit: string; recordedCost?: number | null; current: CostReading; previous: CostReading | null }>;
  allocationGaps: string[];
  allocationIssues?: Array<{ energy: string; object: string; parent: string }>;
  production?: CostProduction;
  reportEvidence?: CostReportEvidence;
}

export interface CostDiagnosis {
  findings?: Array<{ id: string; group: 'quality' | 'impact' | 'driver' | 'opportunity'; text: string }>;
  status?: 'partial' | 'insufficient' | 'complete';
  analysisContext?: Pick<CostSnapshot, 'period' | 'scope' | 'currentStatus' | 'baselineStatus'>;
  summary: string;
  coverage: string;
  currentTotal: number | null;
  previousTotal: number | null;
  change: number | null;
  rate: number | null;
  dataState: string;
  baseline: string | null;
  production?: CostProduction;
  reportEvidence?: CostReportEvidence;
  attribution: { volume: number; average: number; residual: number; decomposed: number; comparable: number };
  rows: Array<CostSnapshot['rows'][number] & {
    change: number | null;
    currentAverage: number | null;
    previousAverage: number | null;
    volumeEffect: number | null;
    averageEffect: number | null;
    unexplained: number | null;
    productionEffect: { scale: number; intensity: number; previousIntensity: number; currentIntensity: number } | null;
  }>;
  strategies: Array<{ object: string; title: string; evidence: string; measure: string; condition: string; expected: string }>;
  checks: Array<{ object: string; action: string }>;
  allocationImpact: string[];
  recommendations: string[];
  limitations: string[];
}
