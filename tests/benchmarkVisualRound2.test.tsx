import { describe, it, expect } from 'vitest';
import { benchmarkLineSvg } from '../src/pages/newPrototype/benchmarkTrendSvg';
import { buildBenchmarkDataset } from '../src/mocks/energyBenchmarkSelector';
describe('benchmark trend missing months', () => {
  it('breaks lines and areas at a missing month without zero substitution', () => {
    const source = buildBenchmarkDataset(2026).rows.find(row => row.objectTypeKey === 'enterprise')!;
    expect(source.monthlyMetrics?.length).toBe(12);
    const row = { ...source, monthlyMetrics: source.monthlyMetrics!.map((m, index) => ({ ...m, actual: index === 4 ? null : m.actual })) };
    const host = document.createElement('div');
    host.innerHTML = benchmarkLineSvg(row, 'month', 2026);
    expect(host.querySelectorAll('polyline[stroke="#1677ff"]')).toHaveLength(2);
    expect(host.querySelectorAll('polygon')).toHaveLength(2);
    expect(host.querySelectorAll('circle[stroke="#1677FF"]')).toHaveLength(11);
    expect(host.textContent).toContain('5月');
    expect(host.innerHTML).not.toContain('NaN');
  });
});
