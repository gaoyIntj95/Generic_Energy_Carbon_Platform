import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { AnalysisAssistant } from '../src/pages/newPrototype/BalanceAiAssistant';
import { BalanceAiService } from '../server/balance-ai/service';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';
import { createBalanceDiagnosisDocx } from '../src/modules/energy-efficiency/balanceDiagnosisWord';
import { buildCostAiSnapshot } from '../src/pages/newPrototype/costAiSnapshot';

vi.mock('../src/pages/newPrototype/CostAiCharts', () => ({ default: () => <figure aria-label="成本分解图" /> }));
const snapshot: CostSnapshot = { scope: '测试企业', period: '2026年10月', baseline: '2026年9月', currentStatus: 'closed', baselineStatus: 'closed',
  production: { current: 120, previous: 100, unit: 't', sourceIds: ['production'] }, allocationGaps: [],
  rows: [{ name: '电力', unit: 'kWh', current: { cost: 120, quantity: 1150 }, previous: { cost: 100, quantity: 1000 } }] };
let root: Root; let container: HTMLDivElement; let service: BalanceAiService;
const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name)!;
const click = async (name: string) => act(async () => button(name).click());
const draft = async (text: string) => act(async () => {
  const field = container.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const requests: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
let failAnswer = false;
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); service = new BalanceAiService();
  requests.length = 0; failAnswer = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body)); const endpoint = url.split('/').at(-1)!; requests.push({ endpoint, body });
    if (endpoint === 'attachments') return Response.json({ attachment: service.receiveAttachment(body) });
    if (endpoint === 'cost-attachments') return Response.json({
      attachment: {
        ...service.receiveAttachment(body),
        preview: { status: 'parsed', excerpts: [{ location: '第 1 页', text: '分时费率 0.86' }], notices: [] },
      },
    });
    if (endpoint === 'cost-report') return Response.json({ report: await service.costReport(body.analysisId) });
    if (endpoint === 'report-pdf') return new Response('PDF', { headers: { 'Content-Type': 'application/pdf' } });
    if (endpoint === 'answer') {
      if (failAnswer) { failAnswer = false; return Response.json({ message: '本次问答暂不可用' }, { status: 503 }); }
      return Response.json(service.answer(body.analysisId, body.question, body.history, body.attachmentIds));
    }
    return Response.json({ analysis: { ...service.diagnoseCost(body.snapshot), conversation: { mode: 'local', model: '' } } });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); service.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const open = async (cost = snapshot) => {
  await act(async () => root.render(<AnalysisAssistant context={{ cost, period: cost.period, organization: cost.scope }} notify={() => undefined} />));
  await click('开始智能分析');
};

