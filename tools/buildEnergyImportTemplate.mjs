import ExcelJS from 'exceljs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { stdout } from 'node:process';
import { URL } from 'node:url';

const sourcePath = new URL('../outputs/20261112-energy-import-dropdown-fix/能源数据收资表_面积年度引用修正版_v5.xlsx', import.meta.url);
const targetPath = new URL('../src/modules/data-management/energy-import-review-20261112.xlsx', import.meta.url);
const outputPath = new URL('../outputs/20261114-energy-import-redesign/能源数据收资模板.xlsx', import.meta.url);

const workbook = new ExcelJS.Workbook();
await workbook.xlsx.load(await readFile(sourcePath));

function clear(sheetName, ranges) {
  const sheet = workbook.getWorksheet(sheetName);
  for (const address of ranges) {
    const [start, end = address] = address.split(':');
    const startCell = sheet.getCell(start);
    const endCell = sheet.getCell(end);
    for (let row = startCell.row; row <= endCell.row; row++) {
      for (let col = startCell.col; col <= endCell.col; col++) {
        const cell = sheet.getCell(row, col);
        if (!cell.formula) cell.value = null;
      }
    }
  }
}

clear('能源品种', ['B2', 'B8:C52', 'G8:G52']);
workbook.getWorksheet('能源品种').getCell('E2').value = 'ENERGY-IMPORT-V2';
workbook.getWorksheet('能源品种').getCell('B7').value = '填写区';
workbook.getWorksheet('能源品种').getCell('C7').value = '正式数据从第8行开始';

clear('用能单元', ['B8:E17', 'B22:B61', 'E22:E61', 'G22:I61']);
workbook.getWorksheet('用能单元').getCell('B7').value = '填写区';
workbook.getWorksheet('用能单元').getCell('C7').value = '一级用能单元';
workbook.getWorksheet('用能单元').getCell('D7').value = '正式数据从第8行开始';
workbook.getWorksheet('用能单元').getCell('B21').value = '填写区';
workbook.getWorksheet('用能单元').getCell('E21').value = '正式数据从第22行开始';

clear('重点设备', ['B8:B27', 'D8:H27', 'J8:J27']);
const deviceSheet = workbook.getWorksheet('重点设备');
for (const cell of ['B7', 'D7', 'E7', 'F7', 'G7', 'H7', 'J7']) deviceSheet.getCell(cell).value = null;
deviceSheet.getCell('B7').value = '填写区';
deviceSheet.getCell('D7').value = '正式数据从第8行开始';
deviceSheet.getCell('J7').value = '按归属单元逐行填写';

clear('设备产出数据', ['G7:S26', 'U7:U26', 'X7:X26']);
clear('能源消费', ['B6:C85', 'F6:F85', 'I6:T85', 'V6:V85', 'Y6:Y85']);
clear('能源成本', ['B6:B51', 'D6:O51', 'Q6:Q51', 'T6:T51']);
clear('能源转换与外供', ['B6:B15', 'I6:T15', 'Z6:Z15', 'F19:H28', 'I19:T28', 'B48:C87', 'F48:F87', 'H48:T87']);
clear('运营数据', ['B6:D10', 'F6:F10', 'B16:F75', 'I16:T75', 'V16:V75', 'Y16:Y75', 'D84:D143', 'H84:H143']);

const oldSample = workbook.getWorksheet('填写示例');
if (oldSample) workbook.removeWorksheet(oldSample.id);

function setReferenceBand(sheetName, row, lastColumn, text) {
  const sheet = workbook.getWorksheet(sheetName);
  const cell = sheet.getCell(row, 1);
  cell.value = { richText: [
    { font: { bold: true, color: { argb: '22624B' } }, text: '填写参考（不导入）：' },
    { font: { color: { argb: '425A50' } }, text },
  ] };
  for (let col = 1; col <= lastColumn; col++) {
    sheet.getCell(row, col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'EAF5F0' } };
    sheet.getCell(row, col).alignment = { vertical: 'middle', wrapText: true };
  }
  sheet.getRow(row).height = Math.max(sheet.getRow(row).height ?? 15, 34);
}

function addPrompt(sheetName, addresses, title, prompt) {
  const sheet = workbook.getWorksheet(sheetName);
  for (const address of addresses) {
    const [start, end = address] = address.split(':');
    const startCell = sheet.getCell(start);
    const endCell = sheet.getCell(end);
    for (let row = startCell.row; row <= endCell.row; row++) for (let col = startCell.col; col <= endCell.col; col++) {
      const cell = sheet.getCell(row, col);
      const current = cell.dataValidation?.type ? cell.dataValidation : { type: 'custom', formulae: ['TRUE'] };
      cell.dataValidation = { ...current, showInputMessage: true, promptTitle: title, prompt };
    }
  }
}

