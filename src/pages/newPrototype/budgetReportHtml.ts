import pageCss from './balanceReportPage.css?raw';
import banner from './balanceReportBanner.webp?inline';
import { budgetReportNavigation } from '../../modules/energy-efficiency/budgetReportAnalysis';

import costBanner from './costReportBanner.png?inline';
import { costReportNavigation } from './CostStrategyReport';

export function createBudgetReportHtml(article: Element, title: string, prefix = '') {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  const cost = article.classList.contains('cost-strategy-report');
  const copy = article.cloneNode(true) as Element;
  copy.querySelectorAll('[data-cost-screen-only]').forEach(node => node.remove());
  copy.querySelectorAll('[data-cost-overall][hidden]').forEach(node => node.removeAttribute('hidden'));
  copy.querySelectorAll('button[data-cost-legend]').forEach((button) => {
    const label = copy.ownerDocument.createElement('span');
    label.append(...button.childNodes);
    button.replaceWith(label);
  });
  const css = pageCss.replaceAll('./costReportBanner.png', costBanner).replaceAll('./balanceReportBanner.webp', banner);
  const links = (cost ? costReportNavigation : budgetReportNavigation).map(({ id, label, number }) =>
    `<a class="nav-link" href="#${escape(prefix + id)}"><span class="num">${number}</span>${label}</a>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>${escape(title)}</title><style>${css}</style></head>
  <body><div class="balance-report-page ${cost ? "cost-report-page" : "budget-report-page"}"><header class="topbar"><b>${cost ? "AI用能成本优化助手" : "AI能碳预算助手"} / 完整诊断报告</b></header>
  <div class="workspace"><aside class="sidebar"><h3>报告目录</h3><nav class="side-nav" aria-label="报告章节">${links}</nav></aside>
  <main class="main">${copy.outerHTML}</main></div></div></body></html>`;
}