describe('成本助手草稿、附件与异常恢复', () => {
  it('核查事项仅在完整报告中展示，保留合并动作和归集范围', async () => {
    await open({ ...snapshot, rows: [...snapshot.rows,
      { name: '蒸汽', unit: 't', current: { cost: 22, quantity: 20 }, previous: { cost: 10, quantity: 10 } },
      { name: 'RDF', unit: 't', current: { cost: 22, quantity: 20 }, previous: { cost: 10, quantity: 10 } },
    ], allocationIssues: [{ object: '锅炉系统', energy: '天然气', parent: '动力中心' }] });
    expect(container.querySelector<HTMLElement>('[role="dialog"]')?.style.width).toBe('900px');
    expect(container.textContent).not.toContain('建立同品种的归集关系');
    expect(container.textContent).not.toContain('可比品种增支合计');
    expect(container.querySelector('[aria-label="待核查事项"]')).toBeNull();
    expect(container).not.toHaveTextContent('基本电费账单');
    expect(button('评估电费优化策略')).toBeDefined();
    await click('查看完整报告');
    const report = document.querySelector('.balance-report-page');
    expect(report).toHaveTextContent('配套核查事项');
    expect(report).toHaveTextContent('锅炉系统的天然气记录还没有和动力中心建立同品种的归集关系');
    expect(report).toHaveTextContent('蒸汽、RDF');
    expect(report).toHaveTextContent('基本电费账单');
  });

  it('专项分析保留待发送附件与草稿，随后发送附件回执，不声称读取正文', async () => {
    await open();
    expect(container.querySelector('[aria-label="待发送附件"]')).toBeNull();
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, 'files', { value: [new File(['pdf'], '能源账单.pdf', { type: 'application/pdf' })] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(requests.some((item) => item.endpoint === 'cost-attachments')).toBe(true));
    });
    expect(container.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('待确认');
    expect(container.querySelector('[aria-label="待发送附件"] details')).toBeNull();
    expect(container.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('第 1 页');
    expect(container.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('分时费率 0.86');
    await draft('电力费用为什么变化？');
    await click('评估电费优化策略');
    expect(container.querySelector('textarea')?.value).toMatch(/^电力费用为什么变化？\n.*电力计费策略优化/);
    expect(container.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('能源账单.pdf');
    expect(requests.some((item) => item.endpoint === 'answer')).toBe(false);
    await click('发送');
    expect(requests.filter((item) => item.endpoint === 'answer').at(-1)?.body.attachmentIds).toHaveLength(1);
    const conversation = container.querySelector('[role="log"]')!;
    expect(conversation.textContent).toContain('文件内容待人工核对');
    expect([...conversation.querySelectorAll('[aria-label="用户问题"]')].at(-1)?.textContent).toContain('能源账单.pdf');
    expect(conversation.querySelector('article header strong')?.textContent).toBe('AI用能成本优化助手');
    expect(conversation.textContent).toContain('复制回答');
    expect(container.querySelector('[aria-label="待发送附件"]')).toBeNull();
    expect(container.querySelector('textarea')?.value).toBe('');
  });

  it('专项请求失败保留背景，发送可重试；关闭时允许继续编辑', async () => {
    await open(); failAnswer = true;
    await click('评估电费优化策略');
    await click('发送');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('已保留本次输入');
    expect(container.querySelector('textarea')?.value).toContain('与2026年9月比较');
    expect(container.querySelector('textarea')?.value).toContain('如何验证节费效果');
    const close = container.querySelector<HTMLButtonElement>('[aria-label="关闭抽屉"]')!;
    await act(async () => close.click());
    expect(container.textContent).toContain('有尚未发送的问题或附件');
    await click('继续编辑'); await click('发送');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('潜在降本收益待评估');
    expect(container.querySelector('textarea')?.value).toBe('');
    expect(requests.filter((item) => item.endpoint === 'cost-diagnose')).toHaveLength(1);
  });

  it('12 月台账保留抽屉原有策略，完整报告将未来期间限定为记录核对', async () => {
    const december = buildCostAiSnapshot({ year: 2026, month: 12, period: 'month' }, '全企业', new Date('2026-11-24T04:00:00Z'));
    await open(december);
    const header = container.querySelector('[role="dialog"] header')!;
    expect(header.textContent).toContain('数据审核状态待核实');
    expect(header.textContent).toContain('本期尚未开始');
    expect(header.textContent).toContain('基期尚未完整结算');
    expect(container.textContent).not.toContain('已审核');
    expect(container.textContent).not.toContain('模拟数据');
    const cards = [...container.querySelectorAll('[aria-label="降本机会与优化策略"] article')];
    const titles = cards.map((card) => card.querySelector('strong')?.textContent);
    expect(titles).toEqual(['电力计费策略优化']);
    for (const card of cards) {
      expect(card.textContent).toContain('待验证');
      expect(card.textContent).toContain('待评估');
    }
    expect(container.textContent).toContain('482.60 万元');
    await click('查看完整报告');
    const report = document.querySelector('[role="dialog"][aria-label="用能成本分析与优化策略报告"]')!;
    expect(report.querySelector('.cost-core-summary .cost-status-warning')?.textContent).toContain('本期尚未开始');
    expect(report.querySelector('.cost-core-summary .cost-status-warning')?.textContent).toContain('基期尚未完整结算');
    expect(report.querySelector('.issue-list')?.textContent).toContain('先核对已录入记录及结算状态');
    expect(report.querySelector('.cost-strategy-card')).toBeNull();
    expect(report.querySelector('.cost-scenario')).toBeNull();
    expect(report.querySelector('.cost-change-contribution .cost-contribution-legend')?.textContent).toContain('电力10.0048.5%');
    expect(report.querySelector('.cost-chart-insight')?.textContent).toContain('本期尚未开始');
    const steamLegend = report.querySelector<HTMLButtonElement>('button[aria-label="查看蒸汽成本分析"]')!;
    await act(async () => steamLegend.click());
    expect(steamLegend.getAttribute('aria-pressed')).toBe('true');
    expect(report.querySelector('.cost-change-breakdown .cost-chart-insight [data-cost-screen-only] h4')?.textContent).toContain('蒸汽分析结论');
    expect(report.querySelector('.cost-change-contribution .ring-amount')?.textContent).toBe('20.60');
  });

  it('报告展示本期费用结构与增减支，导航到单独策略章节', async () => {
    await open({ ...snapshot, rows: [...snapshot.rows,
      { name: '蒸汽', unit: 't', current: { cost: 20, quantity: 20 }, previous: { cost: 30, quantity: 30 } },
      { name: '其他能源', unit: 't', current: { cost: 0, quantity: 0 }, previous: { cost: 0, quantity: 0 } },
    ] });
    await click('查看完整报告');
    const report = document.querySelector('[aria-label="用能成本分析与优化策略报告"]')!;
    expect(report.querySelector('.cost-core-summary h3')?.textContent).toContain('单位产量成本需核实口径');
    expect(report.querySelectorAll('.cost-metric-matrix .kicon')).toHaveLength(4);
    expect(report.querySelector('.cost-change-heading')?.textContent).toContain('2026年9月 至 2026年10月');
    expect(report.querySelectorAll('nav a')).toHaveLength(6);
    expect(report.querySelectorAll('.cost-strategy-report > .report-section')).toHaveLength(6);
    expect(report.textContent).not.toContain('数据与分析依据');
    expect(report.querySelector('.cost-change-contribution .cost-contribution-legend')?.textContent).toContain('电力20.00100%');
    expect(report.querySelector('.cost-change-contribution .cost-contribution-legend')?.textContent).not.toContain('蒸汽');
    expect(report.querySelector('.cost-report-comparison .cost-contribution-legend')?.textContent).toContain('电力120.0085.7%');
    expect(report.textContent).toContain('正向增支 20.00 万元，减支 10.00 万元');
    expect(report.querySelector('.cost-report-table')?.textContent).toContain('其他能源');
    expect(report.querySelector('.cost-strategy-card h3')?.textContent).toContain('核查电费结构与计费条件');
    expect(report.textContent).toContain('用电费用敏感性分析');
    const focusLink = report.querySelector<HTMLAnchorElement>('.issue-row')!;
    expect(focusLink.querySelector('strong')?.textContent).toBe('核查电费结构与计费条件');
    await act(async () => focusLink.click());
    expect(document.activeElement).toBe(report.querySelector(focusLink.hash));
    expect(report.querySelector('a[aria-current="location"]')?.textContent).toContain('降本措施与实施条件');
    expect(report.querySelector('.hero')?.textContent).toContain('按台账计算');
    expect(report.querySelector('.hero')?.textContent).not.toContain('含 AI 研判');
    expect(requests.map((item) => item.endpoint)).toEqual(['cost-diagnose', 'cost-report']);
  });

  it('联动图例和能源筛选，导出时保留综合分解及明细', async () => {
    await open({ ...snapshot, rows: [...snapshot.rows, { name: '蒸汽', unit: 't',
      current: { cost: 20, quantity: 20 }, previous: { cost: null, quantity: 10 } }] });
    await click('查看完整报告');
    const report = document.querySelector('[aria-label="用能成本分析与优化策略报告"]')!;
    await act(async () => report.querySelector<HTMLButtonElement>('button[aria-label="查看电力成本分析"]')!.click());
    expect(report.querySelector('.cost-report-tabs button[aria-pressed="true"]')?.textContent).toBe('电力');
    expect(report.querySelector('.cost-change-breakdown div[data-cost-screen-only] figcaption')?.textContent).toContain('电力成本变化分解');
    expect(report.querySelector('.cost-chart-insight [data-cost-screen-only] h4')?.textContent).toContain('电力分析结论');
    const steam = [...report.querySelectorAll<HTMLButtonElement>('.cost-report-tabs button')].find((item) => item.textContent === '蒸汽')!;
    await act(async () => steam.click());
    expect(report.querySelector('.cost-change-breakdown div[data-cost-screen-only]')?.textContent).toContain('缺少两期可比费用');

    const article = report.querySelector('article')!;
    const exportButtons = [...report.querySelectorAll('.toolbar button')];
    expect(exportButtons.map((item) => item.textContent)).toEqual(['导出 PDF', '导出 Word']);
    const blob = await createBalanceDiagnosisDocx(article);
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(blob);
    });
    const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
    expect(xml).toContain('综合成本变化分解');
    expect(xml).toContain('主要增支贡献占比');
    expect(xml).not.toContain('蒸汽分析结论');
    expect(xml).not.toContain('数据与分析依据');
    const originalURL = URL;
    vi.stubGlobal('URL', class extends originalURL { static createObjectURL = () => 'blob:test'; static revokeObjectURL = () => undefined; });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const pdfButton = [...report.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === '导出 PDF')!;
    await act(async () => pdfButton.click());
    const payload = JSON.stringify(requests.find(({ endpoint }) => endpoint === 'report-pdf')?.body);
    expect(payload).toContain('综合成本变化分解');
    expect(payload).toContain('主要增支贡献占比');
    expect(payload).not.toContain('蒸汽分析结论');
    expect(payload).not.toContain('数据与分析依据');
    expect(payload).not.toContain('"tag":"button"');
  });

  it('年度报告无可比基期时保留摘要状态，Word 正文保留指标及状态', async () => {
    await open({ ...snapshot, period: '2026年度', baseline: null, production: undefined,
      rows: snapshot.rows.map((row) => ({ ...row, previous: null })) });
    await click('查看完整报告');
    const article = document.querySelector('.cost-strategy-report')!;
    expect(article.querySelector('.issue-list .cost-overview-empty')?.textContent).toContain('同口径费用与用量基线');
    expect(article.querySelector('.cost-overview-decomposition .cost-overview-empty')?.textContent).toContain('缺少可比基期');
    expect(article.querySelector('.issue-row')).toBeNull();

    const word = await createBalanceDiagnosisDocx(article);
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(word);
    });
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(new DOMParser().parseFromString(xml, 'application/xml').querySelector('parsererror')).toBeNull();
    expect(xml).toContain('本期用能成本');
    expect(xml).toContain('120.00 万元');
    expect(xml).toContain('<w:pStyle w:val="CostStatus"/></w:pPr><w:r><w:t xml:space="preserve">数据审核状态待核实');
    expect(xml).toContain('缺少可比基期费用');
  });
});
