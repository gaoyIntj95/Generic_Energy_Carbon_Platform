import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteV11EnergyRecord,
  deleteV11KeyDevice,
  inspectV11KeyDeviceDeletion,
  listV11ConversionOutputs,
  listV11EnergyCosts,
  listV11EnergyRecords,
  listV11EnergyTypes,
  listV11KeyDevices,
  listV11OperationMetrics,
  resetDataManagementV11Store,
  saveV11ConversionOutput,
  saveV11EnergyCost,
  saveV11EnergyRecord,
  saveV11KeyDevice,
  saveV11OperationMetric,
  v11EnergyRecordAnnualAmount,
} from '../src/mocks/dataManagementV11Store';
import { saveBenchmarkTarget } from '../src/mocks/benchmarkTargetStore';
import { buildBenchmarkDataset } from '../src/mocks/energyBenchmarkSelector';
import { listEnergyUnits } from '../src/mocks/energyUnitMockStore';
import { listProducts } from '../src/mocks/productMasterStore';
import { DataManagementV11 } from '../src/pages/newPrototype/DataManagementV11';

let container: HTMLDivElement;
let root: Root;

function button(text: string) {
  const result = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(text));
  if (!result) throw new Error(`未找到按钮：${text}`);
  return result as HTMLButtonElement;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function render(pathname: string) {
  await act(async () => root.render(
    <MemoryRouter initialEntries={[pathname]}>
      <DataManagementV11 pathname={pathname} />
    </MemoryRouter>,
  ));
}

