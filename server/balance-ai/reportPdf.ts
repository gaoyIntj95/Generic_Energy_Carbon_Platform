import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const elements = new Set('article header footer section aside div span h1 h2 h3 h4 h5 h6 p b strong small a ul ol li dl dt dd figure figcaption table caption thead tbody tr th td svg g path line polyline circle text'.split(' '));
const vectorNumbers = new Set(['x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'stroke-width', 'stroke-dasharray', 'viewBox', 'points', 'd']);
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function markup(node: unknown, depth = 0): string {
  if (typeof node === 'string') return escape(node);
  if (!node || typeof node !== 'object' || depth > 32) throw new Error('报告内容结构无效。');
  const { tag, attributes, children } = node as { tag?: string; attributes?: Record<string, unknown>; children?: unknown[] };
  if (!tag || !elements.has(tag) || !Array.isArray(children)) throw new Error('报告含有不支持的内容。');
  const pairs = Object.entries(attributes ?? {}).flatMap(([key, value]) => {
    if (typeof value !== 'string') return [];
    if (key === 'class' && /^[\w -]*$/.test(value)) return [[key, value]];
    if (['data-unsigned', 'data-report-prose'].includes(key) && value === '') return [[key, value]];
    if (key === 'style' && /^width:\s*\d{1,3}(?:\.\d+)?%;?$/.test(value)) return [[key, value]];
    if (vectorNumbers.has(key) && (key === 'd' ? /^[MLHVCSQTAZmlhvcsqtaz0-9eE .,+-]+$/ : /^[0-9eE .,+-]+$/).test(value)) return [[key, value]];
    if (['fill', 'stroke'].includes(key) && /^(none|currentColor|#[a-f0-9]{3,8})$/i.test(value)) return [[key, value]];
    if (['stroke-linejoin', 'stroke-linecap'].includes(key) && value === 'round') return [[key, value]];
    if (key === 'text-anchor' && /^(start|middle|end)$/.test(value)) return [[key, value]];
    return [];
  });
  if (tag === 'svg') pairs.push(['xmlns', 'http://www.w3.org/2000/svg']);
  return `<${tag}${pairs.map(([name, value]) => ` ${name}="${escape(value)}"`).join('')}>${children.map((child) => markup(child, depth + 1)).join('')}</${tag}>`;
}

function browserPath() {
  const configured = process.env.BALANCE_REPORT_BROWSER;
  if (configured) {
    if (!isAbsolute(configured) || !existsSync(configured)) throw new Error('PDF 排版浏览器路径无效，请核对 BALANCE_REPORT_BROWSER。');
    return configured;
  }
  const parents = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter((value): value is string => !!value);
  const candidates = [
    ...parents.flatMap((directory) => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((path) => join(directory, path))),
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const found = candidates.find(existsSync);
  if (!found) throw new Error('PDF 排版服务需要 Chromium、Chrome 或 Edge。请配置 BALANCE_REPORT_BROWSER。');
  return found;
}

let exporting = false;

export async function makeBalanceReportPdf(title: string, report: unknown) {
  if (exporting) throw new Error('当前正在生成另一份 PDF，请稍后重试。');
  const browser = browserPath();
  const body = markup(report);
  if (!body.startsWith('<article')) throw new Error('缺少报告正文。');
  exporting = true;
  const parent = resolve(tmpdir());
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(parent, 'balance-report-'));
    const printHtml = join(directory, 'report.html');
    const printPdf = join(directory, 'report.pdf');
    const cssFile = new URL('../../src/pages/newPrototype/balanceReportPage.css', import.meta.url);
    const [stylesheet, banner] = await Promise.all([
      readFile(cssFile, 'utf8'),
      readFile(new URL('./balanceReportBanner.webp', cssFile)),
    ]);
    const css = stylesheet.replace('./balanceReportBanner.webp', `data:image/webp;base64,${banner.toString('base64')}`);
    await writeFile(printHtml, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escape(title)}</title><style>body{margin:0}${css}</style></head><body><main class="balance-report-page balance-report-print">${body}</main></body></html>`, 'utf8');
    await run(browser, [
      '--headless=new', '--disable-gpu', '--disable-background-networking', '--no-first-run',
      '--no-pdf-header-footer', `--user-data-dir=${join(directory, 'profile')}`,
      `--print-to-pdf=${printPdf}`, pathToFileURL(printHtml).href,
    ], { timeout: 40_000, windowsHide: true });
    const result = await readFile(printPdf);
    if (result.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF 格式无效。');
    return result;
  } catch (error) {
    if (directory) throw new Error('PDF 排版生成失败，请检查服务端浏览器及字体配置后重试。', { cause: error });
    throw error;
  } finally {
    exporting = false;
    if (directory && /^balance-report-[^/\\]+$/.test(relative(parent, resolve(directory)))) {
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => undefined);
    }
  }
}
