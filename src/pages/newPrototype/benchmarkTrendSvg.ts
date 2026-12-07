import { monthlyBenchmarkTarget } from '../../mocks/benchmarkMonthlyAnalysis';
import type { BenchmarkMetric } from '../../mocks/energyBenchmarkSelector';
const format = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined
    ? '—'
    : value.toLocaleString('zh-CN', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });

const metricDigits = (value: number | null) =>
  value === null ? 3 : value < 1 ? 3 : value < 10 ? 2 : value > 10000 ? 0 : 1;

export function benchmarkLineSvg(row: BenchmarkMetric, grain: 'month' | 'quarter' | 'year', year: number) {
  const hasMonthlyTrend = Boolean(row.monthlyMetrics?.length || (row.monthlyDataStatus === 'complete' && row.trend.length === 12));
  let values = hasMonthlyTrend ? row.monthlyMetrics?.length ? Array.from({ length: 12 }, (_, index) => row.monthlyMetrics?.[index]?.actual ?? NaN) : [...row.trend] : [row.actual];
  const bases = Array.from({ length: 12 }, (_, index) => monthlyBenchmarkTarget(row, index + 1));
  let targetValues: number[] | null = hasMonthlyTrend && bases.some(Boolean)
    ? bases.map(basis => basis?.value ?? NaN) : null;
  let targetLabel = bases.some(basis => basis?.source === 'annual')
    ? bases.some(basis => basis?.source === 'monthly') ? '月度目标 / 年度参考值' : '年度参考值'
    : '月度目标';
  let labels = hasMonthlyTrend ? values.map((_, index) => `${index + 1}月`) : [`${year}年度`];
  if (grain === 'quarter' && hasMonthlyTrend) {
    const aggregateQuarter = (source: number[]) => [0, 1, 2, 3].map((quarter) => {
      const quarterValues = source.slice(quarter * 3, quarter * 3 + 3);
      const total = quarterValues.reduce((sum, value) => sum + value, 0);
      return row.unit.includes('/') || row.unit === '%' ? total / Math.max(quarterValues.length, 1) : total;
    });
    values = aggregateQuarter(values);
    targetValues = targetValues ? aggregateQuarter(targetValues) : null;
    labels = ['一季度', '二季度', '三季度', '四季度'];
  } else if (grain === 'year' || !hasMonthlyTrend) {
    values = [row.actual];
    targetValues = row.targetConfigured ? [row.target] : null;
    targetLabel = '年度目标';
    labels = [`${year}年`];
  }
  const width = 1120;
  const height = 260;
  const padding = { left: 55, right: 36, top: 28, bottom: 46 };
  const scaleValues = (targetValues ? [...values, ...targetValues] : values).filter(Number.isFinite);
  const min = scaleValues.length ? Math.min(...scaleValues) : 0;
  const max = scaleValues.length ? Math.max(...scaleValues) : 1;
  const span = max - min || 1;
  const low = min - span * 0.12;
  const high = max + span * 0.12;
  const x = (index: number) => values.length === 1 ? width / 2 : padding.left + index * (width - padding.left - padding.right) / (values.length - 1);
  const y = (value: number) => padding.top + (high - value) * (height - padding.top - padding.bottom) / (high - low);
  const segments: string[][] = [];
  values.forEach((value, index) => { if (!Number.isFinite(value)) { segments.push([]); return; } if (!segments.length) segments.push([]); segments[segments.length - 1].push(`${x(index)},${y(value)}`); });
  const actualGraphic = segments.filter(segment => segment.length).map(segment => `<polygon points="${segment[0].split(',')[0]},${height-padding.bottom} ${segment.join(' ')} ${segment[segment.length-1].split(',')[0]},${height-padding.bottom}" fill="url(#benchmark-area)"/><polyline points="${segment.join(' ')}" fill="none" stroke="#1677ff" stroke-width="2.5"/>`).join('');
  const grid = [0, 0.25, 0.5, 0.75, 1].map((tick) => {
    const lineY = padding.top + tick * (height - padding.top - padding.bottom);
    const value = high - tick * (high - low);
    return `<line x1="${padding.left}" y1="${lineY}" x2="${width - padding.right}" y2="${lineY}" stroke="#E5EAF0" stroke-dasharray="4 4"/><text x="4" y="${lineY + 4}" font-size="11" fill="#8A94A3">${format(value, row.unit === '%' ? 1 : row.actual < 1 ? 3 : 1)}</text>`;
  }).join('');
  const targetSegments: string[][] = [];
  targetValues?.forEach((value, index) => {
    if (!Number.isFinite(value)) { targetSegments.push([]); return; }
    if (!targetSegments.length) targetSegments.push([]);
    targetSegments[targetSegments.length - 1].push(`${x(index)},${y(value)}`);
  });
  const isFlatTarget = Boolean(targetValues?.length && targetValues.every((value) => value === targetValues[0]));
  const targetGraphic = targetValues
    ? targetValues.length === 1
      ? `<line x1="${padding.left}" y1="${y(targetValues[0])}" x2="${width - padding.right}" y2="${y(targetValues[0])}" stroke="#00A870" stroke-width="1.5" stroke-dasharray="6 5"/><text x="${width - padding.right - 4}" y="${y(targetValues[0]) - 7}" text-anchor="end" font-size="10" fill="#00875A">${targetLabel} ${format(targetValues[0], metricDigits(targetValues[0]))}</text>`
      : isFlatTarget
        ? `<line x1="${padding.left}" y1="${y(targetValues[0])}" x2="${width - padding.right}" y2="${y(targetValues[0])}" stroke="#00A870" stroke-width="1.5" stroke-dasharray="6 5"/><text x="${width - padding.right - 4}" y="${y(targetValues[0]) - 7}" text-anchor="end" font-size="10" fill="#00875A">${targetLabel} ${format(targetValues[0], metricDigits(targetValues[0]))}</text>`
      : `${targetSegments.filter(segment => segment.length).map(segment => `<polyline points="${segment.join(' ')}" fill="none" stroke="#00A870" stroke-width="1.5" stroke-dasharray="6 5"/>`).join('')}${targetValues.map((value, index) => !Number.isFinite(value) ? '' : `<circle cx="${x(index)}" cy="${y(value)}" r="3" fill="#fff" stroke="#00A870" stroke-width="1.5"/>`).join('')}`
    : '';
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="指标趋势图">${grid}<defs><linearGradient id="benchmark-area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#1677ff" stop-opacity=".2"/><stop offset="1" stop-color="#1677ff" stop-opacity=".02"/></linearGradient></defs>${actualGraphic}${targetGraphic}${values.map((value, index) => !Number.isFinite(value) ? `<text x="${x(index)}" y="${height - 15}" text-anchor="middle" font-size="12" fill="#667085">${labels[index]}</text>` : `<circle cx="${x(index)}" cy="${y(value)}" r="4" fill="#fff" stroke="#1677FF" stroke-width="1.7"/><rect x="${x(index)-27}" y="${y(value)-30}" width="54" height="21" rx="5" fill="#edf5ff"/><text x="${x(index)}" y="${y(value) - 15}" text-anchor="middle" font-size="13" fill="#365A7A">${format(value, metricDigits(value))}</text><text x="${x(index)}" y="${height - 15}" text-anchor="middle" font-size="10" fill="#667085">${labels[index]}</text>`).join('')}</svg>`;
}