setReferenceBand('能源品种', 3, 7, '化石燃料｜天然气｜Nm³｜1.32836｜kgce/Nm³。选择“蒸汽（产出）”时，导入后归入“蒸汽”物理能源池。');
setReferenceBand('用能单元', 3, 9, '一级：非生产类用能单元｜供能系统｜动力中心。');
setReferenceBand('用能单元', 19, 9, '二级：动力中心｜锅炉系统｜投入天然气｜产出蒸汽（产出）。');
setReferenceBand('重点设备', 3, 11, '动力中心 / 锅炉系统｜锅炉设备A｜动力设备｜蒸汽产量｜主要能源天然气。');
setReferenceBand('设备产出数据', 3, 26, '锅炉设备A｜单位GJ｜1月65｜其他月份空白。空白表示未填，0表示明确为0。');
setReferenceBand('能源消费', 4, 25, '二级用能单元｜动力中心 / 锅炉系统｜天然气｜1月800 Nm³。单元和设备数量不向上重复累加。');
setReferenceBand('能源成本', 4, 20, '天然气｜1月12万元。没有成本数据时可以不填写本表记录。');
setReferenceBand('能源转换与外供', 2, 26, '产出：动力中心 / 锅炉系统｜投入天然气｜产出蒸汽｜1月760 GJ。');
setReferenceBand('能源转换与外供', 17, 22, '损失：动力中心 / 锅炉系统｜1月0 GJ表示确认无损失；未知时留空。');
setReferenceBand('能源转换与外供', 45, 26, '外供：转换产出｜动力中心 / 锅炉系统｜接收方园区A｜1月20 GJ。');
setReferenceBand('运营数据', 2, 25, '产品A｜计量单位t；产品产量｜企业｜全厂｜1月50 t。');
setReferenceBand('运营数据', 14, 25, '办公建筑面积只在年度值列填写，例如1000 m²；月份自动引用，不累加为12倍。');
setReferenceBand('运营数据', 81, 25, '同一一级生产单元有多个产品时填写各产品比例，合计必须为100%。');

addPrompt('能源品种', ['B8:C52'], '能源品种', '先选择分析类别，再选择品种。产出显示名导入后归入对应物理能源池。');
addPrompt('用能单元', ['B8:D17'], '一级用能单元', '先维护一级单元。供能系统可继续维护二级供能子系统。');
addPrompt('用能单元', ['B22:B61', 'E22:E61', 'G22:H61'], '二级用能单元', '先选所属一级单元，再填名称。供能子系统需选择投入能源和产出能源。');
addPrompt('重点设备', ['B8:B27', 'D8:H27'], '重点设备', '先选择完整归属路径，再填写设备名称、类型、产出口径和主要能源。');
addPrompt('设备产出数据', ['G7:S26', 'U7:U26'], '设备产出', '空白表示未填报，0表示明确为0。缺少月份时可填写年度补录总量。');
addPrompt('能源消费', ['B6:C85', 'F6:F85'], '能源消费对象', '先选择归属层级和对象，再选择能源品种。设备和单元数量不向上重复累加。');
addPrompt('能源消费', ['I6:T85', 'V6:V85'], '能源消费数量', '空白表示未填报，0表示明确为0。缺少月份时可填写年度补录总量。');
addPrompt('能源成本', ['B6:B51', 'D6:O51', 'Q6:Q51'], '能源成本', '有成本数据时填写，没有时可不填。金额单位为万元，空白不等于0。');
addPrompt('能源转换与外供', ['B6:B15', 'I6:T15'], '转换产出', '选择供能子系统并填写产出数量，投入和产出能源由单元关系带出。');
addPrompt('能源转换与外供', ['B48:C87', 'F48:F87', 'H48:T87'], '能源外供', '选择来源类型、具体来源和接收方，再填写各月外供数量及凭证说明。');
addPrompt('运营数据', ['B6:D10', 'B16:F75', 'I16:T75', 'V16:V75'], '运营数据', '按指标类型选择对象和单位。空白表示未填，办公建筑面积只填年度值。');

for (const sheet of workbook.worksheets) sheet.eachRow({ includeEmpty: true }, (row) => row.eachCell({ includeEmpty: true }, (cell) => {
  const value = cell.value;
  if (!value || typeof value !== 'object') return;
  if ('formula' in value) cell.value = { formula: value.formula, ...(value.ref ? { ref: value.ref } : {}), ...(value.shareType ? { shareType: value.shareType } : {}) };
  else if ('sharedFormula' in value) cell.value = { sharedFormula: value.sharedFormula };
}));
workbook.calcProperties.fullCalcOnLoad = true;
workbook.calcProperties.forceFullCalc = true;
workbook.calcProperties.calcMode = 'auto';
await mkdir(new URL('../outputs/20261114-energy-import-redesign/', import.meta.url), { recursive: true });
const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
await writeFile(outputPath, bytes);
await writeFile(targetPath, bytes);
stdout.write(`updated ${targetPath.pathname}\n`);
stdout.write(`wrote ${outputPath.pathname}\n`);
