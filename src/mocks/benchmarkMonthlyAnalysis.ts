import type { BenchmarkMetric } from './energyBenchmarkSelector';

// Existing ratio metrics use the same numerator/denominator and unit at both grains.
// Unknown metrics and consumption totals must not inherit an annual quantity.
export function supportsAnnualMonthlyReference(row: BenchmarkMetric) {
  return row.unit.includes('/') || (row.unit === '%' && /效率|效能/.test(row.metricName));
}

export function monthlyBenchmarkTarget(row: BenchmarkMetric, month: number) {
  const monthly = row.monthlyTargets?.[month - 1];
  if (monthly !== undefined && Number.isFinite(monthly) && monthly > 0) {
    return { value: monthly, source: 'monthly' as const };
  }
  if (supportsAnnualMonthlyReference(row) && row.targetConfigured && Number.isFinite(row.target) && row.target > 0) {
    return { value: row.target, source: 'annual' as const };
  }
  return null;
}

export function benchmarkMonthlyAnalysis(row: BenchmarkMetric, year: number, now = new Date()) {
  const elapsed = Math.max(0, Math.min(12, (now.getFullYear() - year) * 12 + now.getMonth()));
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const actual = row.monthlyMetrics?.find(item => item.month === month)?.actual ?? null;
    const basis = monthlyBenchmarkTarget(row, month);
    const state = month > elapsed ? 'pending' : actual === null || !Number.isFinite(actual)
      ? 'missing-data' : !basis ? 'missing-target' : 'evaluated';
    return { month, actual, basis, state };
  });
  const evaluated = months.flatMap(item => {
    if (item.state !== 'evaluated' || item.actual === null || !item.basis) return [];
    const target = item.basis.value;
    return [{ month: `${item.month}月`, monthNumber: item.month, actual: item.actual, target,
      deviation: (item.actual - target) / target * 100,
      good: row.direction === 'high' ? item.actual >= target : item.actual <= target }];
  });
  const passed = evaluated.filter(item => item.good).length;
  const reference = months.some(item => item.basis?.source === 'annual');
  const monthly = months.some(item => item.basis?.source === 'monthly');
  const features: string[] = [];
  const last = evaluated.at(-1);
  if (last) {
    let start = evaluated.length - 1;
    while (start > 0 && evaluated[start - 1].good === last.good && evaluated[start - 1].monthNumber === evaluated[start].monthNumber - 1) start--;
    const count = evaluated.length - start;
    if (count > 1) features.push(`${evaluated[start].month}至${last.month}连续${count}个月${last.good ? '达标' : '未达标'}${reference ? '（参考对标）' : ''}。`);
    features.push(`最近有效月份${last.month}实际值${last.deviation === 0 ? '等于' : last.deviation > 0 ? '高于' : '低于'}${months[last.monthNumber - 1].basis?.source === 'annual' ? '年度参考值' : '月度目标'}${last.deviation === 0 ? '' : `${Math.abs(last.deviation).toFixed(1)}%`}。`);
  }
  return { months, evaluated, elapsed, passed, failed: evaluated.length - passed,
    missingData: months.filter(item => item.state === 'missing-data').length,
    missingTarget: months.filter(item => item.state === 'missing-target').length,
    pending: 12 - elapsed, reference, monthly, features,
    rate: evaluated.length ? passed / evaluated.length * 100 : null,
    hasBasis: months.some(item => item.basis !== null) };
}
