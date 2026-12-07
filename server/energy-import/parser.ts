import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { importSheets } from '../../src/modules/data-management/energyImport.ts';
import { compareImportAmounts, sumImportAmounts } from '../../src/modules/data-management/importAmounts.ts';
import type { ImportCategory, ImportItem, ImportPeriod } from '../../src/modules/data-management/energyImport.ts';

export class ImportError extends Error {
  status: number; code: string;
  constructor(message: string, code = 'INVALID_FILE', status = 422) { super(message); this.status = status; this.code = code; }
}
export const recordKey = (kind: string, ...identity: string[]) => JSON.stringify([kind, ...identity]);
const clean = (value: string) => value.replace(/\r?\n/g, '').trim();
const literal = (cell: ExcelJS.Cell): string | number | null => {
  const value = cell.value;
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || typeof value === 'string') return typeof value === 'string' ? clean(value) || null : value;
  if (typeof value === 'object' && 'richText' in value) return clean(value.richText.map((part) => part.text).join('')) || null;
  if (typeof value === 'boolean' || value instanceof Date || (typeof value === 'object' && 'error' in value)) return '无法识别的值';
  return null; // Never trust cached formula results or hyperlink targets.
};
const text = (s: ExcelJS.Worksheet, row: number, col: number) => String(literal(s.getCell(row, col)) ?? '');
const normalPath = (value: string) => value.replace(/（一级直属）|\(一级直属\)|（二级）/g, '').replace(/／/g, '/').split('/').map((x) => x.trim()).join(' / ');
export function objectPath(value: string) {
  const match = value.match(/^(.+?)【(.+)】$/);
  return match ? normalPath(match[2]) + ' / ' + match[1].trim() : normalPath(value);
}
const numberText = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 6 });
const sum = (values: (number | null)[]) => sumImportAmounts(values.filter((n): n is number => n !== null));

// Limits protect the local process; they are implementation limits, not business quotas.
export async function loadWorkbook(bytes: Buffer): Promise<ExcelJS.Workbook> {
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new ImportError('文件须为非空 .xlsx，当前本地服务最多读取10 MB。');
  // Check central-directory sizes before allocating decompressed XML.
  let total = 0; let entries = 0;
  for (let i = 0; i + 46 < bytes.length; i++) {
    if (bytes.readUInt32LE(i) !== 0x02014b50) continue;
    total += bytes.readUInt32LE(i + 24); entries++;
    if (total > 60 * 1024 * 1024 || entries > 1500) throw new ImportError('工作簿解压后过大，请减少无关内容后重试。');
    i += 45 + bytes.readUInt16LE(i + 28) + bytes.readUInt16LE(i + 30) + bytes.readUInt16LE(i + 32);
  }
  if (!entries) throw new ImportError('文件无法读取，请检查文件是否完整并使用标准 Excel 模板重新上传。');
  try {
    const zip = await JSZip.loadAsync(bytes);
    if (Object.keys(zip.files).some((name) => /vbaProject|externalLinks/i.test(name))) throw new ImportError('当前服务不接受宏或外部工作簿链接，请使用本页标准模板。');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    if (workbook.worksheets.some((sheet) => sheet.rowCount > 10000 || sheet.columnCount > 256)) throw new ImportError('工作表范围过大，当前本地服务最多支持每表10000行、256列，请使用标准模板。');
    return workbook;
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('文件无法读取，请检查文件是否完整并使用标准 Excel 模板重新上传。');
  }
}

let catalogPromise: Promise<Map<string, { unit: string; factor: number; factorUnit: string }>> | undefined;
let templatePromise: Promise<ExcelJS.Workbook> | undefined;
const template = () => templatePromise ??= readFile(new URL('../../src/modules/data-management/energy-import-review-20261112.xlsx', import.meta.url)).then(loadWorkbook);
async function catalog() {
  catalogPromise ??= (async () => {
    const w = await template();
    const s = w.getWorksheet('能源品种')!;
    const result = new Map<string, { unit: string; factor: number; factorUnit: string }>();
    for (let r = 8; r <= 71; r++) if (text(s, r, 17)) result.set(text(s, r, 17), { unit: text(s, r, 18), factor: Number(literal(s.getCell(r, 19))), factorUnit: text(s, r, 20) });
    return result;
  })();
  return catalogPromise;
}

