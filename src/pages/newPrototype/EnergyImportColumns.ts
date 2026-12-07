import type { ImportCategory, ImportItem } from '../../modules/data-management/energyImport';
import { sumImportAmounts } from '../../modules/data-management/importAmounts';

export type ImportColumn = { label: string; width: number; numeric?: boolean; value: (item: ImportItem) => string | number };
export type ImportTableGroup = { title: string; columns: ImportColumn[]; items: ImportItem[] };
const field = (label: string, key = label, width = 140): ImportColumn => ({ label, width, value: item => item.attributes[key] === '' ? '—' : item.attributes[key] ?? '—' });
const amount = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 6 });
const numericColumns: ImportColumn[] = [
  { label: '单位', width: 90, value: item => item.data?.unit || '—' },
  { label: '本次采用月数', width: 110, numeric: true, value: item => item.data?.annualOnly ? '—' : item.status === 'pending' ? '待确认' : item.status === 'blocked' ? '需修改' : item.data?.months.filter(n => n !== null).length ?? '—' },
  { label: '采用月份合计', width: 140, numeric: true, value: item => {
    if (!item.data || item.data.annualOnly) return '—';
    if (item.status === 'pending') return '待确认';
    if (item.status === 'blocked') return '需修改';
    const filled = item.data.months.filter((n): n is number => n !== null);
    return filled.length ? amount(sumImportAmounts(filled)) : '—';
  } },
  { label: '年度采用值', width: 140, numeric: true, value: item => {
    if (item.status === 'pending') return '待确认';
    if (item.status === 'blocked') return '需修改';
    if (!item.data) return '—';
    const filled = item.data.months.filter((n): n is number => n !== null);
    return amount(item.data.annualOnly ? item.data.annual : filled.length === 12 ? sumImportAmounts(filled) : item.data.annual ?? (filled.length ? sumImportAmounts(filled) : undefined));
  } },
];

export function importTableGroups(category: ImportCategory, items: ImportItem[]): ImportTableGroup[] {
  const group = (title: string, rows: ImportItem[], columns: ImportColumn[]): ImportTableGroup => ({ title, items: rows, columns });
  switch (category) {
    case '能源品种': return [group('能源品种', items, [field('能源名称', '名称', 180), field('能源分析类别', '能源分析类别', 180), field('计量单位', '计量单位', 100), { ...field('折标系数', '折标系数', 110), numeric: true }, field('折标单位', '折标单位', 120)])];
    case '用能单元': {
      const primary = items.filter(i => i.attributes['层级'] !== '二级用能单元');
      const secondary = items.filter(i => i.attributes['层级'] === '二级用能单元');
      const groups = [group('一级用能单元', primary, [field('单元名称', '名称', 180), field('用能类别', '类别', 180), field('单元类型', '类型')])];
      if (secondary.length) groups.push(group('二级用能单元', secondary, [field('单元名称', '名称', 180), field('所属一级单元', '所属一级', 200), field('单元类型', '类型'), field('投入能源'), field('产出能源')]));
      return groups.filter(g => g.items.length || !items.length);
    }
    case '重点设备': return [group(category, items, [field('设备名称', '名称', 180), field('归属单元', '归属单元', 230), field('设备类型', '类型'), field('主要能源'), field('产出口径')])];
    case '设备产出数据': return [group(category, items, [field('设备', '设备', 260), field('产出口径'), ...numericColumns])];
    case '能源消费': return [group(category, items, [field('归属层级', '层级'), field('归属对象', '对象', 230), field('能源'), field('业务属性'), ...numericColumns])];
    case '能源成本': return [group(category, items, [field('能源'), ...numericColumns])];
    case '能源转换与外供': {
      const groups = [
        group('转换产出', items.filter(i => i.kind === 'conversion'), [field('供能子系统', '供能子系统', 240), field('投入能源'), field('产出能源'), ...numericColumns]),
        group('已确认损失', items.filter(i => i.kind === 'loss'), [field('供能子系统', '供能子系统', 240), field('能源'), ...numericColumns]),
        group('外供', items.filter(i => i.kind === 'external'), [field('供能来源', '来源', 240), field('来源类型', '来源类型', 180), field('接收方'), field('能源'), ...numericColumns]),
      ];
      return items.length ? groups.filter(g => g.items.length) : [groups[0]];
    }
    case '运营数据': {
      const groups = [
        group('产品资料', items.filter(i => i.kind === 'product'), [field('产品名称', '名称', 180), field('产品类别'), field('计量单位')]),
        group('运营指标', items.filter(i => i.kind === 'metric'), [field('指标名称', '指标', 160), field('产品'), field('归属层级', '层级'), field('归属对象', '对象', 210), ...numericColumns]),
        group('产品能源分配', items.filter(i => i.kind === 'allocation'), [field('一级生产单元', '单元', 200), field('产品'), { ...field('分配比例（%）', '比例'), numeric: true }]),
      ];
      return items.length ? groups.filter(g => g.items.length) : [groups[0]];
    }
  }
}
