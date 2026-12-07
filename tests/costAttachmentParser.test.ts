// @vitest-environment node
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createCanvas } from '@napi-rs/canvas';
import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { balanceAiHandler } from '../server/balance-ai/http';
import { BalanceAiService, type BalanceAttachment } from '../server/balance-ai/service';

function samplePdf(content: string, image?: Buffer) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 160] /Resources << /Font << /F1 4 0 R >> /XObject << /Img 6 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  if (image) {
    objects.push(`<< /Type /XObject /Subtype /Image /Width 600 /Height 160 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n${image.toString('latin1')}\nendstream`);
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}

it('parses cost attachments through upload and preserves locations and failure states', async () => {
  const handler = balanceAiHandler(new BalanceAiService());
  const server = createServer((req, res) => void handler(req, res, () => res.end()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not start');
  async function upload(fileName: string, bytes: Buffer, endpoint = 'cost-attachments') {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/balance-ai/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, size: bytes.length, contentBase64: bytes.toString('base64') }),
    });
    const body = await response.json() as { attachment?: BalanceAttachment; code?: string };
    return { status: response.status, ...body };
  }

  try {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('班次明细').addRow(['分时费率', 0.86]);
    const spreadsheet = Buffer.from(await workbook.xlsx.writeBuffer());
    const excel = await upload('分时费率.xlsx', spreadsheet);
    expect(excel.status).toBe(201);
    expect(excel.attachment?.preview).toMatchObject({
      status: 'parsed', excerpts: [{ location: '班次明细 · 第 1 行', text: 'A1 分时费率 | B1 0.86' }],
    });
    workbook.worksheets[0].getCell('A81').value = '超出预览范围';
    const partial = await upload('长班次表.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(partial.attachment?.preview).toMatchObject({ status: 'partial', notices: ['工作表「班次明细」仅预览前 80 行、24 列。'] });

    const pdf = await upload('账单.pdf', samplePdf('BT /F1 32 Tf 24 80 Td (Rate 0.86) Tj ET'));
    expect(pdf.attachment?.preview).toMatchObject({ status: 'parsed', excerpts: [{ location: '第 1 页', text: 'Rate 0.86' }] });

    const canvas = createCanvas(600, 160);
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 600, 160);
    context.fillStyle = 'black';
    context.font = '50px sans-serif';
    context.fillText('Rate 0.86', 30, 95);
    const jpeg = canvas.toBuffer('image/jpeg');
    for (const [name, bytes] of [
      ['账单.png', canvas.toBuffer('image/png')],
      ['账单.jpeg', jpeg],
      ['扫描账单.pdf', samplePdf('q 600 0 0 160 0 0 cm /Img Do Q', jpeg)],
    ] as const) {
      const result = await upload(name, bytes);
      expect(result.attachment?.preview, name).toMatchObject({ status: 'parsed' });
      expect(result.attachment?.preview?.excerpts[0].text, name).toContain('0.86');
    }

    const invalid = await upload('损坏.png', Buffer.from('invalid'));
    expect(invalid.attachment?.preview).toMatchObject({ status: 'failed', excerpts: [] });
    expect(await upload('不支持.docx', Buffer.from('invalid'))).toMatchObject({ status: 400, code: 'ATTACHMENT_INVALID' });
    expect((await upload('既有入口.xlsx', spreadsheet, 'attachments')).attachment?.preview).toBeUndefined();
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}, 60_000);

