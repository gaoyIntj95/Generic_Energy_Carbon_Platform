import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AssetOperationsV2, buildStrategyAnalysis, calculateCarbonForecast, getIndustryAllocationRule } from '../src/pages/newPrototype/AssetOperationsV2';
import { deleteV11KeyDevice, inspectV11KeyDeviceDeletion, listV11KeyDevices, resetDataManagementV11Store, saveV11KeyDevice } from '../src/mocks/dataManagementV11Store';
import { deleteDeviceIntensityParameter, saveDeviceIntensityParameter } from '../src/mocks/deviceIntensityParameterStore';
import { listEnergyUnits } from '../src/mocks/energyUnitMockStore';
import { resetPlatformMockStore } from '../src/mocks/platformMockStore';
import { ENERGY_ANALYSIS_CURRENT_YEAR, ENERGY_ANALYSIS_REPORTED_MONTH } from '../src/mocks/energyAnalysisPeriod';
import { buildEnergyQueryDataset } from '../src/mocks/energyQuerySelector';

const scenario = { productionChange: 0, productIntensityChange: 0, industryBalanceChange: 0 };
const base = { baseProduction: 100, baseUnitProductIntensity: 10, baseIndustryBalance: 20, carryoverAssets: 20, scenario };

describe('confirmed non-import product decisions', () => {
  beforeEach(() => { resetDataManagementV11Store(); resetPlatformMockStore(); });

  it('keeps an independent emission estimate but no invented quota or surplus without an applicable rule', () => {
    const result = calculateCarbonForecast({ ...base, forecastYear: 2027, industryAllocationRule: getIndustryAllocationRule() });
    expect(result.expectedEmission).toBe(1000);
    expect(result.expectedQuota).toBeNull();
    expect(result.balance).toBeNull();
    expect(result.gap).toBeNull();
    expect(result.surplus).toBeNull();
  });

  it('requires a matching year and an explicitly confirmed covered boundary before applying the industry template', () => {
    expect(getIndustryAllocationRule('水泥', { year: 2026, coveredBoundaryConfirmed: false })?.ruleType).toBe('scenario');
    const rule = getIndustryAllocationRule('水泥', { year: 2026, coveredBoundaryConfirmed: true });
    const valid = calculateCarbonForecast({ ...base, forecastYear: 2026, industryAllocationRule: rule });
    expect(valid.expectedEmission).toBe(1000);
    expect(valid.expectedQuota).toBe(1030);
    expect(valid.surplus).toBe(50);
    const future = calculateCarbonForecast({ ...base, forecastYear: 2027, industryAllocationRule: rule });
    expect(future.expectedQuota).toBeNull();
    expect(future.balance).toBeNull();
  });

  it('does not replace a missing production baseline with one or missing BP with a universal constant', () => {
    const rule = getIndustryAllocationRule('钢铁', { year: 2026, coveredBoundaryConfirmed: true });
    expect(calculateCarbonForecast({ ...base, baseProduction: 0, forecastYear: 2026, industryAllocationRule: rule }).expectedEmission).toBeNull();
    expect(calculateCarbonForecast({ ...base, baseIndustryBalance: Number.NaN, forecastYear: 2026, industryAllocationRule: rule }).expectedQuota).toBeNull();
  });

  it('does not treat an unconfirmed carryover amount as confirmed zero', () => {
    const rule = getIndustryAllocationRule('钢铁', { year: 2026, coveredBoundaryConfirmed: true });
    const result = calculateCarbonForecast({ ...base, carryoverAssets: Number.NaN, forecastYear: 2026, industryAllocationRule: rule });
    expect(result.expectedQuota).not.toBeNull();
    expect(result.expectedCarryover).toBeNull();
    expect(result.balance).toBeNull();
    expect(result.gap).toBeNull();
  });

  it('protects a device whose only business reference is device output, within the correct year', () => {
    const unit = listEnergyUnits(2026).find((item) => item.parentEnergyUnitId === null)!;
    expect(saveV11KeyDevice({ deviceName: '仅有产出记录的设备', deviceType: '其他', energyUnitId: unit.energyUnitId, mainEnergyTypeId: 'v11-energy-electricity', remark: '' }).ok).toBe(true);
    const device = listV11KeyDevices(2026).find((item) => item.deviceName === '仅有产出记录的设备')!;
    saveDeviceIntensityParameter({ deviceId: device.deviceId, year: 2026, metricCode: 'device-output-energy', value: 100, unit: '件' });
    expect(inspectV11KeyDeviceDeletion(device.deviceId, 2026)).toMatchObject({ ok: false, references: { deviceOutputCount: 1, energyRecordCount: 0, indicatorBindingCount: 0 } });
    expect(deleteV11KeyDevice(device.deviceId, 2026).ok).toBe(false);
    deleteDeviceIntensityParameter(device.deviceId, 2026, 'device-output-energy');
    expect(deleteV11KeyDevice(device.deviceId, 2026).ok).toBe(true);
  });

  it('uses requested strategy periods and never falls back to a fixed June dataset', () => {
    const january = buildStrategyAnalysis('month', '全企业', ENERGY_ANALYSIS_CURRENT_YEAR, 1);
    const latest = buildStrategyAnalysis('month', '全企业', ENERGY_ANALYSIS_CURRENT_YEAR, ENERGY_ANALYSIS_REPORTED_MONTH);
    expect(january.query.total).not.toBe(latest.query.total);
    expect(buildStrategyAnalysis('month', '全企业', 1900, 1).query.rows).toEqual([]);
  });

  it('does not claim daily metering merely because a monthly record is electricity or natural gas', () => {
    const data = buildEnergyQueryDataset({ year: ENERGY_ANALYSIS_CURRENT_YEAR, period: 'month', month: ENERGY_ANALYSIS_REPORTED_MONTH });
    expect(data.rows.length).toBeGreaterThan(0);
    expect(data.rows.every((row) => row.dailyDataAvailable === false)).toBe(true);
  });
});