describe('DataManagementV11 fidelity and data behavior', () => {
  beforeEach(() => {
    resetDataManagementV11Store();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders the V11 energy type columns without prototype-external state fields', async () => {
    await render('/data-management/energy-types');
    const headers = [...container.querySelectorAll('th')].map((item) => item.textContent);
    expect(headers).toEqual(['能源分析类别', '能源品种', '计量单位', '折标系数', '折标单位', '年份', '操作']);
    expect(container.textContent).toContain('压缩空气');
    expect(container.textContent).not.toContain('RDF');
    expect(container.textContent).not.toContain('回收蒸汽');
    expect(container.textContent).toContain('余热');
    expect(container.textContent).toContain('电力（产出）');
    expect(container.querySelectorAll('tbody > tr')).toHaveLength(13);
    const compressedAir = listV11EnergyTypes().find((item) => item.energyTypeName === '压缩空气');
    expect(compressedAir).toMatchObject({ standardCoalFactor: 0.04, standardCoalFactorUnit: 'kgce/Nm³' });
    expect(container.textContent).toContain('0.0400');
    expect(container.textContent).not.toContain('参数来源');
    expect(container.textContent).not.toContain('启用');
  });

  it('uses 全厂 as the enterprise-level tab label in energy and operations data', async () => {
    await render('/data-management/energy-data');
    expect(button('全厂')).toBeDefined();
    expect([...container.querySelectorAll('button')].map((item) => item.textContent)).not.toContain('企业');

    await render('/data-management/operations');
    expect(button('全厂')).toBeDefined();
    expect([...container.querySelectorAll('button')].map((item) => item.textContent)).not.toContain('企业');
  });

  it('applies energy type filters only after querying and resets them on demand', async () => {
    await render('/data-management/energy-types');
    const keyword = container.querySelector('[aria-label="关键字"]') as HTMLInputElement;
    const category = container.querySelector('[aria-label="能源分析类别"]') as HTMLSelectElement;

    expect(container.querySelectorAll('tbody > tr')).toHaveLength(13);
    await change(keyword, '天然气');
    await change(category, '化石燃料');
    expect(container.querySelectorAll('tbody > tr')).toHaveLength(13);

    await click(button('查询'));
    expect(container.querySelectorAll('tbody > tr')).toHaveLength(1);
    expect(container.textContent).toContain('天然气');

    await click(button('重置'));
    expect(keyword.value).toBe('');
    expect(category.value).toBe('');
    expect(container.querySelectorAll('tbody > tr')).toHaveLength(13);
  });

  it('keeps the energy quantity ledger limited to consumption and exposes monthly details inline', async () => {
    await render('/data-management/energy-data');
    expect(container.textContent).toContain('能源量数据');
    expect(container.textContent).toContain('能源成本');
    expect(container.textContent).toContain('能源回收、转换与外供');
    expect(container.textContent).toContain('回收、产出及外供不在此处重复维护');
    expect(container.textContent).toContain('162,285,000');
    expect(container.textContent).not.toContain('回收能源（');
    expect(container.textContent).not.toContain('能源产出（');
    expect([...container.querySelectorAll('th')].map((item) => item.textContent)).toEqual([
      '归属范围 / 能源品种',
      '归属层级',
      '能流阶段',
      '能源分析类别',
      '单位',
      '数据进度',
      '年度合计',
      '操作',
    ]);
    expect(container.textContent).not.toContain('数据角色');
    const scopeNames = [...container.querySelectorAll('tbody tr[class*="scopeRecordRow"] td:first-child')]
      .map((cell) => cell.textContent ?? '');
    expect(scopeNames).toHaveLength(10);
    expect(container.querySelector('tbody tr[class*="scopeGroupRow"]')?.textContent).toContain('全厂');
    expect(button('下一页').disabled).toBe(false);
    expect(scopeNames.some((name) => name.includes('1#数控加工中心'))).toBe(false);

    await click(button('查看'));
    expect(container.textContent).toContain('月度明细');
    expect(container.textContent).toContain('12,710,000');

    await click(button('下一页'));
    expect(container.textContent).toContain('2 / 3');
    expect(container.textContent).toContain('1#数控加工中心');
  });

  it('offers the complete fossil-fuel preset list and a custom option', async () => {
    await render('/data-management/energy-types');
    await click(button('＋ 新增能源品种'));
    const dialog = container.querySelector('form')!;
    const category = dialog.querySelectorAll('select')[0] as HTMLSelectElement;
    await change(category, '可再生及替代能源');
    const alternative = dialog.querySelectorAll('select')[1];
    expect(alternative.value).toBe('');
    expect([...alternative.options].map((option) => option.value)).toContain('RDF');
    await change(category, '化石燃料');
    const energyType = dialog.querySelectorAll('select')[1] as HTMLSelectElement;
    expect([...energyType.options].map((option) => option.textContent)).toEqual([
      '请选择能源品种', '原煤', '烟煤', '石油焦', '柴油', '天然气', '洗精煤', '洗中煤', '焦炭', '煤焦油',
      '原油', '燃料油', '汽油', '煤油', '液化天然气', '液化石油气', '炼厂干气', '高炉煤气', '粗苯', '无烟煤',
      '褐煤', '其他洗煤', '型煤', '其他石油制品', '焦炉煤气', '转炉煤气', '其他煤气', '其他（自定义）',
    ]);
    await change(energyType, '其他（自定义）');
    expect(dialog.querySelector('input')).toBeTruthy();
  });

  it('shows the current year as a read-only field in maintenance dialogs', async () => {
    await render('/data-management/energy-types?year=2025');
    await click(button('新增能源品种'));
    let yearField = container.querySelector('input[aria-label="年度"]') as HTMLInputElement;
    expect(yearField.value).toBe('2025年');
    expect(yearField.readOnly).toBe(true);

    await render('/data-management/operations?year=2025');
    await click(button('全厂'));
    await click(button('新增运营数据'));
    yearField = container.querySelector('input[aria-label="年度"]') as HTMLInputElement;
    expect(yearField.value).toBe('2025年');
    expect(yearField.readOnly).toBe(true);
  });

  it('keeps the energy quantity overview actions read-only', async () => {
    await render('/data-management/energy-data');
    const actionLabels = [...container.querySelectorAll('tbody tr[class*="scopeRecordRow"]')]
      .map((row) => [...row.querySelectorAll('td:last-child button')].map((item) => item.textContent));

    expect(actionLabels.length).toBeGreaterThan(0);
    expect(actionLabels.every((labels) => labels.length === 1 && labels[0] === '查看')).toBe(true);
  });

  it('locks new energy records to the active level tab and cascades second-level choices from the configured parent', async () => {
    await render('/data-management/energy-data');
    expect(container.textContent).toContain('请切换至具体层级页签后录入');
    expect(() => button('新增能源数据')).toThrow();

    await click(button('二级用能单元'));
    await click(button('新增能源数据'));

    const scopeType = container.querySelector('[aria-label="归属对象类型"]') as HTMLInputElement;
    expect(scopeType.value).toBe('二级用能单元');
    expect(scopeType.readOnly).toBe(true);

    const parentSelect = container.querySelector('[aria-label="所属一级用能单元"]') as HTMLSelectElement;
    const childSelect = container.querySelector('[aria-label="二级用能单元"]') as HTMLSelectElement;
    expect(childSelect.disabled).toBe(true);

    const parent = listEnergyUnits().find((unit) => unit.unitLevel === 'level1');
    expect(parent).toBeDefined();
    if (!parent) return;
    await change(parentSelect, parent.energyUnitId);

    const expectedChildren = listEnergyUnits()
      .filter((unit) => unit.unitLevel === 'level2' && unit.parentEnergyUnitId === parent.energyUnitId)
      .map((unit) => unit.energyUnitName);
    expect(childSelect.disabled).toBe(false);
    expect([...childSelect.options].slice(1).map((option) => option.textContent)).toEqual(expectedChildren);
  });

  it('opens the shared energy ledger in device mode and carries the selected device context', async () => {
    await render('/data-management/energy-data?scope=device&deviceId=v11-device-62&new=1');

    expect(container.textContent).toContain('重点设备能源数据');
    const dialog = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('新增能源数据'));
    expect(dialog).toBeDefined();
    const scopeType = dialog?.querySelector('[aria-label="归属对象类型"]') as HTMLInputElement;
    expect(scopeType.value).toBe('重点设备');
    expect(scopeType.readOnly).toBe(true);
    const selects = [...(dialog?.querySelectorAll('select') ?? [])] as HTMLSelectElement[];
    expect(selects.some((select) => select.value === 'v11-device-62')).toBe(true);
    expect(dialog?.textContent).toContain('1#螺杆空压机');
    expect(dialog?.textContent).toContain('所属用能单元 空压系统');
    expect(dialog?.textContent).toContain('设备类型 空压设备');
    expect(dialog?.textContent).not.toContain('数据角色');
  });

  it('shows the populated device energy tab without opening a dialog', async () => {
    await render('/data-management/energy-data?scope=device&deviceId=v11-device-79&year=2026');

    expect(container.textContent).toContain('重点设备能源数据');
    expect(container.textContent).toContain('2#螺杆空压机');
    expect(container.querySelector('form')).toBeNull();
  });

  it('locks a functional subsystem device to its subsystem input energy', async () => {
    await render('/data-management/devices');
    const row = [...container.querySelectorAll('tr')].find((item) => item.textContent?.includes('余热发电机组')
      && [...item.querySelectorAll('button')].some((buttonItem) => buttonItem.textContent === '编辑'))!;
    await click([...row.querySelectorAll('button')].find((item) => item.textContent === '编辑')!);

    const form = [...container.querySelectorAll('form')].find((item) => item.textContent?.includes('编辑重点设备档案'))!;
    const energySelect = form.querySelectorAll('select')[1] as HTMLSelectElement;
    expect(energySelect.disabled).toBe(true);
    expect(energySelect.value).toBe('v11-energy-waste-heat');
    expect(form.textContent).toContain('继承该子系统的投入能源');
  });

  it('locks device energy entry to the selected device primary energy', async () => {
    await render('/data-management/energy-data?scope=device&deviceId=v11-device-79&year=2026&energyTypeId=v11-energy-electricity&recordId=v11-er-device-79');

    const dialog = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('设备能源品种按设备档案'));
    expect(dialog).toBeDefined();
    const energyTypeSelect = dialog?.querySelectorAll('select')[1] as HTMLSelectElement;
    expect(energyTypeSelect.disabled).toBe(true);
    expect(energyTypeSelect.value).toBe('v11-energy-electricity');
    expect(dialog?.textContent).toContain('不汇总至所属用能单元');
  });

  it('shows a configured recovery input in the locked subsystem energy field', async () => {
    await render('/data-management/energy-data?scopeLevel=二级用能单元&unitId=eu-waste-heat-power&new=1');
    const dialog = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('固定为该子系统的投入能源'));
    const energySelect = dialog?.querySelector('select') as HTMLSelectElement;
    expect(energySelect.disabled).toBe(true);
    expect(energySelect.value).toBe('v11-energy-waste-heat');
    expect([...energySelect.options].map((option) => option.value)).toEqual(['', 'v11-energy-waste-heat']);
  });

  it('shows a configured recovery input in the locked device energy field', async () => {
    await render('/data-management/energy-data?scope=device&deviceId=v11-device-81&new=1');
    const dialog = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('设备能源品种按设备档案'));
    const energySelect = dialog?.querySelectorAll('select')[1] as HTMLSelectElement;
    expect(energySelect.disabled).toBe(true);
    expect(energySelect.value).toBe('v11-energy-waste-heat');
    expect([...energySelect.options].map((option) => option.value)).toEqual(['', 'v11-energy-waste-heat']);
  });

  it('locks a supply system direct device to its archive energy in consumption', async () => {
    await render('/data-management/energy-data?scope=device&deviceId=v11-device-78&new=1');
    const dialog = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('设备能源品种按设备档案'));
    const energySelect = dialog?.querySelectorAll('select')[1] as HTMLSelectElement;
    expect(energySelect.disabled).toBe(true);
    expect(energySelect.value).toBe('v11-energy-electricity');
    expect([...energySelect.options].map((option) => option.value)).toEqual(['', 'v11-energy-electricity']);
  });

  it('restricts device consumption to its primary energy type at the save boundary', () => {
    const record = listV11EnergyRecords().find((item) => item.energyRecordId === 'v11-er-device-79')!;
    const invalidRecord = saveV11EnergyRecord({ ...record, energyTypeId: 'v11-energy-natural-gas' }, record.energyRecordId);
    expect(invalidRecord).toMatchObject({ ok: false });
    if (!invalidRecord.ok) expect(invalidRecord.error).toContain('主要能源品种一致');
    expect(listV11EnergyRecords().find((item) => item.energyRecordId === record.energyRecordId)?.energyTypeId).toBe('v11-energy-electricity');

    const device = listV11KeyDevices().find((item) => item.deviceId === 'v11-device-79')!;
    const invalidDeviceUpdate = saveV11KeyDevice({ ...device, mainEnergyTypeId: 'v11-energy-natural-gas' }, device.deviceId);
    expect(invalidDeviceUpdate).toMatchObject({ ok: false });
    if (!invalidDeviceUpdate.ok) expect(invalidDeviceUpdate.error).toContain('不能直接更改主要能源品种');
  });

  it('inherits functional subsystem input energy for its consumption and devices', () => {
    const unitRecord = listV11EnergyRecords().find((item) => item.energyRecordId === 'v11-er-51')!;
    const invalidUnitRecord = saveV11EnergyRecord({ ...unitRecord, energyTypeId: 'v11-energy-natural-gas' }, unitRecord.energyRecordId);
    expect(invalidUnitRecord).toMatchObject({ ok: false });
    if (!invalidUnitRecord.ok) expect(invalidUnitRecord.error).toContain('投入能源品种一致');

    const invalidDevice = saveV11KeyDevice({
      deviceName: '能源品种校验设备',
      deviceType: '加工设备',
      energyUnitId: 'eu-compressed-air',
      mainEnergyTypeId: 'v11-energy-natural-gas',
      outputBasis: '产量',
      remark: '',
    });
    expect(invalidDevice).toMatchObject({ ok: false });
    if (!invalidDevice.ok) expect(invalidDevice.error).toContain('投入能源品种一致');

    const matchingDevice = saveV11KeyDevice({
      deviceName: '空压系统新设备',
      deviceType: '空压设备',
      energyUnitId: 'eu-compressed-air',
      mainEnergyTypeId: 'v11-energy-electricity',
      outputBasis: '供气量',
      remark: '',
    });
    expect(matchingDevice.ok).toBe(true);
  });

  it('keeps device energy, targets and renames linked by stable device id', () => {
    const enterpriseBefore = buildBenchmarkDataset(2026).rows.find((row) =>
      row.objectTypeKey === 'enterprise')?.actual;
    const created = saveV11KeyDevice({
      deviceName: '生产设备A',
      deviceType: '加工设备',
      energyUnitId: 'eu-raw-material',
      mainEnergyTypeId: 'v11-energy-electricity',
      remark: '',
    });
    expect(created.ok).toBe(true);
    const device = listV11KeyDevices().find((item) => item.deviceName === '生产设备A');
    expect(device).toBeDefined();
    if (!device) return;

    const monthlyAmounts = Array.from({ length: 12 }, (_, index) => 100000 + index * 1000);
    const energy = saveV11EnergyRecord({
      year: 2026,
      energyRole: '能源消费',
      scopeLevel: '二级用能单元',
      scopeType: 'device',
      scopeId: device.deviceId,
      energyUnitId: device.energyUnitId,
      energyTypeId: 'v11-energy-electricity',
      entryMode: 'monthly',
      monthlyAmounts,
      annualAmount: 0,
    });
    expect(energy.ok).toBe(true);

    const target = saveBenchmarkTarget({
      objectType: 'device',
      objectId: device.deviceId,
      metricCode: 'electricity_consumption',
      year: 2026,
      energyUnitId: null,
      value: 1_200_000,
      metricName: '电力消费量',
      unit: 'kWh',
      direction: 'low',
    });
    expect(target.ok).toBe(true);

    const initialMetric = buildBenchmarkDataset(2026).rows.find((row) =>
      row.objectTypeKey === 'device' && row.objectId === device.deviceId);
    expect(initialMetric).toMatchObject({
      metricCode: 'device_template_missing',
      actual: 0,
      target: 0,
      targetConfigured: false,
      dataCompleteness: '12/12月',
    });
    expect(buildBenchmarkDataset(2026).rows.find((row) =>
      row.objectTypeKey === 'enterprise')?.actual).toBe(enterpriseBefore);

    const renamed = saveV11KeyDevice({ ...device, deviceName: '生产设备A（改名）' }, device.deviceId);
    expect(renamed.ok).toBe(true);
    const renamedMetric = buildBenchmarkDataset(2026).rows.find((row) =>
      row.objectTypeKey === 'device' && row.objectId === device.deviceId);
    expect(renamedMetric?.objectName).toBe('生产设备A（改名）');
    expect(renamedMetric?.actual).toBe(initialMetric?.actual);
    expect(renamedMetric?.target).toBe(initialMetric?.target);

    const blocked = deleteV11KeyDevice(device.deviceId);
    expect(blocked).toMatchObject({ ok: false });
    expect(blocked.error).toContain('能源数据');
    expect(blocked.error).toContain('指标目标');
    const inspection = inspectV11KeyDeviceDeletion(device.deviceId);
    expect(inspection).toMatchObject({ ok: false });
    if (!inspection.ok) {
      expect(inspection.references.energyRecordCount).toBeGreaterThan(0);
      expect(inspection.references.benchmarkTargetCount).toBeGreaterThan(0);
    }

    const record = listV11EnergyRecords().find((item) =>
      item.scopeType === 'device' && item.scopeId === device.deviceId);
    expect(record).toMatchObject({
      scopeType: 'device',
      scopeId: device.deviceId,
      scopeLevel: '二级用能单元',
      energyUnitId: device.energyUnitId,
    });
    if (record) expect(deleteV11EnergyRecord(record.energyRecordId).ok).toBe(true);
    expect(deleteV11KeyDevice(device.deviceId)).toMatchObject({ ok: false });
  });

  it('separates conversion and external records without analysis duplication', async () => {
    await render('/data-management/energy-data?tab=conversion');
    expect(container.querySelector('[aria-label="前三列字段继承自用能单元管理中的动力中心"]')).toBeTruthy();
    expect(container.textContent).toContain('用能单元、能源关系、产出能源继承自“用能单元”中的动力中心配置');
    expect([...container.querySelectorAll('section[aria-label="用能单元数据"] th')].map((el) => el.textContent)).toEqual(['用能单元（动力中心）', '能源关系', '产出能源', '年份', '年度能源投入', '年度产出', '年度损失', '操作']);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.querySelectorAll('table')).toHaveLength(2);
    expect(container.querySelector('section[aria-label="对外供能台账"] h2')?.textContent).toBe('外供记录');
    expect(container.textContent).toContain('锅炉系统');
    expect(container.querySelector('section[aria-label="对外供能台账"]')?.textContent).toContain('蒸汽');
    expect(container.textContent).not.toContain('流量（tce）');
    const row = [...container.querySelectorAll('tr')].find((el) => el.textContent?.includes('锅炉系统'))!;
    await click([...row.querySelectorAll('button')].find((el) => el.textContent === '编辑')!);
    expect(container.querySelector('[data-inline-editor], [role="dialog"]')?.textContent).not.toContain('外供');
    expect(container.querySelector('[data-inline-editor], [role="dialog"]')?.textContent).not.toContain('设置数据来源');
  });

  it('limits external supply sources to configured conversion outputs', async () => {
    await render('/data-management/energy-data?tab=conversion');
    await click(button('登记外供'));
    const source = container.querySelector<HTMLSelectElement>('[aria-label="供能来源"]')!;
    expect(source.querySelectorAll('optgroup')).toHaveLength(0);
    expect(source.textContent).not.toContain('企业能源消费');
    expect(source.textContent).not.toContain('用能单元转换与回收产出');
    expect(source.textContent).not.toContain('动力中心 /');
    expect(source.textContent).not.toContain('· 电力');
    expect(source.textContent).toContain('锅炉系统');
    expect(source.textContent).toContain('余热发电机组');
    expect(source.textContent).toContain('余热回收利用系统');
  });

  it('opens missing-data entry for an inherited unit without a separate source manager', async () => {
    await render('/data-management/energy-data?tab=conversion&year=2027');
    const row = [...container.querySelectorAll('tr')].find((el) => el.textContent?.includes('锅炉系统'))!;
    await click([...row.querySelectorAll('button')].find((el) => el.textContent === '编辑')!);
    expect(container.querySelector('[data-inline-editor], [role="dialog"]')?.textContent).toContain('补数据');
    expect(container.querySelector<HTMLInputElement>('[aria-label="用能单元"]')?.readOnly).toBe(true);
    expect(container.querySelector('[aria-label="记录用途"]')).toBeNull();
    expect(container.textContent).toContain('投入数据来源');
    expect(container.textContent).toContain('产出能源');
    expect(container.querySelector('[aria-label="产出数据来源"]')).toBeNull();
    expect(container.textContent).not.toContain('选择业务路径');
  });

  it('keeps recovery deep links on the shared maintenance page', async () => {
    await render('/data-management/energy-data?tab=recovery');
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.textContent).toContain('余热回收利用系统');
    expect(container.textContent).toContain('锅炉系统');
    expect(container.textContent).not.toContain('关联用能单元');
    expect(container.textContent).toContain('登记外供');
  });

  it('maintains missing recovery input in the original source ledger and returns to conversion details', async () => {
    const source = listV11EnergyRecords().find((row) => row.energyRecordId === 'v11-er-recovery-device-70')!;
    expect(saveV11EnergyRecord({ ...source, monthlyReportedMonths: Array.from({ length: 12 }, (_, i) => i !== 5) }, source.energyRecordId).ok).toBe(true);
    await render('/data-management/energy-data?tab=recovery');
    const row = [...container.querySelectorAll('tr')].find((el) => el.textContent?.includes('余热回收利用系统'))!;
    await click([...row.querySelectorAll('button')].find((el) => el.textContent === '编辑')!);
    await click(button('补充数据'));
    await click(button('编辑'));
    const field = container.querySelector('[aria-label="6月能源数量"]') as HTMLInputElement;
    await change(field, '1600');
    await click(button('保存'));
    expect(listV11EnergyRecords().find((el) => el.energyRecordId === 'v11-er-recovery-device-70')?.monthlyAmounts[5]).toBe(1600);
    expect(container.querySelector('[data-inline-editor], [role="dialog"]')?.textContent).toContain('1,600');
  });

  it('keeps unit details independent of device names', async () => {
    const device = listV11KeyDevices().find((item) => item.deviceId === 'v11-device-81')!;
    saveV11KeyDevice({ ...device, deviceName: '余热发电设备（改名）' }, device.deviceId);
    await render('/data-management/energy-data?tab=conversion');
    const row = [...container.querySelectorAll('tr')].find((el) => el.textContent?.includes('余热发电机组'))!;
    await click([...row.querySelectorAll('button')].find((el) => el.textContent === '编辑')!);
    expect(container.textContent).not.toContain('余热发电设备（改名）');
    expect(container.querySelector('[data-inline-editor], [role="dialog"]')?.textContent).toContain('产出（kWh）');
  });

  it('keeps V11 records centrally mutable with stable IDs and monthly values', () => {
    const originalTypeCount = listV11EnergyTypes().length;
    const originalRecordCount = listV11EnergyRecords().length;
    const originalCostCount = listV11EnergyCosts().length;
    const typeId = listV11EnergyTypes()[0].energyTypeId;

    const recordResult = saveV11EnergyRecord({
      year: 2021,
      energyRole: '能源消费',
      scopeLevel: '企业',
      energyUnitId: null,
      energyTypeId: typeId,
      entryMode: 'annual',
      monthlyAmounts: [],
      annualAmount: 100,
    });
    const costResult = saveV11EnergyCost({
      year: 2021,
      energyTypeId: typeId,
      monthlyCosts: Array(12).fill(10),
    });

    expect(recordResult.ok).toBe(true);
    expect(costResult.ok).toBe(true);
    expect(listV11EnergyRecords()).toHaveLength(originalRecordCount + 1);
    expect(listV11EnergyCosts()).toHaveLength(originalCostCount + 1);
    expect(listV11EnergyTypes()).toHaveLength(originalTypeCount);
    expect(listV11EnergyRecords().at(-1)?.energyRecordId).toMatch(/^v11-er-/);
  });

  it('supports partial monthly readings with an annual supplemental total without fabricating missing months', () => {
    const typeId = listV11EnergyTypes()[0].energyTypeId;
    const saved = saveV11EnergyRecord({
      year: 2021,
      energyRole: '能源消费',
      scopeLevel: '企业',
      energyUnitId: null,
      energyTypeId: typeId,
      entryMode: 'monthly',
      monthlyAmounts: [10, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      monthlyReportedMonths: [true, true, false, false, false, false, false, false, false, false, false, false],
      annualAmount: 100,
    });

    expect(saved).toMatchObject({ ok: true });
    const savedRecord = listV11EnergyRecords().at(-1);
    expect(savedRecord?.monthlyReportedMonths).toEqual([true, true, false, false, false, false, false, false, false, false, false, false]);
    expect(savedRecord && v11EnergyRecordAnnualAmount(savedRecord)).toBe(100);

    const invalid = saveV11EnergyRecord({
      year: 2020,
      energyRole: '能源消费',
      scopeLevel: '企业',
      energyUnitId: null,
      energyTypeId: typeId,
      entryMode: 'monthly',
      monthlyAmounts: [60, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      monthlyReportedMonths: [true, true, false, false, false, false, false, false, false, false, false, false],
      annualAmount: 100,
    });
    expect(invalid).toMatchObject({ ok: false });
    if (!invalid.ok) expect(invalid.error).toContain('年度总量不能小于已填报月份合计');
  });

  it('validates conversion balance and stores conversion records with stable IDs', () => {
    const originalCount = listV11ConversionOutputs().length;
    const invalid = saveV11ConversionOutput({
      year: 2026,
      recordType: '余热发电',
      conversionEnergyUnitId: 'eu-waste-heat-power',
      inputMode: 'recovery',
      outputAnalysisCategory: '电力',
      outputEnergyTypeId: 'v11-energy-electricity',
      outputEnergyName: '电力',
      outputUnit: 'kWh',
      outputAmount: 100,
      internalAmount: 80,
      externalAmount: 10,
      lossAmount: 0,
    });
    expect(invalid).toMatchObject({ ok: false });
    expect(listV11ConversionOutputs()).toHaveLength(originalCount);

    expect(listV11ConversionOutputs()).toHaveLength(originalCount);
  });

  it('validates conversion source references before they enter the flow dataset', () => {
    const invalidYear = saveV11ConversionOutput({
      year: 2025,
      recordType: '锅炉产汽/产热',
      conversionEnergyUnitId: 'eu-gas-boiler',
      inputMode: 'linked',
      inputEnergyRecordId: 'v11-er-36',
      outputAnalysisCategory: '热力',
      outputEnergyTypeId: 'v11-energy-steam',
      outputEnergyName: '蒸汽',
      outputUnit: 'GJ',
      outputAmount: 100,
      internalAmount: 100,
      externalAmount: 0,
      lossAmount: 0,
    });
    expect(invalidYear).toMatchObject({ ok: false });
    if (!invalidYear.ok) expect(invalidYear.error).toContain('同一年度');

    const invalidNegative = saveV11ConversionOutput({
      year: 2027,
      recordType: '余热发电',
      conversionEnergyUnitId: 'eu-waste-heat-power',
      inputMode: 'recovery',
      outputAnalysisCategory: '电力',
      outputEnergyTypeId: 'v11-energy-electricity',
      outputEnergyName: '电力',
      outputUnit: 'kWh',
      outputAmount: 100,
      internalAmount: -1,
      externalAmount: 101,
      lossAmount: 0,
    });
    expect(invalidNegative).toMatchObject({ ok: false });
    if (!invalidNegative.ok) expect(invalidNegative.error).toContain('不能为负数');
  });

  it('keeps product output as a product dimension linked by stable productId', async () => {
    const products = listProducts();
    const productOutputs = listV11OperationMetrics().filter((record) => record.metricCode === 'product_output' && record.productId !== null);

    expect(products.map((product) => product.productName)).toEqual(['产品A', '产品B', '产品C']);
    expect(productOutputs.every((record) => record.metricName === '产品产量')).toBe(true);
    expect(productOutputs.every((record) => record.metricCategory === '产量指标')).toBe(true);
    expect(productOutputs.every((record) => products.some((product) => product.productId === record.productId))).toBe(true);
    expect(productOutputs.filter((record) => record.productId === 'product-b')).toHaveLength(10);
    expect(productOutputs.some((record) => record.energyUnitId === null)).toBe(false);

    await render('/data-management/operations');
    expect([...container.querySelectorAll('th')].map((item) => item.textContent)).toEqual([
      '归属范围',
      '指标类别',
      '指标名称',
      '产品',
      '单位',
      '年度值',
      '年份',
      '操作',
    ]);
    expect(container.textContent).toContain('产品A');
    expect(container.textContent).toContain('产品B');
    expect(container.textContent).toContain('产品C');
    expect(container.textContent).toContain('全厂');
    expect(container.textContent).toContain('产量指标可在企业、一级或二级用能单元层级维护');
    expect(container.textContent).not.toContain('产量与业务量');
    expect(container.textContent).not.toContain('熟料产量');
    expect(container.textContent).not.toContain('水泥产量');

    await click(button('全厂'));
    await click(button('新增运营数据'));
    let dialog = container.querySelector('form');
    expect(dialog?.textContent).toContain('新增运营数据');
    let selects = [...(dialog?.querySelectorAll('select') ?? [])] as HTMLSelectElement[];
    await change(selects[1], '产品产量');
    dialog = container.querySelector('form');
    selects = [...(dialog?.querySelectorAll('select') ?? [])] as HTMLSelectElement[];
    const productSelect = selects.find((select) => [...select.options].some((option) => option.value === 'product-b'));
    const scopeSelect = dialog?.querySelector('[aria-label="运营数据归属层级"]') as HTMLInputElement;
    expect(productSelect).toBeDefined();
    expect(scopeSelect).toBeDefined();
    expect(scopeSelect.value).toBe('企业');
    expect([...(dialog?.querySelectorAll('input[readonly]') ?? [])].map((input) => (input as HTMLInputElement).value)).toContain('全厂');
    const saved = saveV11OperationMetric({
      year: 2026,
      scopeLevel: '企业',
      energyUnitId: null,
      metricCategory: '产量指标',
      aggregationMethod: '月度求和',
      metricCode: 'product_output',
      productId: 'product-b',
      metricName: '产品产量',
      metricUnit: 't',
      entryMode: 'monthly',
      monthlyValues: Array(12).fill(100),
      annualValue: 0,
    });
    expect(saved).toMatchObject({ ok: false });
    if (!saved.ok) expect(saved.error).toContain('只能维护一款主产品产量');
  });

  it('defaults enterprise product output to one main product', async () => {
    await render('/data-management/operations');
    await click(button('全厂'));
    await click(button('新增运营数据'));
    const dialog = container.querySelector('form');
    const productSelect = [...(dialog?.querySelectorAll('select') ?? [])].find((select) => select.options.namedItem('产品A') || [...select.options].some((option) => option.textContent === '产品A')) as HTMLSelectElement;
    expect(productSelect?.value).toBe('product-a');
    expect(productSelect?.disabled).toBe(true);
    expect(dialog?.textContent).toContain('主产品');
    expect(dialog?.textContent).toContain('默认按主产品录入');
  });

  it('uses the queried year for new operation records and keeps tab counts in sync with filters', async () => {
    await render('/data-management/operations');
    const year = container.querySelector('select') as HTMLSelectElement;
    await change(year, '2025');
    await click(button('查询'));
    expect(container.textContent).toContain('层级总览（9）');

    await click(button('全厂'));
    await click(button('新增运营数据'));
    expect(container.querySelector('form')?.textContent).toContain('2025年度');
  });

  it('keeps the operation overview actions read-only', async () => {
    await render('/data-management/operations');
    const actionLabels = [...container.querySelectorAll('tbody tr[class*="scopeRecordRow"]')]
      .map((row) => [...row.querySelectorAll('td:last-child button')].map((item) => item.textContent));

    expect(actionLabels.length).toBeGreaterThan(0);
    expect(actionLabels.every((labels) => labels.length === 1 && labels[0] === '查看')).toBe(true);
  });

  it('opens operation data at the requested scope without opening a new-record dialog', async () => {
    await render('/data-management/operations?year=2026&scopeLevel=企业');
    expect(button('全厂').className).toContain('activeLevel');
    expect(container.textContent).toContain('工业增加值');
    expect(container.textContent).toContain('工业总产值');
    expect(container.querySelector('form')).toBeNull();
  });

  it('opens a requested level-one unit without opening a new-record dialog', async () => {
    await render('/data-management/operations?year=2026&scopeLevel=一级用能单元');
    const unitTab = [...container.querySelectorAll('button')].find((item) => item.textContent?.startsWith('一级用能单元（'));
    expect(unitTab?.className).toContain('activeLevel');
    expect(container.textContent).toContain('生产车间A');
    expect(container.textContent).toContain('生产车间B');
    expect(container.textContent).toContain('产品产量');
    expect(container.querySelector('form')).toBeNull();
  });

  it('shows one operation row per product and prefers monthly data over annual duplicates', async () => {
    await render('/data-management/operations?year=2026&scopeLevel=一级用能单元');
    const productARows = [...container.querySelectorAll('tbody tr')]
      .filter((row) => row.textContent?.includes('产品产量') && row.textContent?.includes('产品A'));
    const productBRows = [...container.querySelectorAll('tbody tr')]
      .filter((row) => row.textContent?.includes('产品产量') && row.textContent?.includes('产品B'));

    expect(productARows).toHaveLength(1);
    expect(productBRows).toHaveLength(2);
    expect(productARows[0].textContent).toContain('956,700');
  });

  it('places product allocation on production-unit groups only', async () => {
    await render('/data-management/operations?year=2026&scopeLevel=一级用能单元');
    const productionGroup = [...container.querySelectorAll('tr[class*="scopeGroupRow"]')]
      .find((row) => row.textContent?.includes('生产车间A'))!;
    const officeGroup = [...container.querySelectorAll('tr[class*="scopeGroupRow"]')]
      .find((row) => row.textContent?.includes('办公区域'))!;

    expect([...productionGroup.querySelectorAll('button')].map((item) => item.textContent)).toEqual(['＋ 新增', '配置']);
    expect(officeGroup.textContent).not.toContain('配置');
    expect([...container.querySelectorAll('tr')].filter((row) => row.textContent?.includes('产品产量') && row.textContent?.includes('配置'))).toHaveLength(0);
  });

  it('uses the configured energy-unit tree when assigning operation data and key devices', async () => {
    const parent = listEnergyUnits().find((unit) => unit.unitLevel === 'level1');
    expect(parent).toBeDefined();
    if (!parent) return;
    const expectedChildren = listEnergyUnits()
      .filter((unit) => unit.unitLevel === 'level2' && unit.parentEnergyUnitId === parent.energyUnitId)
      .map((unit) => unit.energyUnitName);

    await render('/data-management/operations');
    expect([...container.querySelectorAll('button')].some((item) => item.textContent?.startsWith('二级用能单元（'))).toBe(false);

    await render('/data-management/devices');
    await click(button('新增重点设备'));
    const deviceScopeLevel = container.querySelector('[aria-label="重点设备归属层级"]') as HTMLSelectElement;
    await change(deviceScopeLevel, '二级用能单元');
    const deviceParent = container.querySelector('[aria-label="重点设备所属一级用能单元"]') as HTMLSelectElement;
    const deviceChild = container.querySelector('[aria-label="重点设备所属用能单元"]') as HTMLSelectElement;
    expect(deviceChild.disabled).toBe(true);
    await change(deviceParent, parent.energyUnitId);
    expect([...deviceChild.options].slice(1).map((option) => option.textContent)).toEqual(expectedChildren);
  });

  it('shows the device output basis in the key-device list', async () => {
    await render('/data-management/devices');
    expect(container.textContent).toContain('设备产出口径');
    expect(container.textContent).toContain('加工件产量');
  });
});
