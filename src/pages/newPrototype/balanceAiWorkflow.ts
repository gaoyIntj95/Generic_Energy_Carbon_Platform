import { listEnergyUnits, DEMO_ORGANIZATION_ID, DEMO_ORGANIZATION_NAME } from '../../mocks/energyUnitMockStore';
import { listV11EnergyRecords, listV11EnergyTypes, listV11KeyDevices, v11RecordScopeType } from '../../mocks/dataManagementV11Store';
import type { AssetAiEvidence } from './AssetAiAnalysis';

export interface BalanceAiObject {
  id: string;
  name: string;
  kind: string;
  parent: string;
  evidence: AssetAiEvidence[];
  gaps: string[];
}
export interface BalanceAiSupplement {
  finding: string;
  text: string;
  source: string;
  provider: string;
  confirmation: string;
  relation: 'background' | 'conflict' | 'unavailable';
  objectId: string;
  period: string;
}

// Direct business identities only: never roll up children or borrow a parent's meter.
export function buildBalanceAiObjects(year: number, grain: 'month' | 'year', month: number): BalanceAiObject[] {
  const units = listEnergyUnits(year).filter((unit) => unit.organizationId === DEMO_ORGANIZATION_ID);
  const descriptors = [
    { id: 'enterprise', name: DEMO_ORGANIZATION_NAME, kind: '全企业', parent: '—' },
    ...units.map((unit) => ({ id: unit.energyUnitId, name: unit.energyUnitName, kind: unit.unitLevel === 'level1' ? '一级用能单元' : '二级用能单元', parent: units.find((parent) => parent.energyUnitId === unit.parentEnergyUnitId)?.energyUnitName ?? DEMO_ORGANIZATION_NAME })),
    ...listV11KeyDevices(year).filter((device) => units.some((unit) => unit.energyUnitId === device.energyUnitId)).map((device) => ({ id: device.deviceId, name: device.deviceName, kind: '设备', parent: units.find((unit) => unit.energyUnitId === device.energyUnitId)!.energyUnitName })),
  ];
  return descriptors.map((object) => {
    const records = listV11EnergyRecords().filter((record) => record.year === year && record.energyRole === '能源消费' && (
      object.id === 'enterprise' ? v11RecordScopeType(record) === 'enterprise'
        : object.kind === '设备' ? v11RecordScopeType(record) === 'device' && record.scopeId === object.id
          : v11RecordScopeType(record) !== 'device' && record.energyUnitId === object.id
    ));
    const gaps: string[] = [];
    const evidence = records.map((record) => {
      const type = listV11EnergyTypes(year).find((item) => item.energyTypeId === record.energyTypeId);
      const months = grain === 'month' ? [month] : Array.from({ length: 12 }, (_, index) => index + 1);
      const reported = months.filter((value) => record.entryMode === 'monthly' && (record.monthlyReportedMonths?.[value - 1] ?? Number.isFinite(record.monthlyAmounts[value - 1])));
      const missing = months.filter((value) => !reported.includes(value));
      const value = grain === 'year' && record.entryMode === 'annual' ? record.annualAmount : reported.length ? reported.reduce((sum, value) => sum + record.monthlyAmounts[value - 1], 0) : null;
      if (missing.length && !(grain === 'year' && record.entryMode === 'annual')) gaps.push(`${type?.energyTypeName ?? record.energyTypeId}：${missing.join('、')}月未填报，不能判断完整期间消费量。`);
      return { label: `${type?.energyTypeName ?? record.energyTypeId}消费记录`, value: value === null ? '未填报' : `${value.toLocaleString('zh-CN')} ${type?.measurementUnit ?? '单位待核实'}`, note: `数据管理 → 能源数据；记录 ${record.energyRecordId}；${year}年；${record.entryMode === 'annual' ? '年度补录，不代表逐月实测' : `已填报月份 ${reported.join('、') || '无'}`}；原型台账，审核与实际计量来源未核实` };
    });
    if (!records.length) gaps.push('未找到该对象直接关联的能源消费记录，不能判断其消费量与能效；请能源数据负责人核对对象、期间及计量记录。');
    return { ...object, evidence, gaps };
  });
}

export function validateBalanceSupplement(supplement: BalanceAiSupplement, objectId: string, period: string) {
  if (supplement.objectId !== objectId || supplement.period !== period) return '补证对象或期间与当前分析不一致，请修正后重新提交。';
  if (!supplement.finding) return '请选择补证关联的发现。';
  if (supplement.relation !== 'unavailable' && (!supplement.text.trim() || !supplement.source.trim() || !supplement.provider.trim())) return '请填写补充说明、材料来源及提供角色。';
  return '';
}