describe('decision feedback in the prototype', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => { resetDataManagementV11Store(); resetPlatformMockStore(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

  it('keeps the current-year coverage summary visible while rules remain to be configured', async () => {
    await act(async () => root.render(<MemoryRouter><AssetOperationsV2 pathname="/asset-strategy/assets" /></MemoryRouter>));
    expect(host.textContent).toContain('当前年度履约覆盖情况');
    expect(host.textContent).toContain('预计履约需求');
    expect(host.textContent).toContain('履约状态提示');
    expect(host.textContent).not.toContain('未配置适用行业、履约周期及覆盖边界规则');
    expect(host.textContent).toContain('参考基准待配置');
    expect(host.textContent).not.toContain('当前默认值：0.0446');
    expect([...host.querySelectorAll('h2')].filter((node) => node.textContent?.includes('下一履约周期'))).toHaveLength(1);
    expect([...host.querySelectorAll('button')].some((node) => node.textContent === '调整参考值')).toBe(false);
  });

  it('applies strategy filter changes only on query and resets to the default period', async () => {
    await act(async () => root.render(<MemoryRouter><AssetOperationsV2 pathname="/asset-strategy/analysis" /></MemoryRouter>));
    const month = host.querySelector('select[aria-label="分析月份"]') as HTMLSelectElement;
    const total = () => [...host.querySelectorAll('span')].find((node) => node.textContent === '能源消费总量')?.closest('div')?.parentElement?.querySelector('strong')?.textContent;
    const oldTotal = total();
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(month, '1'); month.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(total()).toBe(oldTotal);
    await act(async () => [...host.querySelectorAll('button')].find((node) => node.textContent === '查询')!.click());
    expect(total()).not.toBe(oldTotal);
    await act(async () => [...host.querySelectorAll('button')].find((node) => node.textContent === '重置')!.click());
    expect(month.value).toBe(String(ENERGY_ANALYSIS_REPORTED_MONTH));
    expect(total()).toBe(oldTotal);
  });
});