export async function parseWorkbook(bytes: Buffer, year: number, confirmYear: boolean, existing: ImportItem[] = []): Promise<ImportItem[]> {
  const workbook = await loadWorkbook(bytes);
  if (importSheets.some((name) => !workbook.getWorksheet(name))) throw new ImportError('未识别为支持的八表收资模板，请下载平台模板后填写。');
  const energySheet = workbook.getWorksheet('能源品种')!;
  const templateVersion = text(energySheet, 2, 5);
  if (!['ENERGY-IMPORT-V1', 'ENERGY-IMPORT-V2'].includes(templateVersion)) throw new ImportError('模板版本不受支持，请下载平台模板后填写。');
  const baseline = await template();
  const externalSheet = workbook.getWorksheet('能源转换与外供')!;
  const externalHeaders: number[] = [];
  for (let row = 1; row <= externalSheet.rowCount; row++) {
    if (text(externalSheet, row, 1) === '序号' && [2, 3, 6].some((col) => text(externalSheet, row, col) === text(baseline.getWorksheet('能源转换与外供')!, 47, col))) externalHeaders.push(row);
  }
  if (externalHeaders.length !== 1 || externalHeaders[0] <= 28) throw new ImportError('能源转换与外供：未找到唯一且位置有效的外供表头，请检查“具体供能来源、接收方、来源类型”所在行，不要删除或重复表头。');
  const externalHeaderRow = externalHeaders[0];
  const signatures: [ImportCategory, number, number, string][] = [
    ['能源品种', 6, 3, '能源品种'], ['用能单元', 6, 4, '一级用能单元名称*'], ['用能单元', 20, 5, '二级用能单元名称*'],
    ['重点设备', 6, 4, '设备名称*'], ['设备产出数据', 6, 8, '1月'], ['能源消费', 5, 9, '1月'], ['能源成本', 5, 4, '1月成本'],
    ['能源转换与外供', 5, 9, '1月产出'], ['能源转换与外供', 18, 9, '1月损失'], ['运营数据', 15, 9, '1月'],
  ];
  for (const [name, r, c, expected] of signatures) if (text(workbook.getWorksheet(name)!, r, c) !== expected) throw new ImportError(`${name}第${r}行表头不符合当前模板，请保留模板结构后重传。`);
  const fileYear = literal(energySheet.getCell('B2'));
  if (fileYear === null && !confirmYear) throw new ImportError(`文件未填写年度，本批是否按页面选择的${year}年导入？`, 'YEAR_CONFIRM_REQUIRED');
  if (fileYear !== null && String(fileYear) !== String(year)) throw new ImportError(`文件年度为${fileYear}，页面年度为${year}，请统一年度后重新上传。`, 'YEAR_MISMATCH');
  if (energySheet.getCell('B2').type === ExcelJS.ValueType.Formula) throw new ImportError('能源品种 B2年度请填写明确数字，不使用公式。');

  const dictionary = await catalog();
  const mappingSheet = baseline.getWorksheet('能源品种')!;
  const aliasTargets = new Map<string, string>();
  for (let row = 7; row <= 52; row++) {
    const alias = text(mappingSheet, row, 34), target = text(mappingSheet, row, 35);
    if (alias && target) aliasTargets.set(alias, target);
  }
  const categories = new Map<string, string>();
  for (let col = 9; col <= 15; col++) {
    const category = text(mappingSheet, 6, col);
    for (let row = 7; row <= 53; row++) {
      const name = text(mappingSheet, row, col);
      if (category && name && !name.startsWith('示例')) categories.set(name, category);
    }
  }
  const physicalEnergy = (name: string) => aliasTargets.get(name) ?? name;
  const headerBlocks: [ImportCategory, number, number][] = [['能源品种',6,7],['用能单元',6,5],['用能单元',20,9],['重点设备',6,11],['设备产出数据',6,26],['能源消费',5,25],['能源成本',5,20],['能源转换与外供',5,26],['能源转换与外供',18,22],['能源转换与外供',47,22],['运营数据',5,6],['运营数据',15,25],['运营数据',83,8]];
  for (const [name, templateRow, end] of headerBlocks) {
    const row = name === '能源转换与外供' && templateRow === 47 ? externalHeaderRow : templateRow;
    for (let col = 2; col <= end; col++) {
      const expected = text(baseline.getWorksheet(name)!, templateRow, col);
      const actual = text(workbook.getWorksheet(name)!, row, col);
      if (actual !== expected) throw new ImportError(`${name} ${workbook.getWorksheet(name)!.getCell(row,col).address}表头不符合当前模板：应为“${expected || '空白'}”，实际为“${actual || '空白或公式'}”。请保留字段和月份顺序后重传。`);
    }
  }
  const items: ImportItem[] = [];
  const known = () => [...existing, ...items];
  function make(category: ImportCategory, row: number, kind: string, identity: string[], attributes: Record<string, string | number>, refs: ImportItem['refs'] = [], data?: ImportPeriod, errors: string[] = []) {
    const key = recordKey(kind, ...identity);
    const fields: [string, string][] = Object.entries(attributes).map(([a, b]) => [a, String(b)]);
    const item: ImportItem = { id: createHash('sha256').update(category + ':' + row + ':' + kind).digest('hex').slice(0, 20), key, kind, category, source: `${category} · 第${row}行`, object: identity.filter(Boolean).join(' / ') || '未填写对象', detail: kind === 'energy' ? `计量单位：${attributes['计量单位']}` : fields.slice(0, 3).map(([a, b]) => `${a}：${b}`).join(' · '), quantity: data ? (data.annualOnly ? '年度 ' + numberText(data.annual ?? 0) : data.months.map((n, i) => n === null ? '' : `${i + 1}月 ${numberText(n)}`).filter(Boolean).slice(0, 2).join('；') || '年度 ' + numberText(data.annual ?? 0)) + ' ' + data.unit : '—', action: 'add', status: 'ready', fields, attributes, refs, data, errors };
    const display: Record<string, string> = { consumption: `${attributes['对象']} / ${attributes['能源']}`, metric: `${attributes['对象']} / ${attributes['指标']}${attributes['产品'] ? ' / ' + attributes['产品'] : ''}`, external: `${attributes['来源']} / ${attributes['接收方']}` };
    item.object = display[kind] ?? item.object;
    for (const [name, value] of fields) if (!value && !['备注', '来源说明', '损失依据', '产品类别', '回收来源'].includes(name)) item.errors.push(`请补充${name}`);
    if (fields.some(([, value]) => value.includes('无法识别的值'))) item.errors.push('存在无法识别的填写内容，请检查原表');
    items.push(item); return item;
  }
  function numeric(s: ExcelJS.Worksheet, r: number, c: number, errors: string[], positive = false): number | null {
    const cell = s.getCell(r, c); const value = literal(cell);
    if (value === null && cell.value == null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value <= 0)) { errors.push(`${cell.address}须填写${positive ? '大于0' : '非负'}的有限数字；空白请直接留空`); return null; }
    return value;
  }
  function period(s: ExcelJS.Worksheet, r: number, first: number, annualCol: number | null, unit: string, annualOnly = false) {
    const errors: string[] = [];
    // The standard area-display formulas also occupy otherwise empty metric rows.
    // Recognise only that exact template formula; never use its cached value as a fact.
    const months = Array.from({ length: 12 }, (_, i) => {
      const cell = s.getCell(r, first + i);
      const expected = baseline.getWorksheet(s.name)?.getCell(r, first + i).formula;
      if (s.name === '运营数据' && expected && cell.type === ExcelJS.ValueType.Formula && cell.formula === expected) return null;
      return numeric(s, r, first + i, errors);
    });
    const annual = annualCol ? numeric(s, r, annualCol, errors, annualOnly) : null;
    if (!Number.isFinite(sum(months))) errors.push('月份合计超出有效数值范围，请核对原始数量');
    if (annualOnly && months.some((n) => n !== null)) errors.push(`办公建筑面积只在V${r}填写年度值，月份列不要手填`);
    const filled = months.filter((n): n is number => n !== null);
    if (annual !== null && compareImportAmounts(annual, filled) < 0) errors.push('年度补录值不能小于已填月份合计');
    if (annual !== null && months.every((n) => n !== null) && compareImportAmounts(annual, filled) !== 0) errors.push('年度补录值与完整12个月合计不同，请核对后修正文件');
    const data: ImportPeriod = { unit, months: annualOnly ? Array(12).fill(null) : months, ...(annual !== null ? { annual } : {}), ...(annualOnly ? { annualOnly: true } : {}) };
    return { data, errors, filled: annual !== null || months.some((n) => n !== null) || errors.length > 0 };
  }
  function find(kind: string, key: string) { return known().reverse().find((item) => item.kind === kind && item.key === key); }
  const energy = (name: string) => find('energy', recordKey('energy', physicalEnergy(name)));
  const unit = (path: string) => find('unit', recordKey('unit', objectPath(path)));
  const device = (path: string) => find('device', recordKey('device', objectPath(path)));
  const eref = (name: string) => ({ label: '能源品种：' + physicalEnergy(name), key: recordKey('energy', physicalEnergy(name)) });
  const uref = (path: string) => ({ label: '用能单元：' + objectPath(path), key: recordKey('unit', objectPath(path)) });
  // Formula-backed relation selectors may contain a direct cell link; only resolve that
  // explicit link, never arbitrary formulas or their stale cached results.
  function selector(s: ExcelJS.Worksheet, r: number, c: number): string {
    const value = s.getCell(r, c).value;
    if (value && typeof value === 'object' && 'formula' in value) {
      const match = value.formula?.match(/^'?能源品种'?!\$?C\$?(\d+)$/);
      if (match) return physicalEnergy(text(energySheet, Number(match[1]), 3));
      return '';
    }
    return physicalEnergy(text(s, r, c));
  }
  for (let r = 8; r <= 52; r++) {
    if (![2, 3, 4, 5, 6, 7].some((c) => literal(energySheet.getCell(r, c)) !== null)) continue;
    const fileName = text(energySheet, r, 3); const name = physicalEnergy(fileName); const preset = dictionary.get(name) ?? dictionary.get(fileName);
    const attr = { '能源分析类别': aliasTargets.has(fileName) ? categories.get(name) ?? text(energySheet, r, 2) : text(energySheet, r, 2), '名称': name, '计量单位': text(energySheet, r, 4) || preset?.unit || '', '折标系数': literal(energySheet.getCell(r, 5)) ?? preset?.factor ?? '', '折标单位': text(energySheet, r, 6) || preset?.factorUnit || '', '备注': text(energySheet, r, 7) };
    const errors: string[] = [];
    if (!['电力', '热力', '化石燃料', '可再生及替代能源', '回收能源', '产出能源', '其他能源'].includes(attr['能源分析类别'])) errors.push('能源分析类别不受支持');
    if (typeof attr['折标系数'] !== 'number' || !Number.isFinite(attr['折标系数']) || attr['折标系数'] < 0) errors.push('折标系数须为非负有限数字');
    if (attr['计量单位'] && ![`${'kgce'}/${attr['计量单位']}`, `${'tce'}/${attr['计量单位']}`].includes(attr['折标单位'])) errors.push('折标单位须为kgce/计量单位或tce/计量单位，不能直接混用不同实物单位');
    const configured = energy(name);
    if (configured && aliasTargets.has(fileName)) {
      const mismatch = configured.attributes['计量单位'] !== attr['计量单位'] || configured.attributes['折标系数'] !== attr['折标系数'] || configured.attributes['折标单位'] !== attr['折标单位'];
      if (mismatch) {
        const message = `产出显示名“${fileName}”与物理能源“${name}”的单位或折标参数不一致，请统一后重传`;
        make('能源品种', r, 'energy', [name], { ...attr, '来源显示名': fileName }, [], undefined, [message]);
      }
      continue;
    }
    make('能源品种', r, 'energy', [name], { ...attr, ...(aliasTargets.has(fileName) ? { '来源显示名': fileName } : {}) }, [], undefined, errors);
  }
  const units = workbook.getWorksheet('用能单元')!;
  for (let r = 8; r <= 17; r++) if ([2, 3, 4, 5].some((c) => literal(units.getCell(r, c)) !== null)) {
    const type = text(units, r, 3); const errors = ['生产单元', '供能系统', '建筑/区域', '建筑区域', '辅助生产单元', '其他'].includes(type) ? [] : ['一级单元类型不受支持，请核对'];
    make('用能单元', r, 'unit', [text(units, r, 4)], { '名称': text(units, r, 4), '层级': '一级用能单元', '类别': text(units, r, 2), '类型': type, '备注': text(units, r, 5) }, [], undefined, errors);
  }
  for (let r = 22; r <= 61; r++) if ([2, 5, 7, 8, 9].some((c) => literal(units.getCell(r, c)) !== null)) {
    const parent = text(units, r, 2); const name = text(units, r, 5); const path = parent + ' / ' + name;
    const isSupply = unit(parent)?.attributes['类型'] === '供能系统';
    const input = selector(units, r, 7), output = selector(units, r, 8);
    make('用能单元', r, 'unit', [path], { '名称': name, '层级': '二级用能单元', '所属一级': parent, '类型': isSupply ? '供能子系统' : '工序/环节', ...(isSupply ? { '投入能源': input, '产出能源': output } : {}), '备注': text(units, r, 9) }, [uref(parent), ...(isSupply ? [eref(input), eref(output)] : [])]);
  }
  const ds = workbook.getWorksheet('重点设备')!; const fileDevices = new Map<string, ImportItem[]>();
  for (let r = 8; r <= 27; r++) if ([2, 4, 5, 6, 7, 8, 10].some((c) => literal(ds.getCell(r, c)) !== null)) {
    const path = objectPath(text(ds, r, 2)); const name = text(ds, r, 4);
    const fuel = physicalEnergy(text(ds, r, 8) || String(unit(path)?.attributes['投入能源'] ?? ''));
    const item = make('重点设备', r, 'device', [path + ' / ' + name], { '名称': name, '归属单元': path, '类型': text(ds, r, 5) === '自定义' ? text(ds, r, 6) : text(ds, r, 5), '产出口径': text(ds, r, 7), '主要能源': fuel, '备注': text(ds, r, 10) }, [uref(path), eref(fuel)]);
    const link = text(ds, r, 11); if (link) fileDevices.set(link, [...(fileDevices.get(link) ?? []), item]);
  }
  const os = workbook.getWorksheet('设备产出数据')!;
  for (let r = 7; r <= 26; r++) {
    const p = period(os, r, 8, 21, text(os, r, 7)); if (!p.filled) continue;
    const link = text(os, r, 25); const matches = fileDevices.get(link) ?? [];
    const matched = matches.length === 1 ? matches[0] : matches.length === 0 ? device(text(os, r, 2)) : undefined;
    const path = matched?.object ?? objectPath(text(os, r, 2));
    if (matches.length > 1) p.errors.push('文件内设备关联编号重复，请修正设备档案编号');
    make('设备产出数据', r, 'output', [path, String(matched?.attributes['产出口径'] ?? '')], { '设备': path, '产出口径': String(matched?.attributes['产出口径'] ?? ''), '计量单位': p.data.unit, '来源说明': text(os, r, 24) }, [{ label: '设备：' + path, key: recordKey('device', path) }], p.data, p.errors);
  }
  const cs = workbook.getWorksheet('能源消费')!;
  for (let r = 6; r <= 85; r++) {
    const level = text(cs, r, 2); const path = level === '企业' ? '企业' : objectPath(text(cs, r, 3));
    const owner = level === '重点设备' ? device(path) : unit(path);
    const fuel = physicalEnergy(text(cs, r, 6) || String(owner?.attributes[level === '重点设备' ? '主要能源' : '投入能源'] ?? ''));
    const p = period(cs, r, 9, 22, String(energy(fuel)?.attributes['计量单位'] ?? '')); if (!p.filled) continue;
    if (text(cs, r, 8) && text(cs, r, 8) !== p.data.unit) p.errors.push('H列计量单位与能源品种配置不一致，请修正');
    if (!['企业', '一级用能单元', '二级用能单元', '重点设备'].includes(level)) p.errors.push('归属层级不受支持');
    const role = String(energy(fuel)?.attributes['能源分析类别']) === '回收能源' && level !== '企业' ? '回收投入' : '能源消费';
    make('能源消费', r, 'consumption', [level, path, fuel, role], { '层级': level, '对象': path, '能源': fuel, '业务属性': role, '计量单位': p.data.unit, '来源说明': text(cs, r, 25) }, [eref(fuel), ...(level === '企业' ? [] : [{ label: '归属对象：' + path, key: recordKey(level === '重点设备' ? 'device' : 'unit', path) }])], p.data, p.errors);
  }
  const costSheet = workbook.getWorksheet('能源成本')!;
  for (let r = 6; r <= 51; r++) {
    const fuel = physicalEnergy(text(costSheet, r, 2)); const p = period(costSheet, r, 4, 17, '万元'); if (!p.filled) continue;
    if (text(costSheet, r, 3) && text(costSheet, r, 3) !== '万元') p.errors.push('能源成本单位须为万元，不自动换算未确认的单位');
    make('能源成本', r, 'cost', [fuel], { '能源': fuel, '计量单位': '万元', '备注': text(costSheet, r, 20) }, [eref(fuel)], p.data, p.errors);
  }
  const ts = workbook.getWorksheet('能源转换与外供')!;
  for (let r = 6; r <= 15; r++) {
    const path = objectPath(text(ts, r, 2)); const owner = unit(path); const fuel = String(owner?.attributes['产出能源'] ?? '');
    const output = period(ts, r, 9, null, String(energy(fuel)?.attributes['计量单位'] ?? ''));
    const loss = period(ts, r + 13, 9, null, output.data.unit);
    if (output.filled) make('能源转换与外供', r, 'conversion', [path, fuel], { '供能子系统': path, '产出能源': fuel, '投入能源': String(owner?.attributes['投入能源'] ?? ''), '计量单位': output.data.unit, '回收来源': objectPath(text(ts, r, 26)) }, [uref(path), eref(fuel)], output.data, output.errors);
    if (loss.filled) make('能源转换与外供', r + 13, 'loss', [path, fuel], { '供能子系统': path, '能源': fuel, '计量单位': loss.data.unit, '损失依据': text(ts, r + 13, 6) }, [{ label: '转换产出：' + path, key: recordKey('conversion', path, fuel) }], loss.data, loss.errors);
  }
  for (let r = externalHeaderRow + 1; r <= externalHeaderRow + 40; r++) {
    const source = objectPath(text(ts, r, 2)); const type = text(ts, r, 6); const owner = unit(source);
    const fuel = physicalEnergy(String(owner?.attributes['产出能源'] ?? (source.startsWith('企业 / ') ? source.slice(5) : source)));
    const conversion = known().reverse().find((x) => x.kind === 'conversion' && x.attributes['供能子系统'] === source);
    const isConversion = type === '转换/回收产出外供';
    const p = period(ts, r, 9, null, String(energy(fuel)?.attributes['计量单位'] ?? '')); if (!p.filled) continue;
    if (!['转换/回收产出外供', '企业能源直接外供'].includes(type)) p.errors.push('来源类型须选择转换/回收产出外供或企业能源直接外供');
    if (!isConversion && owner) p.errors.push('企业能源直接外供须选择企业能源来源，不能选择内部供能子系统');
    const sourceKey = isConversion ? conversion?.key ?? recordKey('conversion', source, fuel) : recordKey('consumption', '企业', '企业', fuel, '能源消费');
    make('能源转换与外供', r, 'external', [sourceKey, text(ts, r, 3)], { '来源': source, '来源类型': type, '能源': fuel, '接收方': text(ts, r, 3), '计量单位': p.data.unit, '备注': text(ts, r, 8) }, [{ label: '供能来源：' + source, key: sourceKey }], p.data, p.errors);
  }
  const op = workbook.getWorksheet('运营数据')!;
  for (let r = 6; r <= 10; r++) if ([2, 3, 4].some((c) => literal(op.getCell(r, c)) !== null)) make('运营数据', r, 'product', [text(op, r, 2)], { '名称': text(op, r, 2), '产品类别': text(op, r, 3), '计量单位': text(op, r, 4), '备注': text(op, r, 6) });
  const metrics: Record<string, [string, string]> = { '产品产量': ['产量指标', ''], '工业总产值': ['经济指标', '万元'], '工业增加值': ['经济指标', '万元'], '办公建筑面积': ['运行指标', 'm²'], '动力中心供能量': ['运行指标', 'GJ'], '货物吞吐量': ['运行指标', 't'], '运营量': ['运行指标', '项'] };
  const productRows: { row: number; path: string; product: string }[] = [];
  for (let r = 16; r <= 75; r++) {
    const name = text(op, r, 3), product = text(op, r, 4), level = text(op, r, 5);
    const path = level === '企业' ? '企业' : objectPath(text(op, r, 6));
    const productItem = find('product', recordKey('product', product));
    const p = period(op, r, 9, 22, name === '产品产量' ? String(productItem?.attributes['计量单位'] ?? '') : metrics[name]?.[1] ?? '', name === '办公建筑面积'); if (!p.filled) continue;
    if (!metrics[name] || metrics[name][0] !== text(op, r, 2)) p.errors.push('指标名称或类别不受支持');
    if (name === '产品产量' && !['企业', '一级用能单元'].includes(level)) p.errors.push('产品产量仅允许企业或一级生产单元');
    if (metrics[name]?.[0] === '经济指标' && level !== '企业') p.errors.push('经济指标只允许企业层级');
    if (name !== '产品产量' && product) p.errors.push(`非产品指标不关联产品，请清空D${r}的产品名称`);
    make('运营数据', r, 'metric', [level, path, name, name === '产品产量' ? product : ''], { '层级': level, '对象': path, '指标': name, '计量单位': p.data.unit, ...(name === '产品产量' ? { '产品': product } : {}), '来源说明': text(op, r, 25) }, [...(level === '企业' ? [] : [uref(path)]), ...(name === '产品产量' ? [{ label: '产品：' + product, key: recordKey('product', product) }] : [])], p.data, p.errors);
    if (name === '产品产量' && level === '一级用能单元') productRows.push({ row: r + 68, path, product });
  }
  for (const entry of productRows) {
    const errors: string[] = [];
    const share = numeric(op, entry.row, 4, errors, true);
    make('运营数据', entry.row, 'allocation', [entry.path, entry.product], { '单元': entry.path, '产品': entry.product, '比例': share ?? '', '备注': text(op, entry.row, 8) }, [uref(entry.path), { label: '产品：' + entry.product, key: recordKey('product', entry.product) }], undefined, errors);
  }
  for (let r = 84; r <= 143; r++) if (literal(op.getCell(r, 4)) !== null && !productRows.some((entry) => entry.row === r)) throw new ImportError(`运营数据 D${r}有分配比例，但没有可关联的一级单元产品产量，请补全后重传。`);
  // Reject literal facts placed outside the recognised data blocks, rather than silently dropping them.
  const ranges: [ImportCategory, number, number, number[]][] = [
    ['能源品种', 53, 120, [2, 3, 4, 5, 6, 7]], ['用能单元', 62, 66, [2, 5, 7, 8]], ['重点设备', 28, 57, [2, 4, 5, 6, 7, 8, 10]],
    ['设备产出数据', 27, 200, [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21]], ['能源消费', 86, 200, [2, 3, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22]],
    ['能源成本', 52, 200, [2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17]], ['能源转换与外供', externalHeaderRow + 41, 200, [2, 3, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]],
  ];
  for (const [name, start, end, cols] of ranges) {
    const sheet = workbook.getWorksheet(name)!;
    for (let r = start; r <= Math.max(end, sheet.rowCount); r++) for (const c of cols) {
      const value = literal(sheet.getCell(r, c));
      const baselineRow = name === '能源转换与外供' ? r + 47 - externalHeaderRow : r;
      if (value !== null && value !== literal(baseline.getWorksheet(name)!.getCell(baselineRow, c))) throw new ImportError(`${name} ${sheet.getCell(r, c).address}存在当前版本无法识别的填写内容，请移入模板填写区后重传。`);
    }
  }
  for (let r = 76; r <= op.rowCount; r++) {
    if (r >= 83 && r <= 143) continue;
    for (let c = 2; c <= 25; c++) { const value = literal(op.getCell(r,c)); if (value !== null && value !== literal(baseline.getWorksheet('运营数据')!.getCell(r,c))) throw new ImportError(`运营数据 ${op.getCell(r,c).address}存在填写区外的内容，请移入模板填写区后重传。`); }
  }
  if (!items.length) throw new ImportError('未识别到可导入的数据，请填写真实数据后重新上传。', 'EMPTY_FILE');
  return items;
}
