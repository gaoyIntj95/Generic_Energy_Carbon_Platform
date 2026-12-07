import { copyFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import { loadWorkbook } from '../energy-import/parser.ts';
import type { CostAttachmentPreview } from '../../src/modules/energy-efficiency/costAttachment.ts';

const require = createRequire(import.meta.url);
const maxPages = 10;
const maxRows = 80;
const maxColumns = 24;
const maxText = 18_000;
const maxImagePixels = 16_000_000;
const textLimitNotice = '预览已达到文字上限，请按需拆分原文件。';

async function createOcr() {
  const languages = ['chi_sim', 'eng'];
  const langPath = await mkdtemp(join(tmpdir(), 'cost-ocr-'));
  try {
    await Promise.all(languages.map((code) => {
      const fileName = code + '.traineddata.gz';
      const source = join(dirname(require.resolve('@tesseract.js-data/' + code)), '4.0.0_best_int', fileName);
      return copyFile(source, join(langPath, fileName));
    }));
    return await createWorker(languages.join('+'), undefined, { langPath, cacheMethod: 'none', errorHandler: () => undefined });
  } finally {
    await Promise.all(languages.map(code => rm(join(langPath, code + '.traineddata.gz'), { force: true })));
    await rmdir(langPath);
  }
}

export async function parseCostAttachment(extension: string, bytes: Buffer, isoDates = false): Promise<CostAttachmentPreview> {
  const excerpts: CostAttachmentPreview['excerpts'] = [];
  const notices: string[] = [];
  let remaining = maxText;
  let worker: Awaited<ReturnType<typeof createOcr>> | undefined;

  function add(location: string, value: string) {
    const text = value.trim();
    if (!text) return;
    if (text.length >= remaining) notices.push(textLimitNotice);
    if (!remaining) return;
    excerpts.push({ location, text: text.slice(0, remaining) });
    remaining -= Math.min(text.length, remaining);
  }

  async function recognize(image: Buffer) {
    worker ??= await createOcr();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('图片识别超时，请上传较小或更清晰的文件。')), 12_000);
      });
      const result = await Promise.race([worker.recognize(image), deadline]);
      return result.data.text;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    if (extension === '.xlsx') {
      const workbook = await loadWorkbook(bytes);
      for (const sheet of workbook.worksheets.slice(0, 8)) {
        if (sheet.rowCount > maxRows || sheet.columnCount > maxColumns) {
          notices.push(`工作表「${sheet.name}」仅预览前 ${maxRows} 行、${maxColumns} 列。`);
        }
        for (let index = 1; index <= Math.min(sheet.rowCount, maxRows) && remaining; index++) {
          const row = sheet.getRow(index);
          const populated: string[] = [];
          for (let column = 1; column <= Math.min(row.cellCount, maxColumns); column++) {
            const cell = row.getCell(column);
            const value = isoDates && cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : cell.text.trim();
            if (value) populated.push(`${cell.address} ${value}`);
          }
          add(`${sheet.name} · 第 ${index} 行`, populated.join(' | '));
        }
      }
      if (workbook.worksheets.length > 8) notices.push('仅预览前 8 张工作表。');
      if (!remaining) notices.push(textLimitNotice);
    } else if (extension === '.pdf') {
      const pdfAssets = dirname(require.resolve('pdfjs-dist/package.json'));
      const task = getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: join(pdfAssets, 'cmaps') + '/',
        cMapPacked: true,
        standardFontDataUrl: join(pdfAssets, 'standard_fonts') + '/',
        useSystemFonts: true,
        maxImageSize: maxImagePixels,
        enableXfa: false,
      });
      try {
        const document = await task.promise;
        if (document.numPages > maxPages) notices.push(`仅预览前 ${maxPages} 页，请拆分文件后补充其他页面。`);
        for (let index = 1; index <= Math.min(document.numPages, maxPages); index++) {
          if (!remaining) {
            notices.push(textLimitNotice);
            break;
          }
          const page = await document.getPage(index);
          const location = `第 ${index} 页`;
          try {
            const content = await page.getTextContent();
            let text = content.items.flatMap((item) => 'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []).join('').trim();
            if (!text) {
              const size = page.getViewport({ scale: 1 });
              const scale = Math.min(2, 1800 / Math.max(size.width, size.height));
              const viewport = page.getViewport({ scale });
              const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
              await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
              text = await recognize(canvas.toBuffer('image/png'));
            }
            if (text.trim()) add(location, text);
            else notices.push(location + '未识别到文字。');
          } finally {
            page.cleanup();
          }
        }
      } finally {
        await task.destroy();
      }
    } else {
      const matchesFormat = extension === '.png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
      if (!matchesFormat) throw new Error('图片内容与文件格式不符，请重新选择原文件。');
      const image = await loadImage(bytes);
      if (!image.width || !image.height || image.width * image.height > maxImagePixels) {
        throw new Error('图片尺寸过大或无法读取，请压缩图片后重试。');
      }
      add('第 1 张图片 · OCR', await recognize(bytes));
    }
  } catch (error) {
    notices.push(error instanceof Error && /^(图片|工作簿)/.test(error.message)
      ? error.message : '文件内容读取失败，请检查文件是否损坏或加密后重新上传。');
  } finally {
    await worker?.terminate();
  }
  if (!excerpts.length && !notices.length) notices.push('未识别到可用文字，请换用清晰的原件。');
  return { excerpts, notices: [...new Set(notices)], status: excerpts.length ? (notices.length ? 'partial' : 'parsed') : 'failed' };
}