it('binds an operating workbook to a run and persists the cited rows as unverified evidence', async () => {
  const service = new BalanceAiService(null, undefined, ':memory:');
  const objects = ['生产车间B', '动力中心'].map((name, index) => ({
    id: 'workshop-' + index, name, kind: '一级用能单元', parent: '测试企业', evidence: [], gaps: [], consumption: [],
  }));
  const input = { organization: '测试企业', period: '2026年6月', cutoff: '未记录', issues: [], attachmentIds: [],
    facts: { period: { year: 2026, month: 6, grain: 'month' as const }, objects, allocations: [] } };
  const saved = { owner: 'test-owner', fingerprint: 'test-source' };
  try {
    const first = service.diagnose(input, saved);
    const second = service.diagnose(input, saved);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('设备运行记录');
    sheet.addRow(['用能单元', '日期', '设备', '运行时长(h)', '停机通电时长(h)']);
    sheet.addRow(['生产车间B', new Date('2026-06-15T00:00:00Z'), '空压机', 8, 2]);
    sheet.addRow(['生产车间B', '2026-06-16', '排风机', 8, 0]);
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const upload = { fileName: '运行台账.xlsx', mediaType: '', size: bytes.length, contentBase64: bytes.toString('base64') };
    const file = await service.receiveBalanceAttachment(upload, first.analysisId, saved.owner);
    expect(file.operatingLog).toMatchObject({ object: '生产车间B', period: '2026-06', rowCount: 2, stoppedPoweredRows: 1 });
    expect(service.history!.messages(first.analysisId).messages).toHaveLength(0);

    const supplement = { objectId: 'workshop-0', provider: '未注明', source: file.fileName, eventPeriod: '2026-06' };
    expect(() => service.recordSupplement(second.analysisId, '核对待机', supplement, [file.id])).toThrow('不属于本轮');
    expect(() => service.recordSupplement(first.analysisId, '核对待机', { ...supplement, objectId: 'workshop-1' }, [file.id])).toThrow('不符');
    const answer = await service.answerSaved(first.analysisId, 'operation-evidence-1', '核对待机', [file.id], 0, undefined, supplement);
    expect(answer).toMatchObject({ supplement: { status: '待核实' },
      sources: [{ label: '运行台账.xlsx · 设备运行记录 · 第 2 行' }] });
    expect(answer.answer).toContain('有 1 条填有停机通电时长');
    expect(answer.supplement?.operatingLog?.excerpts[0].text).toContain('2026-06-15');
    expect((await service.answerSaved(first.analysisId, 'operation-evidence-1', '核对待机', [file.id], 0, undefined, supplement)).requestId).toBe(answer.requestId);
    expect(service.history!.messages(first.analysisId).messages).toHaveLength(1);
    expect(service.readDiagnosis(first.analysisId, 0).result.diagnosis).toEqual(first.diagnosis);

    const pdf = samplePdf('BT /F1 32 Tf 24 80 Td (Meter check 0.86) Tj ET');
    const material = await service.receiveBalanceAttachment({ fileName: '巡检.pdf', mediaType: 'application/pdf',
      size: pdf.length, contentBase64: pdf.toString('base64') }, first.analysisId, saved.owner);
    expect(material.operatingLog).toBeUndefined();
    expect(material.preview?.excerpts).toEqual([{ location: '第 1 页', text: 'Meter check 0.86' }]);
    const receipt = await service.answerSaved(first.analysisId, 'pdf-preview-00001', '请查看巡检记录', [material.id], 0);
    expect(receipt.supplement).toBeUndefined();
    expect(receipt.answer).toContain('待核实');
    expect(service.history!.findTurn(first.analysisId, 'pdf-preview-00001')?.attachments[0].preview).toEqual(material.preview);

    const damaged = await service.receiveBalanceAttachment({ fileName: '损坏.png', mediaType: 'image/png',
      size: 3, contentBase64: Buffer.from('bad').toString('base64') }, first.analysisId, saved.owner);
    await expect(service.answerIntelligently(first.analysisId, '检查附件', [], [damaged.id])).rejects.toThrow('未能读取');

    const longBook = new ExcelJS.Workbook();
    longBook.addWorksheet('记录').addRow(['x'.repeat(18_000)]);
    const longBytes = Buffer.from(await longBook.xlsx.writeBuffer());
    const clipped = await service.receiveBalanceAttachment({ fileName: '长记录.xlsx', mediaType: '',
      size: longBytes.length, contentBase64: longBytes.toString('base64') }, first.analysisId, saved.owner);
    expect(clipped.preview?.status).toBe('partial');
    expect(clipped.preview?.excerpts[0].text).toHaveLength(18_000);
    expect(clipped.preview?.notices).toContain('预览已达到文字上限，请按需拆分原文件。');

    const source = { ...supplement, source: '用户现场说明' };
    const statement = '现场发现部分设备仍通电。';
    await service.answerSaved(first.analysisId, 'site-observation-1', statement, [], 0, undefined, source);
    const correction = await service.answerSaved(first.analysisId, 'site-correction-1', statement, [], 0, undefined,
      { ...source, objectId: 'workshop-1', correctsRequestId: 'site-observation-1' });
    expect(correction.supplement).toMatchObject({ object: '动力中心', status: '待核实', correctsRequestId: 'site-observation-1' });
    expect(service.history!.findTurn(first.analysisId, 'site-observation-1')?.supplement?.object).toBe('生产车间B');
    await expect(service.answerSaved(first.analysisId, 'site-correction-2', statement, [], 0, undefined,
      { ...source, objectId: 'workshop-1', correctsRequestId: 'site-observation-1' })).rejects.toThrow('已有更正');

    sheet.addRow(['生产车间B', '2026-07-01', '风机', 1, 1]);
    const mixed = Buffer.from(await workbook.xlsx.writeBuffer());
    const rejected = await service.receiveBalanceAttachment({ ...upload, size: mixed.length, contentBase64: mixed.toString('base64') },
      first.analysisId, saved.owner);
    expect(rejected.operatingLog).toBeUndefined();
    expect(() => service.recordSupplement(first.analysisId, '核对待机', supplement, [rejected.id])).toThrow('未能识别');
  } finally {
    service.close();
  }
}, 60_000);
