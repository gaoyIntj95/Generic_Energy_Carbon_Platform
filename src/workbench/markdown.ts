import { Marked, Renderer } from 'marked';
import DOMPurify from 'dompurify';

const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

function documentUrl(href: string, source: string, base: string) {
  if (/^(?:javascript|data|vbscript|file):/i.test(href.trim())) return null;
  const root = new URL(base, window.location.href);
  const url = new URL(href, new URL(source, root));
  return ['http:', 'https:'].includes(url.protocol) ? url : null;
}

export function renderMarkdown(markdown: string, source = 'docs/08-prd-通用工业企业能碳SaaS平台需求规格说明书-0920.md', base = import.meta.env.BASE_URL) {
  const renderer = new Renderer();
  renderer.heading = function (heading) {
    const anchor = heading.text.match(/\s+\{#([A-Za-z][A-Za-z0-9_-]*)\}\s*$/);
    const title = this.parser.parseInline(heading.tokens).replace(/\s+\{#[A-Za-z][A-Za-z0-9_-]*\}\s*$/, '');
    return `<h${heading.depth}${anchor ? ` id="${anchor[1]}" data-requirement="${anchor[1]}" tabindex="0" title="定位对应原型区域"` : ''}>${title}</h${heading.depth}>\n`;
  };
  renderer.link = function (link) {
    const url = documentUrl(link.href, source, base);
    const label = this.parser.parseInline(link.tokens);
    return url ? `<a href="${escape(url.href)}" data-markdown-href="${escape(link.href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
  };
  renderer.image = function (image) {
    const url = documentUrl(image.href, source, base);
    if (!url) return escape(image.text);
    if (url.origin !== window.location.origin) return `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">查看原文图片：${escape(image.text || '图片')} ↗</a>`;
    return `<img src="${escape(url.href)}" data-markdown-href="${escape(image.href)}" alt="${escape(image.text)}" loading="lazy">`;
  };
  const parser = new Marked({ renderer, gfm: true, breaks: true });
  return DOMPurify.sanitize(parser.parse(markdown, { async: false }), { ADD_ATTR: ['target', 'data-requirement', 'data-markdown-href', 'tabindex'], FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style'] });
}

export function updateCostTableIndentation(container: HTMLElement) {
  let inCostSection = false;
  const cells: HTMLTableCellElement[] = [];
  for (const element of container.querySelectorAll('h1,h2,h3,h4,table')) {
    if (element.tagName === 'TABLE') {
      if (inCostSection) cells.push(...element.querySelectorAll<HTMLTableCellElement>('td'));
    } else {
      inCostSection = element.id === 'REQ-AI-ANALYSIS';
    }
  }
  if (!cells.length) return;

  // Measure natural wrapping before applying indentation, including after the pane widens.
  cells.forEach((cell) => cell.classList.remove('multiline-cell'));
  const range = container.ownerDocument.createRange();
  const wrapped = cells.filter((cell) => {
    const text = cell.textContent?.replace(/\s/g, '') ?? '';
    if (text.length < 16) return false;
    range.selectNodeContents(cell);
    const lines = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
    return lines.some((line) => line.top >= lines[0].bottom);
  });
  wrapped.forEach((cell) => cell.classList.add('multiline-cell'));
}
