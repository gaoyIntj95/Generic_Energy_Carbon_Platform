import { importSheets, type ImportItem, type ImportReport } from '../../src/modules/data-management/energyImport.ts';
import { sumImportAmounts } from '../../src/modules/data-management/importAmounts.ts';

const legacyNotices = [
  '计量边界与厂内可供依据尚需核对；保存不代表能源已平衡',
  '投入来源及能量关系仍需核对；保存不代表已平衡',
];

// Read old local records without presenting an unimplemented check as missing data.
export function withCheckScope<T extends ImportItem>(item: T): T {
  const uncheckedRules = item.kind === 'consumption' && item.attributes['层级'] !== '企业'
    ? ['计量边界与厂内可供量'] : item.kind === 'conversion' ? ['完整投入产出与能量平衡'] : [];
  return { ...item, uncheckedRules, ...(item.status === 'verify' && legacyNotices.includes(item.issue ?? '')
    ? { status: 'ready', issue: undefined, issueKind: undefined } : {}) };
}

function periodLabel(item: ImportItem) {
  if (!item.data) return item.kind === 'allocation' ? '产品能源分配（无月份数量）' : null;
  if (item.data.annualOnly) return '年度单值（不累加月份）';
  const months = item.data.months.flatMap((value, index) => value === null ? [] : [index + 1]);
  const spans: string[] = [];
  for (let i = 0; i < months.length; i++) {
    const start = months[i]; let end = start;
    while (months[i + 1] === end + 1) end = months[++i];
    spans.push(start === end ? `${start}` : `${start}—${end}`);
  }
  return (spans.length ? `${spans.join('、')}月` : '无月度填报') + (item.data.annual !== undefined ? '，另有年度补录' : '');
}

export function buildImportReport(items: ImportItem[], original: ImportItem[], requirements: string[], excluded: string[], relatedRecords: ImportItem[] = items): ImportReport {
  const active = items.filter(item => item.action !== 'skip');
  const byKey = new Map(relatedRecords.map(item => [item.key, item]));
  const blocked = active.filter(item => item.status === 'blocked');
  const unresolved = active.filter(item => item.status === 'pending');
  const missing = active.filter(item => item.status === 'verify');
  const hasReferences = active.some(item => item.refs.length > 0);
  const relationProblems = active.filter(item => item.refs.some(ref => !byKey.has(ref.key) || ['blocked', 'pending'].includes(byKey.get(ref.key)!.status)));
  const unitScope = active.filter(item => item.uncheckedRules?.includes('计量边界与厂内可供量'));
  const conversionScope = active.filter(item => item.uncheckedRules?.includes('完整投入产出与能量平衡'));
  const counts = new Map<string, number>();
  original.forEach(item => { const label = periodLabel(item); if (label) counts.set(label, (counts.get(label) ?? 0) + 1); });
  const masterKinds = new Set(['energy', 'unit', 'device', 'product']);
  const duplicates = new Map<string, number>(); original.forEach(item => duplicates.set(item.key, (duplicates.get(item.key) ?? 0) + 1));
  const quantities: ImportReport['quantities'] = original.filter(item => item.data && (
    item.kind === 'cost' || item.kind === 'conversion' || item.kind === 'metric' || (item.kind === 'consumption' && item.attributes['层级'] === '企业')
  )).map(item => {
    const data = item.data!; const filled = data.months.filter((n): n is number => n !== null);
    const scope = item.kind === 'consumption' ? '企业外部购入' : item.kind === 'cost' ? '企业能源成本'
      : item.kind === 'conversion' ? '供能子系统产出' : item.attributes['层级'] === '企业' ? '企业' : `${item.attributes['层级']} / ${item.attributes['对象']}`;
    return { id: item.id, label: item.kind === 'consumption' || item.kind === 'cost' ? String(item.attributes['能源'])
      : item.kind === 'conversion' ? `${item.attributes['供能子系统']} / ${item.attributes['产出能源']}`
      : item.attributes['指标'] === '产品产量' ? String(item.attributes['产品']) : String(item.attributes['指标']),
    scope, unit: data.unit, monthly: filled.length ? sumImportAmounts(filled) : null, months: filled.length,
    annual: data.annual, annualOnly: Boolean(data.annualOnly), invalid: item.errors.length > 0 || duplicates.get(item.key)! > 1 || !data.unit };
  });
  return {
    masters: [['energy', '能源品种'], ['unit', '用能单元'], ['device', '重点设备'], ['product', '产品']].map(([kind, label]) => ({ label, names: original.filter(item => item.kind === kind).map(item => item.object) })).filter(group => group.names.length),
    categories: importSheets.flatMap(name => {
      const rows = original.filter(item => item.category === name);
      return rows.length ? [{ name, masters: rows.filter(item => masterKinds.has(item.kind)).length, facts: rows.filter(item => !masterKinds.has(item.kind)).length, included: rows.filter(item => !excluded.includes(item.id)).length }] : [];
    }),
    periods: [...counts].map(([label, count]) => ({ label, count })), quantities,
    checks: [
      { id: 'template', title: '模板结构与年度', result: 'passed', message: '已读取受支持的八表结构并核对文件年度。', affectedIds: [] },
      { id: 'values', title: '填写内容与业务约束', result: blocked.length || requirements.length ? 'needs_action' : active.length ? 'passed' : 'not_applicable', message: blocked.length || requirements.length ? `发现 ${blocked.length} 条阻断记录、${requirements.length} 个批次问题，请按下方原因处理。` : active.length ? '已检查必要字段、数值、单位、年度值、重复及适用的产品和外供约束。' : '本次没有需要保存的变更。', affectedIds: blocked.map(item => item.id) },
      { id: 'references', title: '对象与必要引用', result: relationProblems.length ? 'needs_action' : hasReferences ? 'passed' : 'not_applicable', message: relationProblems.length ? `${relationProblems.length} 条记录的必要资料缺失或尚未确认。` : hasReferences ? '已按完整归属路径及业务身份建立必要关联。' : '本次拟保存内容没有需要检查的跨记录引用。', affectedIds: relationProblems.map(item => item.id) },
      { id: 'differences', title: '已有值差异', result: unresolved.length ? 'needs_action' : 'passed', message: unresolved.length ? `${unresolved.length} 条记录需要明确采用文件值或系统值。` : '当前拟保存范围没有未处理的已有值差异；相同内容跳过。', affectedIds: unresolved.map(item => item.id) },
      ...(missing.length ? [{ id: 'missing', title: '可后补资料', result: 'needs_data' as const, message: `${missing.length} 条记录存在具体缺项，可先保存，缺项与补充方式见下方。`, affectedIds: missing.map(item => item.id) }] : []),
      ...(unitScope.length ? [{ id: 'metering', title: '计量边界与厂内可供量', result: 'not_checked' as const, message: `涉及 ${unitScope.length} 条单元或设备消费记录，当前服务尚未实现此项检查，不代表文件缺资料；允许按现有规则保存，但不能据此认定能源已平衡。`, affectedIds: unitScope.map(item => item.id) }] : []),
      ...(conversionScope.length ? [{ id: 'balance', title: '完整投入产出与能量平衡', result: 'not_checked' as const, message: `涉及 ${conversionScope.length} 条能源转换记录，当前服务尚未实现此项检查；已执行的外供和损失超量检查不等于完整能量平衡。`, affectedIds: conversionScope.map(item => item.id) }] : []),
    ],
  };
}
