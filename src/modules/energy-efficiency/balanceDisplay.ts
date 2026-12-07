export function metricNumber(value: number, unit: string) {
  const precision = (unit.includes('/') && Math.abs(value) < 1) || (value !== 0 && Math.abs(value) < 0.01)
    ? { maximumSignificantDigits: 6 } : { maximumFractionDigits: 2 };
  return value.toLocaleString('zh-CN', { ...precision, signDisplay: unit === '%' ? 'exceptZero' : 'auto' });
}

export function displayMetric(value: number | null, unit: string) {
  if (value === null) return '—';
  return metricNumber(value, unit) + (unit === '%' ? '%' : ' ' + unit);
}

