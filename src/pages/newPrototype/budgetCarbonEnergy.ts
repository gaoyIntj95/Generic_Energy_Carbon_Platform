import { getCarbonFactorV4 } from '../../mocks/carbonAccountingV4Mock';
import { listV11EnergyRecords, listV11EnergyTypes, listV11ExternalSupplyRecords, v11RecordScopeType } from '../../mocks/dataManagementV11Store';
import type { CarbonMonthlyBasis } from '../../modules/energy-efficiency/budgetAnalysis';

const rules = [
  { energy: 'v11-energy-coal', factor: 'pf-coal', input: 't', denominator: 't', scale: 1 },
  { energy: 'v11-energy-natural-gas', factor: 'pf-ng', input: 'Nm³', denominator: 'Nm³', scale: 1 },
  { energy: 'v11-energy-electricity', factor: 'pf-power', input: 'kWh', denominator: 'MWh', scale: 0.001 },
  { energy: 'v11-energy-steam', factor: 'pf-heat', input: 'GJ', denominator: 'GJ', scale: 1 },
];

export function readMonthlyCarbonFromEnergy(year: number, closedMonths: number, energyUnitId: string | null = null): CarbonMonthlyBasis | undefined {
  if (closedMonths === 0) return undefined;
  const scopeName = energyUnitId ? '用能单元' : '企业级';
  const records = listV11EnergyRecords().filter((row) => row.energyUnitId === energyUnitId
    && v11RecordScopeType(row) === (energyUnitId ? 'energyUnit' : 'enterprise')
    && row.energyRole === '能源消费' && (row.year === year || row.year === year - 1));
  const exports = listV11ExternalSupplyRecords();
  const types = new Map(listV11EnergyTypes(year).map((item) => [item.energyTypeId, item]));
  const historicalTypes = new Map(listV11EnergyTypes(year - 1).map((item) => [item.energyTypeId, item]));
  const omissions: string[] = [];
  const sources: string[] = [];
  const currentRows = records.filter((row) => row.year === year);
  const historicalRows = records.filter((row) => row.year === year - 1);
  const excluded = currentRows.filter((row) => !rules.some((rule) => rule.energy === row.energyTypeId));
  if (excluded.length) omissions.push('本轮未纳入以下能源消费品种：' + [...new Set(excluded.map((row) => types.get(row.energyTypeId)?.energyTypeName ?? row.energyTypeId))].join('、') + '。');
  const series = rules.flatMap((rule) => {
    const current = currentRows.filter((row) => row.energyTypeId === rule.energy);
    const previous = historicalRows.filter((row) => row.energyTypeId === rule.energy);
    const name = types.get(rule.energy)?.energyTypeName ?? rule.energy;
    if (!current.length && !previous.length) return [];
    if (energyUnitId && rule.factor === 'pf-heat') {
      if (current.length) omissions.push(name + '无法区分外购与自产，未纳入单元估算。');
      return [];
    }
    const factor = getCarbonFactorV4(rule.factor);
    const unit = factor?.unit.match(/^(kg|t)CO₂e?\/(.+)$/);
    const value = Number(factor?.value.trim().match(/^(?:折算因子\s*)?(\d+(?:\.\d+)?)$/)?.[1]);
    const factorYear = Number(factor?.version.match(/^(20\d{2})年度$/)?.[1]);
    if (current.length !== 1 || current[0].entryMode !== 'monthly' || types.get(rule.energy)?.measurementUnit !== rule.input
      || !factor || !factor.version.trim() || !factor.selectable || (Number.isFinite(factorYear) && factorYear !== year)
      || unit?.[2] !== rule.denominator || !Number.isFinite(value) || value <= 0) {
      omissions.push(name + '缺少唯一的' + scopeName + '月度用量或匹配的排放因子，未纳入估算。');
      return [];
    }
    const rate = rule.scale * value / (unit[1] === 'kg' ? 1000 : 1);
    const measure = (row: typeof records[number], month: number) => {
      const amount = row.monthlyAmounts[month];
      if (row.entryMode !== 'monthly' || !Number.isFinite(amount) || amount < 0 || !(row.monthlyReportedMonths?.[month] ?? amount > 0)) return null;
      const linked = exports.filter((item) => item.inputEnergyRecordId === row.energyRecordId && item.year === row.year);
      let net = amount;
      for (const item of linked) {
        const out = item.monthlyAmounts?.[month];
        if ((item.unit && item.unit !== rule.input) || out === undefined || !Number.isFinite(out) || out < 0
          || !(item.monthlyReported?.[month] ?? out > 0)) return null;
        net -= out;
      }
      return net < 0 ? null : net;
    };
    sources.push(`${name}（${factor.name}，${factor.version}，${value} ${factor.unit}）`);
    const actual = Array.from({ length: 12 }, (_, month) => month < closedMonths ? measure(current[0], month) : null);
    const earlier = Array.from({ length: 12 }, (_, month) => previous.length === 1 && historicalTypes.get(rule.energy)?.measurementUnit === rule.input
      ? measure(previous[0], month) : null);
    const missingMonths = actual.slice(0, closedMonths).flatMap((amount, index) => amount === null ? [index + 1] : []);
    if (missingMonths.length) omissions.push(`${name}在${missingMonths.join('、')}月缺少可用消费量或同源外供量。`);
    if (earlier.some((amount) => amount === null)) omissions.push(`${name}的上年月度用量不完整或单位不匹配。`);
    return [{ id: rule.energy, name, activity: { unit:rule.input, rate, factorVersion:factor.version, actual, previous:earlier },
      actual:actual.map(v=>v===null ? null : v*rate),previous:earlier.map(v=>v===null ? null : v*rate) }];
  });
  if (!series.length && !omissions.length) return undefined;
  const total = (key: 'actual' | 'previous') => Array.from({ length: 12 }, (_, month) => {
    const values = series.map((item) => item[key][month]);
    return values.length && values.every((value) => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null;
  });
  return {
    actual: total('actual'), previous: total('previous'), coverage: 'energy-related', omissions, activitySources: series,
    source: sources.length ? scopeName + '能源消费月度实物量。因子包括' + sources.join('、') + '。' : scopeName + '能源消费台账暂无可计算来源。',
    historySource: sources.length ? '使用相同能源品种和本轮排放因子重算上年各月，消除因子变动对同期比例的影响。' : '',
  };
}
