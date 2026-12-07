import ExcelJS from 'exceljs';
import { readFile } from 'node:fs/promises';

export async function workbookFixture(edit?: (w: ExcelJS.Workbook) => void) {
  const w = new ExcelJS.Workbook();
  await w.xlsx.load(await readFile('src/modules/data-management/energy-import-review-20261112.xlsx') as unknown as Parameters<typeof w.xlsx.load>[0]);
  for (const sheet of w.worksheets) {
    const formulas: { cell: ExcelJS.Cell; formula: string; result: ExcelJS.CellValue }[] = [];
    sheet.eachRow(row => row.eachCell(cell => { if (cell.type === ExcelJS.ValueType.Formula) formulas.push({ cell, formula: cell.formula, result: cell.result }); }));
    for (const { cell, formula, result } of formulas) cell.value = { formula, result } as ExcelJS.CellFormulaValue;
  }
  // Empty only the writable blocks in a COPY. Keep the real template structure and formulas.
  const blocks: [string, number, number, number[]][] = [
    ['能源品种', 7, 52, [2,3,4,5,6,7]], ['用能单元', 7, 17, [2,3,4,5]], ['用能单元', 21,61,[2,5,7,8,9]],
    ['重点设备',7,27,[2,4,5,6,7,8,10]], ['设备产出数据',7,26,[7,8,9,10,11,12,13,14,15,16,17,18,19,21,24]],
    ['能源消费',6,85,[2,3,6,9,10,11,12,13,14,15,16,17,18,19,20,22,25]], ['能源成本',6,51,[2,4,5,6,7,8,9,10,11,12,13,14,15,17,20]],
    ['能源转换与外供',6,15,[2,9,10,11,12,13,14,15,16,17,18,19,20,26]], ['能源转换与外供',19,28,[6,9,10,11,12,13,14,15,16,17,18,19,20]], ['能源转换与外供',48,87,[2,3,6,8,9,10,11,12,13,14,15,16,17,18,19,20]],
    ['运营数据',6,10,[2,3,4,6]], ['运营数据',16,75,[2,3,4,5,6,9,10,11,12,13,14,15,16,17,18,19,20,22,25]], ['运营数据',84,143,[4,8]],
  ];
  for (const [name,start,end,cols] of blocks) for (let r=start;r<=end;r++) for (const c of cols) w.getWorksheet(name)!.getCell(r,c).value = null;
  w.getWorksheet('能源品种')!.getCell('B2').value=2026;
  for (const [name,values] of [
    ['能源品种',{ B8:'电力',C8:'电力',D8:'kWh',E8:0.1229,F8:'kgce/kWh' }],
    ['能源消费',{ B6:'企业',C6:'全厂',F6:'电力',I6:100,J6:200 }],
    ['能源成本',{ B6:'电力',D6:10,E6:20 }],
  ] as const) for (const [cell,value] of Object.entries(values)) w.getWorksheet(name)!.getCell(cell).value=value;
  edit?.(w);
  return Buffer.from(await w.xlsx.writeBuffer());
}

