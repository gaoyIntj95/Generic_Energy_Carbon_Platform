import { afterEach, describe, expect, it, vi } from 'vitest';
import * as store from '../src/mocks/dataManagementV11Store';
import { analyzeConsumptionMonths } from '../src/mocks/energyConsumptionFluctuation';
import { buildEnergyQueryDataset, getEnergyQueryConsumptionProfile } from '../src/mocks/energyQuerySelector';

const samples = (values: Array<number | null>) => values.map((value, index) => ({
  month: index + 1, physicalAmount: value, standardCoalAmount: value, closed: true,
}));

describe('shared consumption fluctuation rules', () => {
  afterEach(() => vi.restoreAllMocks());
  it('includes both ±12% boundaries without using the A/B risk levels', () => {
    expect(analyzeConsumptionMonths(samples([112, 94, 94])).months[0].status).toBe('偏高');
    expect(analyzeConsumptionMonths(samples([88, 106, 106])).months[0].status).toBe('偏低');
    expect(analyzeConsumptionMonths(samples([111, 94, 95])).months[0].status).toBe('正常');
  });
  it('retains explicit zero but excludes missing months from the mean', () => {
    const result = analyzeConsumptionMonths(samples([0, 100, 100, null]));
    expect(result.validMonthCount).toBe(3);
    expect(result.average).toBeCloseTo(200 / 3);
    expect(result.months[0].status).toBe('偏低');
    expect(result.months[3].deviation).toBeNull();
  });
  it('does not judge fewer than three valid months or an all-zero series', () => {
    for (const values of [[100, 300, null], [0, 0, 0]]) {
      const result = analyzeConsumptionMonths(samples(values));
      expect(result.canJudge).toBe(false);
      expect(result.months.every((item) => item.status === '暂不判断')).toBe(true);
    }
  });
  it('excludes an unfinished month even if a value was entered', () => {
    const months = samples([100, 100, 100, 900]);
    months[3].closed = false;
    const result = analyzeConsumptionMonths(months);
    expect(result.average).toBe(100);
    expect(result.months[3].deviation).toBeNull();
  });
  it('uses the selected month as the cutoff and retains stable row identity', () => {
    const rows = buildEnergyQueryDataset({ year: 2026, period: 'year', month: 6, energyUnitId: 'eu-utilities' }).rows;
    const steam = rows.find((row) => row.energyTypeName === '蒸汽')!;
    const result = getEnergyQueryConsumptionProfile(steam, 6, new Date('2026-11-16T00:00:00Z'));
    expect(result.months).toHaveLength(6);
    expect(result.months[5].status).toBe('偏高');
    expect(result.average).toBeCloseTo(result.months.reduce((sum, item) => sum + item.standardCoalAmount!, 0) / 6);
    expect(getEnergyQueryConsumptionProfile(steam, 2).canJudge).toBe(false);
    const duringMarch = getEnergyQueryConsumptionProfile(steam, 6, new Date('2026-03-16T00:00:00Z'));
    expect(duringMarch.validMonthCount).toBe(2);
    expect(duringMarch.months[2].deviation).toBeNull();
  });
  it('honors reported flags over stale positive numbers and accepts a confirmed zero', () => {
    const row = buildEnergyQueryDataset({ year: 2026, period: 'year', month: 6, energyUnitId: 'eu-utilities' }).rows.find((item) => item.energyTypeName === '蒸汽')!;
    const source = store.listV11EnergyRecords();
    vi.spyOn(store, 'listV11EnergyRecords').mockReturnValue(source.map((record) => record.energyUnitId === 'eu-utilities' && record.energyTypeId === row.energyQueryRowId.split(':').at(-1)
      ? { ...record, monthlyAmounts: [0, 200, 999999, 200, 200, 200], monthlyReportedMonths: [true, true, false, true, true, true] }
      : record));
    const profile = getEnergyQueryConsumptionProfile(row, 6, new Date('2026-11-16T00:00:00Z'));
    expect(profile.months[0].standardCoalAmount).toBe(0);
    expect(profile.months[2].standardCoalAmount).toBeNull();
    expect(profile.validMonthCount).toBe(5);
  });
  it('does not turn annual entries or invalid conversion factors into monthly observations', () => {
    const row = buildEnergyQueryDataset({ year: 2026, period: 'year', month: 6, energyUnitId: 'eu-utilities' }).rows[0];
    const source = store.listV11EnergyRecords();
    const records = vi.spyOn(store, 'listV11EnergyRecords').mockReturnValue(source.map((record) => ({ ...record, entryMode: 'annual' })));
    expect(getEnergyQueryConsumptionProfile(row, 6).validMonthCount).toBe(0);
    records.mockRestore();
    const types = store.listV11EnergyTypes(2026);
    vi.spyOn(store, 'listV11EnergyTypes').mockReturnValue(types.map((type) => ({ ...type, standardCoalFactor: 0 })));
    expect(getEnergyQueryConsumptionProfile(row, 6).validMonthCount).toBe(0);
  });
});
