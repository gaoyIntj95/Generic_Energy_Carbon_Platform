import { describe, expect, it } from 'vitest';
import { benchmarkMonthlyAnalysis, monthlyBenchmarkTarget } from '../src/mocks/benchmarkMonthlyAnalysis';
import { buildBenchmarkDataset } from '../src/mocks/energyBenchmarkSelector';
import { benchmarkLineSvg } from '../src/pages/newPrototype/benchmarkTrendSvg';
import { resetBenchmarkTargetStore, saveBenchmarkTarget } from '../src/mocks/benchmarkTargetStore';

const source = buildBenchmarkDataset(2026).rows.find(row => row.objectTypeKey === 'enterprise' && row.metricCode === 'energy_per_product')!;
const row = { ...source, targetConfigured: true, target: 0.3, monthlyTargets: undefined };
const closed = new Date(2027, 0, 1);

describe('monthly benchmark baseline and analysis', () => {
  it('evaluates the existing twelve raw monthly values against 0.300', () => {
    const result = benchmarkMonthlyAnalysis(row, 2026, closed);
    expect(result.evaluated).toHaveLength(12);
    expect(result.passed).toBe(8);
    expect(result.failed).toBe(4);
    expect(result.rate?.toFixed(1)).toBe('66.7');
    expect(result.reference).toBe(true);
  });
  it('uses the metric direction for efficiency including equality', () => {
    const efficiency = { ...row, unit: '%', metricName: '能源转换效率', direction: 'high' as const, target: 90,
      monthlyMetrics: row.monthlyMetrics!.map((item, index) => ({ ...item, actual: index < 8 ? 90 : 89 })) };
    expect(benchmarkMonthlyAnalysis(efficiency, 2026, closed).passed).toBe(8);
  });
  it('does not use annual consumption totals as monthly targets or trend lines', () => {
    const total = { ...row, unit: 'tce', metricName: '能源消费量', metricCode: 'total_energy' };
    expect(benchmarkMonthlyAnalysis(total, 2026, closed).missingTarget).toBe(12);
    expect(benchmarkLineSvg(total, 'month', 2026)).not.toContain('stroke="#00A870"');
    expect(benchmarkMonthlyAnalysis({ ...total, monthlyTargets: Array(12).fill(0.3) }, 2026, closed).passed).toBe(8);
  });
  it('prefers independent monthly targets and works without an annual target', () => {
    const monthly = { ...row, targetConfigured: false, monthlyTargets: Array(12).fill(100) };
    expect(monthlyBenchmarkTarget(monthly, 1)).toEqual({ value: 100, source: 'monthly' });
    expect(benchmarkMonthlyAnalysis(monthly, 2026, closed).passed).toBe(12);
    expect(benchmarkMonthlyAnalysis(monthly, 2026, closed).reference).toBe(false);
    expect(benchmarkMonthlyAnalysis({ ...row, targetConfigured: false }, 2026, closed).rate).toBeNull();
  });
  it('separates missing actual, missing baseline and unfinished months', () => {
    const partial = { ...row, unit: 'tce', monthlyDataStatus: 'incomplete' as const,
      monthlyTargets: [0.3, NaN, 0.3], monthlyMetrics: row.monthlyMetrics!.map(item => ({ ...item, actual: item.month === 1 ? null : item.actual })) };
    const result = benchmarkMonthlyAnalysis(partial, 2026, new Date(2026, 3, 5));
    expect(result.missingData).toBe(1);
    expect(result.missingTarget).toBe(1);
    expect(result.pending).toBe(9);
    expect(result.evaluated).toHaveLength(1);
    expect(result.rate).toBe(result.passed * 100);
    expect(benchmarkLineSvg(partial, 'month', 2026)).not.toContain('NaN');
  });
  it('does not bridge missing months when describing consecutive results', () => {
    const partial = { ...row, target: 100, monthlyMetrics: row.monthlyMetrics!.map(item => ({ ...item, actual: item.month === 11 ? null : item.actual })) };
    expect(benchmarkMonthlyAnalysis(partial, 2026, closed).features).toHaveLength(1);
    expect(benchmarkMonthlyAnalysis({ ...row, target: 100 }, 2026, closed).features[0]).toContain('连续12个月达标');
  });
  it('excludes current and future months even when sample actuals already exist', () => {
    expect(benchmarkMonthlyAnalysis(row, 2026, new Date(2026, 11, 3)).evaluated).toHaveLength(11);
    expect(benchmarkMonthlyAnalysis(row, 2027, new Date(2026, 11, 3)).rate).toBeNull();
    expect(benchmarkMonthlyAnalysis(row, 2025, new Date(2026, 11, 3)).evaluated).toHaveLength(12);
  });
  it('reads updated device monthly targets only for the matching object and year', () => {
    resetBenchmarkTargetStore();
    const device = buildBenchmarkDataset(2026).rows.find(item => item.objectTypeKey === 'device' && item.available)!;
    try {
      saveBenchmarkTarget({ objectType: 'device', objectId: device.objectId, metricCode: device.metricCode,
        year: 2026, energyUnitId: null, value: 100, monthlyTargets: Array(12).fill(90) });
      const saved = buildBenchmarkDataset(2026).rows.find(item => item.benchmarkMetricId === device.benchmarkMetricId)!;
      expect(saved.monthlyTargets).toEqual(Array(12).fill(90));
      expect(monthlyBenchmarkTarget(saved, 1)).toEqual({ value: 90, source: 'monthly' });
      const otherYear = buildBenchmarkDataset(2025).rows.find(item => item.benchmarkMetricId === device.benchmarkMetricId);
      expect(otherYear?.monthlyTargets).toBeUndefined();
    } finally {
      resetBenchmarkTargetStore();
    }
  });
});
