import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { AnnualForecastInterval } from '../src/pages/newPrototype/AnnualForecastInterval';
import { AnalysisAssistant } from '../src/pages/newPrototype/BalanceAiAssistant';
import { BalanceAiService } from '../server/balance-ai/service';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';
import type { CostSnapshot } from '../src/modules/energy-efficiency/costAiContract';
import type { BudgetSnapshot } from '../src/modules/energy-efficiency/budgetAnalysis';

vi.mock('../src/pages/newPrototype/CostAiCharts', () => ({ default: () => <figure aria-label="成本分解图" /> }));
const cost: CostSnapshot = { scope: '全企业', period: '2026年6月', baseline: '2026年5月', allocationGaps: [],
  rows: [{ name: '电力', unit: 'kWh', current: { cost: 120, quantity: 1500000 }, previous: { cost: 100, quantity: 1400000 } }] };
const budget = (): BudgetSnapshot => ({ current: { kind: 'energy', year: 2026, scope: '全企业', target: { value: 1600, version: 1 },
  closedMonths: 10, actual: [...Array(10).fill(100), null, null], previous: Array(12).fill(80), comparable: true,
  excluded: ['RDF'], energySeries: [], previousEnergySeries: [],
  production: { unit: 't', basis: '企业登记产品总产量', products: 1, actual: [...Array(10).fill(10), null, null], previous: Array(12).fill(8) },
}, units: [] });
let root: Root;
let container: HTMLDivElement;
let service: BalanceAiService;
const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.replace(/\s*→\s*$/, '').trim() === name)!;
const click = async (name: string) => act(async () => button(name).click());
const ask = async (question: string) => {
  await act(async () => {
    const field = container.querySelector<HTMLTextAreaElement>('#balance-ai-message')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, question);
    field.dispatchEvent(new Event('input', {bubbles:true}));
  });
  await click('发送');
};
const report = () => document.querySelector('.budget-report-page[role="dialog"]')!;
const closeReport = async () => act(async () => report().querySelector<HTMLButtonElement>('[aria-label="关闭分析报告"]')!.click());
const input = async (name: string, value: string) => act(async () => {
  const field = container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const select = async (value: 'baseline' | 'production' | 'savings') => click({ baseline: '清除试算', production: '生产计划情景', savings: '节能措施情景' }[value]);
const pasteMonths = async (month: number, text: string) => act(async () => {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
  container.querySelector<HTMLInputElement>(`[name="month-${month}"]`)!.dispatchEvent(event);
});
function sixMonthBudget() {
  const snapshot = budget();
  snapshot.current.closedMonths = 6;
  snapshot.current.actual = [...Array(6).fill(100), ...Array(6).fill(null)];
  if (snapshot.current.kind === 'energy' && snapshot.current.production) {
    snapshot.current.production.actual = [...Array(6).fill(10), ...Array(6).fill(null)];
    snapshot.current.energySeries = [{ id: 'electricity', name: '电力', months: snapshot.current.actual }];
    snapshot.current.previousEnergySeries = [{ id: 'electricity', name: '电力', months: snapshot.current.previous }];
  }
  return snapshot;
}
const openingReply = () => Response.json({ mode: 'deepseek', answer: '这是基准模型解读，不能视为新方案结论。' });
function useApi(opening: (context?: { kind: string }) => Promise<Response> = async () => openingReply(), model = true) {
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.endsWith('/opening')) return opening(body.scenarioContext);
    if (url.endsWith('/conversation-status')) return Response.json(service.readConversation(body.analysisId, body.scenarioContext));
    if (url.endsWith('/budget-scenario')) return Response.json(service.simulateBudget(body.analysisId, body.kind, body.values, body.source, body.carbonParameters));
    if (url.endsWith('/cost-attachments')) return Response.json({ attachment: await service.receiveCostAttachment(body) });
    if (url.endsWith('/answer')) return Response.json(service.answer(body.analysisId, body.question, body.history, body.attachmentIds, body.scenarioContext));
    const analysis = url.endsWith('/cost-diagnose') ? service.diagnoseCost(body.snapshot) : service.diagnoseBudget(body.snapshot);
    return Response.json({ analysis: { ...analysis, conversation: { mode: model ? 'deepseek' : 'local', model: 'test' } } });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
async function render(kind: 'cost' | 'budget', snapshot: CostSnapshot | BudgetSnapshot = kind === 'cost' ? cost : budget()) {
  const context = kind === 'cost' ? { cost: snapshot as CostSnapshot, period: (snapshot as CostSnapshot).period, organization: '测试企业' }
    : { budget: snapshot as BudgetSnapshot, period: '2026年度', organization: '测试企业' };
  await act(async () => root.render(<AnalysisAssistant context={context} notify={() => undefined} />));
}
beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); service = new BalanceAiService();
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); service.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('成本和预算沿用结论与证据并读', () => {
  it.each(['cost', 'budget'] as const)('首次分析等待期间 %s 报告入口原位置灰，结果返回后启用', async kind => {
    let finish!: () => void;
    const endpoint = kind === 'cost' ? 'cost-diagnose' : 'budget-diagnose';
    vi.stubGlobal('fetch', vi.fn((url: string, options: RequestInit) => new Promise<Response>(resolve => {
      expect(url).toMatch(new RegExp('/' + endpoint + '$'));
      const { snapshot } = JSON.parse(String(options.body));
      finish = () => resolve(Response.json({ analysis: kind === 'cost' ? service.diagnoseCost(snapshot) : service.diagnoseBudget(snapshot) }));
    })));
    await render(kind);
    await click('开始智能分析');
    const reportButton = button('查看完整报告');
    expect(reportButton).toBeDisabled();
    expect(reportButton.closest('[aria-label="分析记录与报告"]')).toBe(button('分析记录').closest('[aria-label="分析记录与报告"]'));
    await act(async () => finish());
    expect(button('查看完整报告')).toBe(reportButton);
    expect(reportButton).toBeEnabled();
  });

  it('成本深度研判只展示 AI 正文，同一入口可重试并刷新解读', async () => {
    const opening = vi.fn().mockResolvedValueOnce(Response.json({ mode: 'local', answer: '系统规则内容' })).mockResolvedValueOnce(Response.json({
      mode: 'deepseek',
      answer: '优先判断：先核对电费。\n\n**先做什么：**核对两期账单。\n\n怎么决定: 确认计费条件后再评估。',
    })).mockResolvedValueOnce(Response.json({ mode: 'deepseek', answer: '优先判断：优先核对燃气账单。' }))
      .mockResolvedValueOnce(Response.json({ message: '模型暂不可用' }, { status: 503 }));
    const fetch = useApi(opening);
    await render('cost'); await click('开始智能分析');
    expect(container.querySelector('aside[role="dialog"]')).toHaveStyle({ width: '900px' });
    expect(container.textContent).toContain('120.00 万元');
    const overview = container.querySelector('[aria-label="费用概览"]')!;
    expect(overview).not.toHaveTextContent('已具备完整分解的品种');
    expect(overview).not.toHaveTextContent('个能源品种可以比较');
    expect(overview.querySelector('p')).not.toHaveTextContent('120.00 万元');
    expect(container.querySelector('[aria-label="成本分解图"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="综合分析结论"]')).toBeNull();
    expect(opening).not.toHaveBeenCalled();
    expect([...container.querySelectorAll('button')].filter((item) => item.textContent === '查看完整报告')).toHaveLength(1);
    expect(button('查看完整报告').closest('form')).toBe(button('分析记录').closest('form'));
    expect(button('查看完整报告').closest('header')).toBeNull();
    const judgment = container.querySelector('[aria-label="AI智能研判"]')!;
    await click('深度研判');
    expect(judgment).not.toHaveTextContent(/系统规则内容|规则建议|收起研判|按本轮依据重新研判/);
    expect(judgment.querySelector('[role="alert"]')).toHaveTextContent('本次 AI 研判未完成');
    await click('深度研判');
    expect([...judgment.querySelectorAll('p[data-indent] strong')].map(label => label.textContent)).toEqual(['优先判断：', '先做什么：', '怎么决定:']);
    await click('深度研判');
    expect(judgment).toHaveTextContent('优先核对燃气账单');
    expect(judgment).not.toHaveTextContent('先核对电费');
    await click('深度研判');
    expect(judgment).toHaveTextContent('优先核对燃气账单');
    expect(judgment.querySelector('[role="alert"]')).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('cost-diagnose'))).toHaveLength(1);
    await click('电力费用上升的主要原因是什么？');
    expect(container.querySelector('textarea')?.value).toContain('2026年6月');
    const requests = fetch.mock.calls.filter(([url]) => url.endsWith('/opening')).map(([, options]) => JSON.parse(String(options.body)));
    expect(requests).toHaveLength(4);
    expect(requests.every(request => request.refresh && request.analysisId === requests[0].analysisId)).toBe(true);
  });

  it('成本缺少用量不伪造完整归因，没有候选措施时不把账单核查当机会', async () => {
    useApi(undefined, false);
    await render('cost', { ...cost, rows: cost.rows.map((row) => ({ ...row, current: { cost: 120, quantity: null } })) });
    await click('开始智能分析');
    expect(container.textContent).toContain('驱动因素仍需补齐用量依据');
    expect(container.textContent).toContain('本轮暂无可验证的优化方向');
    expect(container.textContent).not.toContain('AI 解读完成');
    expect(container.querySelector('[aria-label="费用概览"]')).toHaveTextContent('尚未解释金额 +20.00 万元');
    expect(container.textContent).not.toContain('品种 0 / 1');
  });

  it('成本策略评估带入比较期间和对象，保留原草稿并由用户发送', async () => {
    const fetch = useApi(undefined, false);
    await render('cost', { ...cost, currentStatus: 'closed', baselineStatus: 'closed',
      reportEvidence: { production: { comparable: true, basis: '同产品同口径' } },
      production: { current: 110, previous: 100, unit: 't', sourceIds: ['production'] } });
    await click('开始智能分析');
    const field = container.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '保留我尚未发送的问题');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('评估电费优化策略');
    expect(field.value).toMatch(/^保留我尚未发送的问题\n.*电力计费策略优化/);
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/answer'))).toBe(false);
    await click('发送');
    const requests = fetch.mock.calls.filter(([url]) => url.endsWith('/answer'));
    expect(requests).toHaveLength(1);
    const body = JSON.parse(String(requests[0][1].body));
    expect(body.question).toContain('电力计费策略优化');
    expect(body.question).toContain('全企业（企业费用）');
    expect(body.question).toContain('2026年5月');
    expect(body.question).toContain('如何验证节费效果');
    expect(body.attachmentIds).toEqual([]);
    expect(container.querySelector('[role="log"]')?.textContent).toContain('潜在降本收益待评估');
    const drawer = container.querySelector('[role="dialog"]')!;
    expect([...drawer.querySelectorAll(':scope > header button')].map((item) => item.textContent?.trim())).toEqual(['×']);
    expect(button('分析记录').closest('form')).toBe(button('查看完整报告').closest('form'));
    expect(drawer.querySelectorAll('details')).toHaveLength(0);
    expect(drawer.querySelector('[aria-label="AI智能研判"] button')).toHaveTextContent('深度研判');
    expect(field.placeholder).toBe('继续提问，或补充能源账单及运行资料...');
  });

  it('成本助手应用旧对话范围时一起恢复比较基期', async () => {
    const fetch = useApi(undefined, false);
    const original = { ...cost, baseline: '2025年6月' };
    const applyScope = vi.fn(() => {
      root.render(<AnalysisAssistant context={{ cost: original, period: original.period, organization: '测试企业' }}
        notify={() => undefined} onApplyHistoryFilters={applyScope} />);
    });
    const renderCost = async (snapshot: CostSnapshot) => act(async () => root.render(
      <AnalysisAssistant context={{ cost: snapshot, period: snapshot.period, organization: '测试企业' }}
        notify={() => undefined} onApplyHistoryFilters={applyScope} />,
    ));
    await renderCost(original);
    await click('开始智能分析');
    await act(async () => {
      const field = container.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '六月对比上年同月');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('发送');
    await renderCost(cost);
    await click('分析记录');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find(
      (item) => item.textContent?.includes('六月对比上年同月'),
    )?.click());
    expect(container.textContent).toContain('基期 2025年6月');
    expect(button('继续此对话')).toBeUndefined();
    await click('应用原范围并核验');
    expect(applyScope).toHaveBeenCalledWith({ year: 2026, period: 'month', month: 6, compareYear: true }, 'cost');
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('cost-diagnose'))).toHaveLength(2);
    expect(button('继续此对话')).toBeEnabled();
  });

  it('从预算对话试算并修订，缺少月份时保留原输入且不调用计算', async () => {
    const fetch = useApi(undefined, false);
    await render('budget', sixMonthBudget());
    await click('开始智能分析');
    const manual = button('生产计划情景').closest('section');
    expect(manual).toBe(button('节能措施情景').closest('section'));
    expect(manual).toHaveAttribute('aria-label', '情景设置');
    const field = container.querySelector('textarea')!;
    const send = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click('发送');
    };
    const requests = () => fetch.mock.calls.filter(([url]) => url.endsWith('/budget-scenario'));
    await send('试算9月起每月净节能量10tce');
    expect(container.textContent).toContain('还需补充 7、8 月');
    expect(field.value).toBe('试算9月起每月净节能量10tce');
    expect(requests()).toHaveLength(0);
    await send('试算7—8月每月净节能量0tce，9月起每月净节能量10tce');
    expect(JSON.parse(String(requests()[0][1].body)).values).toEqual([0, 0, 10, 10, 10, 10]);
    expect(container.querySelector('[role="log"]')).toHaveTextContent('较基准预测减少 40 tce');
    expect(button('查看完整报告')).toBeEnabled();
    expect(container.querySelector('form:has([name="month-7"])')?.closest('section')).toBe(manual);
    expect(manual).not.toHaveAttribute('open');
    await send('把11月改为15tce');
    expect(JSON.parse(String(requests()[1][1].body)).values).toEqual([0, 0, 10, 10, 15, 10]);
    expect(container.querySelector('[role="log"]')).toHaveTextContent('较基准预测减少 45 tce');
    expect(container.querySelector('[role="log"]')).toHaveTextContent('较基准预测减少 40 tce');
    await send('试算下半年每月计划产量12吨');
    expect(JSON.parse(String(requests()[2][1].body))).toMatchObject({ kind: 'production', values: Array(6).fill(12) });
  });

  it('对话理解单月增产比例并展示依据，推荐试算复用基准且保留未发送输入', async () => {
    const fetch = useApi(undefined, false);
    await render('budget', sixMonthBudget()); await click('开始智能分析');
    const field = container.querySelector('textarea')!;
    const write = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const requests = () => fetch.mock.calls.filter(([url]) => url.endsWith('/budget-scenario'));
    expect(container.querySelector('[aria-label="预算执行进度"]')).toHaveTextContent('75.0%');
    await write('如果12月份产量增加20%，全年用能会是多少？');
    await click('发送');
    expect(JSON.parse(String(requests()[0][1].body))).toMatchObject({
      kind: 'production', values: [10, 10, 10, 10, 10, 12],
    });
    expect(container.querySelector('[role="log"]')).toHaveTextContent('较基准预测增加 20 tce');
    const log = container.querySelector('[role="log"]')?.textContent;
    await write('这个输入还没发出');
    await select('savings');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="填入节能措施实施"]')!.click());
    await click('开始试算');
    expect(JSON.parse(String(requests()[1][1].body))).toMatchObject({
      kind: 'savings', values: [1, 0, 0, 0, 0, 0], source: expect.stringContaining('示例假设'),
    });
    expect(field.value).toBe('这个输入还没发出');
    expect(container.querySelector('[aria-label="情景预测结果"] table')).toHaveTextContent('全年预计用能1,200.001,199.00-1');
    await select('savings');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="填入节能措施实施"]')!.click());
    await click('开始试算');
    expect(requests()).toHaveLength(2);
    expect(container.querySelector('[role="log"]')?.textContent).toBe(log);
    await write('如果6月份产量增加20%，全年用能会是多少？');
    await click('发送');
    expect(requests()).toHaveLength(2);
    expect(container.textContent).toContain('该月份没有可用于试算的剩余月份预测');
  });

  it('模型工具返回经核对的自由表述参数后，同步计算、手动配置和报告', async () => {
    const fetch = useApi();
    const snapshot = budget();
    if (snapshot.current.kind === 'energy') {
      snapshot.current.excluded = [];
      snapshot.current.energySeries = [{ id: 'power', name: '电力', months: snapshot.current.actual }];
      snapshot.current.previousEnergySeries = [{ id: 'power', name: '电力', months: snapshot.current.previous }];
    }
    await render('budget', snapshot); await click('开始智能分析');
    const source = '11月计划产量12t，12月计划产量14t，按这份排产草案试算';
    expect(container.querySelector('[aria-label="描述试算条件"]')).toBeNull();
    const field = container.querySelector<HTMLTextAreaElement>('footer textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, source);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelector('footer textarea')).toHaveValue(source);
    fetch.mockImplementationOnce(async () => Response.json({ answer: '已核对排产假设。', mode: 'deepseek',
      trialInput: { kind: 'production', values: [12, 14], source } }));
    await act(async () => field.form!.requestSubmit());
    expect(container.querySelector('[role="alert"]')?.textContent).toBeUndefined();
    expect(fetch.mock.calls.slice(-2).map(([url]) => url.split('/').at(-1))).toEqual(['answer', 'budget-scenario']);
    expect(container.querySelector('[name="month-12"]')).toHaveValue(14);
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('1,260.00');
    expect(button('查看完整报告')).toBeEnabled();
  });

  it('智能研判失败时保留预算结果，提示重试且隐藏内部错误', async () => {
    let attempts = 0;
    useApi(async () => {
      attempts++;
      return attempts === 1 ? Response.json({ message: '请使用指定的分析对象格式' }, { status: 400 }) : openingReply();
    });
    await render('budget'); await click('开始智能分析');
    const control = container.querySelector('[aria-label="AI智能研判"]')!;
    expect(control).toHaveTextContent('AI研判生成失败');
    expect(control).not.toHaveTextContent('指定的分析对象格式');
    expect(button('查看完整报告')).toBeEnabled();
    await click('重试');
    expect(control).not.toHaveTextContent('AI研判生成失败');
    expect(control).toHaveTextContent('这是基准模型解读');
    expect(attempts).toBe(2);
  });

  it('从对话附件读取 Excel 月度数据并使用原表出处试算', async () => {
    const fetch = useApi(undefined, false);
    await render('budget');
    await click('开始智能分析');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('节能计划').addRows([['月份', '净节能量（tce）'], ['11月', 10], ['12月', 20]]);
    const contents = new Uint8Array(await workbook.xlsx.writeBuffer());
    const file = new File([contents], '月度节能计划.xlsx');
    const chooser = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(chooser, 'files', { value: [file] });
    await act(async () => {
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith('/cost-attachments'))).toBe(true));
      const index = fetch.mock.calls.findIndex(([url]) => url.endsWith('/cost-attachments'));
      await fetch.mock.results[index].value;
    });
    expect(container.textContent).toContain('试算月度表可发送');
    const field = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '按附件试算');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('发送');
    const call = fetch.mock.calls.find(([url]) => url.endsWith('/budget-scenario'));
    expect(JSON.parse(String(call?.[1].body))).toMatchObject({ kind: 'savings', values: [10, 20], source: '月度节能计划.xlsx · 节能计划' });
    expect(container.querySelector('[role="log"]')).toHaveTextContent('较基准预测减少 30 tce');
  });

  it('只剩一个月时保留单行表格，隐藏批量入口并拦截多行粘贴', async () => {
    useApi();
    const snapshot = budget();
    if (snapshot.current.kind !== 'energy') throw new Error('需要用能预算');
    snapshot.current.closedMonths = 11;
    snapshot.current.actual = [...Array(11).fill(100), null];
    await render('budget', snapshot); await click('开始智能分析'); await select('savings');
    expect(container.querySelectorAll('input[name^="month-"]')).toHaveLength(1);
    expect(container.querySelector('[name="monthly-value"]')).toBeNull();
    await pasteMonths(12, '10\r\n');
    await pasteMonths(12, '20\n30');
    expect(container.textContent).toContain('只剩 1 个月');
    expect(container.querySelector<HTMLInputElement>('[name="month-12"]')?.value).toBe('10');
  });

  it('六个月生产计划可按列粘贴并逐月修改，整次拒绝非法或超出月份的内容', async () => {
    const fetch = useApi();
    await render('budget', sixMonthBudget()); await click('开始智能分析'); await select('production');
    expect(container.querySelectorAll('input[name^="month-"]')).toHaveLength(6);
    await pasteMonths(7, '10\r\n11\r\n12\r\n13\r\n14\r\n15\r\n');
    expect(container.querySelector<HTMLInputElement>('[name="month-12"]')?.value).toBe('15');
    await pasteMonths(9, '20\n21');
    await input('month-10', '22');
    await pasteMonths(7, '30\n错误\n40');
    expect(container.textContent).toContain('请只粘贴一列');
    expect(container.querySelector<HTMLInputElement>('[name="month-7"]')?.value).toBe('10');
    await pasteMonths(11, '1\n2\n3');
    expect(container.textContent).toContain('只剩 2 个月');
    expect(container.querySelector<HTMLInputElement>('[name="month-11"]')?.value).toBe('14');
    await pasteMonths(8, '1\t2');
    await pasteMonths(8, '1\n\n2');
    await pasteMonths(8, '-1');
    expect(container.querySelector<HTMLInputElement>('[name="month-8"]')?.value).toBe('11');
    await input('source', '下半年生产计划');
    await act(async () => container.querySelector<HTMLFormElement>('form:has([name="month-7"])')!.requestSubmit());
    const request = fetch.mock.calls.find(([url]) => url.endsWith('/budget-scenario'));
    expect(JSON.parse(String(request?.[1].body)).values).toEqual([10, 11, 20, 22, 14, 15]);
    expect(button('查看完整报告')).toBeEnabled();
    await pasteMonths(7, '9\n10');
    expect(button('查看完整报告')).toBeEnabled();
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('参数尚未应用');
    await click('查看完整报告');
    expect(report().querySelector('.hero')).toHaveTextContent('基准预测');
    await closeReport();
  });

  it.each(['production', 'savings'] as const)('多月 %s 填一次即可试算，展开后仍可调整单月', async kind => {
    const fetch = useApi();
    await render('budget', sixMonthBudget()); await click('开始智能分析'); await select(kind);
    const monthly = () => container.querySelector<HTMLInputElement>('[name="monthly-value"]')!;
    expect(container.querySelector('[name="month-7"]')?.closest('details')).toBeNull();
    await input('monthly-value', '10');
    await input('source', '下半年计划');
    const calculate = () => act(async () => monthly().form!.requestSubmit());
    await calculate();
    const scenarioCalls = () => fetch.mock.calls.filter(([url]) => url.endsWith('/budget-scenario'));
    expect(JSON.parse(String(scenarioCalls()[0][1].body))).toMatchObject({ kind, values: Array(6).fill(10) });
    expect(button('查看完整报告')).toBeEnabled();
    await click('查看完整报告');
    expect(report().querySelector('.hero')).toHaveTextContent(kind === 'production' ? '生产计划情景' : '节能措施情景');
    await closeReport();
    await input('month-8', '8');
    expect(monthly().value).toBe('');
    expect(monthly().placeholder).toBe('已有分月数值');
    expect(button('查看完整报告')).toBeEnabled();
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('参数尚未应用');
    await calculate();
    expect(JSON.parse(String(scenarioCalls()[1][1].body)).values).toEqual([10, 8, 10, 10, 10, 10]);
    await input('monthly-value', '12');
    await calculate();
    expect(JSON.parse(String(scenarioCalls()[2][1].body)).values).toEqual(Array(6).fill(12));
  });

  it('开场期间仍可配置情景，草稿和失败试算保留上一次有效结果', async () => {
    let resolve!: (reply: Response) => void;
    const fetch = useApi((context) => context?.kind === 'savings'
      ? Promise.resolve(Response.json({ mode: 'deepseek', answer: '这是节能措施情景解读。' }))
      : new Promise((done) => { resolve = done; }));
    await render('budget'); await click('开始智能分析');
    expect(container.querySelector('aside[role="dialog"]')).toHaveStyle({ width: '900px' });
    expect(button('节能措施情景')).toBeEnabled();
    expect(container.textContent).toContain('折标系数为零');
    await act(async () => resolve(openingReply()));
    const overview = () => container.querySelector('[aria-label="综合研判"]')!;
    const scenario = () => container.querySelector('[aria-labelledby="budget-scenario-title"]')!;
    expect(overview().textContent).toContain('1,200.00');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
    expect(container.querySelector('[aria-labelledby="budget-control-title"]')?.textContent).toContain('按当前折标统计范围');
    expect(overview().querySelector('[aria-label="数据核验提醒"]')?.textContent).toContain('有条件测算结果');
    expect(scenario().textContent).not.toContain('基准模型解读');
    const reportButton = button('查看完整报告');
    expect(reportButton).toBeEnabled();
    await select('savings');
    expect(scenario().textContent).not.toContain('全年基准 1,200.00');
    expect(button('查看完整报告')).toBeEnabled();
    expect(button('查看情景报告')).toBeUndefined();
    expect(button('查看完整报告')).toBe(reportButton);
    await input('month-11', '110'); await input('month-12', '20'); await input('source', '待核实措施计划');
    const runScenario = () => act(async () => container.querySelector<HTMLFormElement>('form:has([name="month-11"])')!.requestSubmit());
    await runScenario();
    expect(scenario().querySelector('[role="alert"]')?.textContent).toContain('各月节能量应在该月基准用量以内');
    expect(scenario().querySelector<HTMLInputElement>('[name="source"]')?.value).toBe('待核实措施计划');
    await input('month-11', '10'); await input('month-12', '20'); await input('source', '已核实措施计划');
    await runScenario();
    expect(scenario().textContent).toContain('1,170.00');
    expect(reportButton).toBeEnabled();
    expect(scenario().textContent).toContain('全年用能减少 30.00 tce');
    expect(scenario().querySelector('figure')).toBeNull();
    expect(overview().textContent).toContain('1,200.00');
    expect(overview().textContent).toContain('400.00 tce');
    const strategy = () => container.querySelector('[aria-label="AI智能研判"]')!;
    expect(strategy()).not.toHaveTextContent('这是基准模型解读');
    expect(strategy()).toHaveTextContent('本轮尚未生成AI研判');
    expect(strategy()).toHaveTextContent('查看研判依据');
    expect(strategy()).toHaveTextContent('重新研判');
    expect(strategy().querySelector('[aria-label="AI能碳预算助手回答"]')).toBeNull();
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeInTheDocument();
    expect(strategy().textContent).not.toContain('这是节能措施情景解读');
    await ask('请复核当前选中且已完成的情景试算。解释相对基准的变化和主要输入，区分已填写的依据、尚需核实的执行条件和数据限制。基准预测或情景尚未重算时，请提示先完成所选情景试算。');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('全年约 1,170 tce');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('相对基准变化最大的是12月');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('核对节能测算基线');
    const reply = container.querySelector('[role="log"] [aria-label="AI能碳预算助手回答"]')!;
    expect(reply.querySelector('svg')).toBeInTheDocument();
    const paragraphs = [...reply.querySelectorAll('p')];
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[0]).toHaveTextContent('全年约 1,170 tce');
    expect(paragraphs[1]).toHaveTextContent('相对基准变化最大的是12月');
    expect(paragraphs[2]).toHaveTextContent('核对节能测算基线');
    const answerRequest = fetch.mock.calls.find(([url]) => url.endsWith('/answer'));
    expect(JSON.parse(String(answerRequest?.[1].body)).scenarioContext).toEqual({ kind: 'savings', pending: false });
    await input('month-11', '15');
    expect(scenario().textContent).toContain('1,170');
    expect(scenario().textContent).toContain('参数尚未应用');
    await input('month-11', '110');
    await runScenario();
    expect(scenario().querySelector('[role="alert"]')).toHaveTextContent('各月节能量应在该月基准用量以内');
    expect(scenario().querySelector('[aria-label="情景预测结果"] table')).toHaveTextContent('1,170.00');
    expect(overview().textContent).not.toContain('1,170');
    expect(strategy().textContent).not.toContain('这是节能措施情景解读');
    expect(button('查看完整报告')).toBeEnabled();
    await click('查看完整报告');
    expect(report().querySelector('.hero')).toHaveTextContent('基准预测');
    await closeReport();
    await select('baseline');
    expect(container.textContent).toContain('这是基准模型解读');
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('opening'))).toHaveLength(1);
    expect(container.querySelector('[role="log"]')).not.toHaveTextContent('全年约 1,170 tce');
    await click('分析记录');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find(
      (item) => item.textContent?.includes('节能措施情景'),
    )?.click());
    expect(container.querySelector('[aria-label="历史对话记录"]')?.textContent).toContain('全年约 1,170 tce');
    expect(button('继续此对话')).toBeEnabled();
    const originalId = JSON.parse(String(answerRequest?.[1].body)).analysisId;
    service.simulateBudget(originalId, 'savings', [15, 20], '更新措施计划');
    const openOriginal = async () => {
      await click('分析记录');
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find(
        (item) => item.textContent?.includes('节能措施情景'),
      )?.click());
    };
    await click('返回当前对话');
    await openOriginal();
    expect(container.querySelector('[aria-label="历史对话操作"]')?.textContent).toContain('原试算结果已更新');
    expect(button('继续此对话')).toBeUndefined();
    expect(button('重新分析基准预测')).toBeEnabled();
    await click('打开节能措施情景试算');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
    expect(container.querySelector('[aria-labelledby="budget-scenario-title"]')?.textContent).not.toContain('全年基准 1,200.00');
    expect(container.querySelector<HTMLInputElement>('[name="month-11"]')?.value).toBe('');
    await openOriginal();
    await click('重新分析基准预测');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
  });

  it('碳预算没有月度依据时只解读核算缺口，不出现能源情景或虚构预测', async () => {
    useApi();
    await render('budget', { current: { kind: 'carbon', year: 2026, scope: '全企业', target: { value: 1000, version: 1 }, annual: null, unavailable: '同边界核算依据待补齐' }, units: [] });
    await click('开始智能分析');
    expect(container.textContent).toContain('同边界核算依据');
    expect(container.textContent).toContain('预测依据不足');
    expect(button('节能措施情景')).toBeUndefined();
    await click('降碳措施情景');
    expect(container.textContent).toContain('请先补齐碳基准预测的依据，再填写措施预计净减排量');
    expect(container.querySelector('[name="month-11"]')).toBeNull();
    expect(container.querySelector('dl')?.textContent).toContain('tCO₂e');
    expect(container.querySelector('dl')?.textContent).not.toContain('tce');
  });

  it('零预算目标不输出余量或执行率达标判断', async () => {
    useApi(undefined, false);
    const snapshot = budget(); snapshot.current.target = { value: 0, version: 1 };
    await render('budget', snapshot); await click('开始智能分析');
    expect(container.querySelector('[aria-label="综合研判"]')?.textContent).toContain('先核实零目标含义');
    expect(container.querySelector('dl')?.lastElementChild?.textContent).toContain('零预算待核实');
    expect(container.textContent).not.toMatch(/Infinity|NaN/);
  });

  it('碳预算范围未明时保留覆盖估算，两种情景均不生成正式差额', async () => {
    useApi(undefined, false);
    const current = buildBudgetInput('carbon', 2026, '全企业', null, new Date('2026-11-24T00:00:00+08:00'), true);
    current.target = { value: 400000, version: 1 };
    await render('budget', { current, units: [] });
    await click('开始智能分析');
    const estimateGap = () => container.querySelector('[aria-label="综合研判"] dl > div:last-child dd')?.textContent;
    const runScenario = () => act(async () => container.querySelector<HTMLFormElement>('form:has([name="month-11"])')!.requestSubmit());
    expect(estimateGap()).not.toMatch(/\d/);
    const comparison = container.querySelector('[aria-label="预算差额研判"]')!;
    expect(comparison).toHaveTextContent('受限研判');
    expect(comparison.querySelector('figure')).toHaveAttribute('aria-label', expect.stringContaining('全年覆盖估算 321,802.14 tCO₂e'));
    expect(comparison.querySelector('figure')).toHaveAttribute('aria-label', expect.stringContaining('年度预算 400,000 tCO₂e'));
    expect(comparison.textContent).not.toMatch(/预算执行率|预计超额/);
    await click('生产计划情景');
    await input('productionUnit', 't');
    await input('intensity', '0.9');
    await input('month-11', '30000'); await input('month-12', '33000'); await input('source', '已核对产品结构的生产计划');
    await runScenario();
    expect(estimateGap()).not.toMatch(/\d/);
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('正式预算差额待核对');
    await click('降碳措施情景');
    expect(container.querySelector('[name="sourceId"]')).toBeNull();
    expect(container.querySelector('[aria-label="11月预计净减排量（tCO₂e）"]')).toBeInTheDocument();
    expect(container.textContent).not.toContain('查看能源取数与年度分摊依据');
    await input('month-11', '50000'); await input('month-12', '0'); await input('source', '降碳措施估算台账');
    await runScenario();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('净减排量不能超过当月基准排放');
    await pasteMonths(11, '570.3\r\n285.15\r\n');
    await runScenario();
    expect(estimateGap()).not.toMatch(/\d/);
    expect(container.textContent).toContain('全年排放减少 855.45 tCO₂e');
    await click('查看完整报告');
    const report = document.querySelector('[aria-label="碳排放预算研判与管控策略报告"]')!;
    expect(report.textContent).not.toMatch(/79,053\.31|78,197\.86|78,083\.66/);
    expect(report.textContent).toContain('各月预计排放为基准排放减去措施预计净减排量');
    expect(report.textContent).toContain('降碳措施估算台账');
    expect(report.textContent).toContain('生产计划情景');
    expect(report.textContent).toContain('降碳措施情景（当前）');
    expect(report.querySelector('.hero')).toHaveTextContent('按台账计算');
    expect(report.querySelector('.hero')).not.toHaveTextContent('依据快照');
  });

  it('方案尚未试算也保留当前实绩已经超预算的事实', async () => {
    useApi(undefined, false);
    const snapshot = budget(); snapshot.current.target = { value: 900, version: 1 };
    await render('budget', snapshot); await click('开始智能分析'); await select('savings');
    expect(container.querySelector('[aria-labelledby="budget-scenario-title"]')?.textContent).not.toContain('全年基准 1,200.00');
    expect(container.querySelector('[aria-label="综合研判"]')?.textContent).toContain('已记录实绩超过年度目标 100 tce');
    expect(container.querySelector('[aria-labelledby="budget-actions-title"]')?.textContent).toContain('后续措施只能减少新增用能');
  });

  it('年度区间、预算和刻度共用同一数轴，临近的标注分行显示', async () => {
    await act(async () => root.render(<AnnualForecastInterval target={200} interval={{
      year: 2026, unit: 'tce', aggregation: '年度联合路径', p10: 80, p50: 81, p90: 82,
    }} />));
    const chart = container.querySelector('svg')!;
    const groups = [...chart.querySelectorAll('g')];
    const positions = groups.map(group => Number(group.querySelector('line')!.getAttribute('x2')));
    const ticks = [...chart.querySelectorAll(':scope > text')];
    const zero = Number(ticks[0].getAttribute('x'));
    const full = Number(ticks.at(-1)!.getAttribute('x'));
    for (const [i, value] of [80, 81, 82, 200].entries()) {
      expect((positions[i] - zero) / (full - zero)).toBeCloseTo(value / 200);
    }
    expect(new Set(groups.slice(0, 3).map(group => group.querySelector('text')!.getAttribute('y'))).size).toBe(3);
  });

  it('无数据质量问题时隐藏核验提醒，分别展示实际执行率和基准预测执行率', async () => {
    useApi(undefined, false);
    const snapshot = budget();
    if (snapshot.current.kind === 'energy') snapshot.current.excluded = [];
    await render('budget', snapshot); await click('开始智能分析');
    const drawer = container.querySelector('[aria-label="AI能碳预算助手"]')!;
    expect(drawer.querySelector('[aria-label="数据核验提醒"]')).toBeNull();
    expect(drawer.textContent).not.toContain('优先核对年度预算的能源品种边界');
    expect([...drawer.querySelectorAll('[aria-label="综合研判"] dl dd')].map((item) => item.textContent)).toEqual([
      '1,600.00 tce', '1,000.00 tce', '1,200.00 tce', '400.00 tce',
    ]);
    const execution = drawer.querySelector('[aria-label="综合研判"]')!;
    const control = drawer.querySelector('[aria-labelledby="budget-control-title"]')!;
    expect(control.querySelector('figure')).toHaveTextContent('62.5%');
    expect(document.querySelector('[role="dialog"][aria-label="预测详情"]')).toBeNull();
    expect(drawer.querySelector('[aria-label="数据与依据"]')).toBeNull();
    expect(drawer.querySelector('#budget-scenario-title')).toHaveAttribute('aria-expanded', 'false');
    expect(drawer.querySelectorAll('[aria-label="继续分析的问题"] button')).toHaveLength(2);
    expect(drawer.querySelector('[aria-label="年度预测区间"]')).toBeNull();
    expect(execution.textContent).not.toContain('待核验');
    await click('余量形成原因？');
    expect(drawer.querySelector('footer textarea')?.value).toContain('截至10月');
  });

  it('目标缺失仍展示可用预测，缺月时仅展示连续实绩及缺口', async () => {
    useApi(undefined, false);
    const snapshot = budget();
    snapshot.current.target = null;
    await render('budget', snapshot); await click('开始智能分析');
    expect(container.querySelector('h3')?.textContent).toContain('年度目标待配置');
    expect(container.querySelector('dl')?.lastElementChild?.textContent).toContain('预算待配置');
    expect(container.querySelector('[aria-label="综合研判"]')).toHaveTextContent('1,200.00');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
    expect(container.querySelector('[aria-label="综合研判"]')?.textContent).not.toMatch(/\d+\.\d%/);
    if (snapshot.current.kind === 'energy') snapshot.current.actual[5] = null;
    const updated = { ...snapshot, current: { ...snapshot.current, scope: '测试单元' } };
    await render('budget', updated);
    expect(container.querySelector('[aria-label="数据核验提醒"]')?.textContent).toContain('6月缺少完整能源消费记录');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
    expect(container.querySelector('dl')?.textContent).toContain('截至5月');
  });

  it('基准预测超出目标时显示差额方向及不同截止月份对应的预测', async () => {
    useApi(undefined, false);
    const snapshot = budget();
    snapshot.current.target = { value: 1100, version: 2 };
    if (snapshot.current.kind === 'energy') snapshot.current.closedMonths = 9;
    await render('budget', snapshot); await click('开始智能分析');
    expect(container.querySelector('h3')?.textContent).toContain('基准预测高于年度目标');
    expect(container.querySelector('dl')?.lastElementChild?.textContent).toContain('预计超预算量100.00 tce');
    expect(container.querySelector('[aria-labelledby="budget-trend-title"]')).toHaveTextContent('10月 · 基准预测');
    expect(container.querySelector('[aria-labelledby="budget-actions-title"]')?.textContent).toContain('预算压减需求为 100 tce');
    expect(container.querySelector('[aria-labelledby="budget-risks-title"]')?.textContent).toContain('预测年度超预算');
  });

  it('优先展示影响年度预算决策的数据质量及超预算风险', async () => {
    useApi(undefined, false);
    const snapshot = budget();
    snapshot.current.target = { value: 700, version: 1 };
    if (snapshot.current.kind === 'energy') {
      snapshot.current.actual[8] = null;
      snapshot.current.energySeries = [{ id: 'power', name: '电力', months: snapshot.current.actual }];
      snapshot.current.previousEnergySeries = [{ id: 'power', name: '电力', months: snapshot.current.previous }];
    }
    await render('budget', snapshot); await click('开始智能分析');
    const risks = container.querySelector('[aria-labelledby="budget-risks-title"]')!;
    const actions = container.querySelector('[aria-labelledby="budget-actions-title"]')!;
    expect(risks.querySelector('details')).toBeNull();
    expect(actions.querySelector('details')).toBeNull();
    expect(actions.querySelector('li p')).toBeVisible();
    expect([...risks.querySelectorAll('article h5')].slice(0, 3).map((item) => item.textContent)).toEqual([
      '折标与预算口径待核对', '月度消费记录不完整', '年度预算已超出',
    ]);
    expect(risks.textContent).not.toContain('电力用能同比变化最大');
  });

  it('展示独立单元缺目标的覆盖数量，区分一般能耗变化，并把管理行动交给本轮对话', async () => {
    useApi(undefined, false);
    const now = new Date('2026-11-24T00:00:00+08:00');
    const current = buildBudgetInput('energy', 2026, '全企业', null, now);
    const units = [
      { ...current, scope: '甲车间', target: null },
      { ...current, scope: '乙车间', target: { value: 8000, version: 1 } },
      { ...current, scope: '往年车间', year: 2025, target: null },
    ];
    await render('budget', { current, units }); await click('开始智能分析');
    const risks = container.querySelector('[aria-labelledby="budget-risks-title"]')!;
    expect([...risks.querySelectorAll(':scope > div h5')].map((item) => item.textContent)).toEqual([
      '年度预算余量较大', '月度预算尚未配置', '部分用能单元未配置预算',
    ]);
    expect(risks.textContent).toContain('2 个一级用能单元中，1 个已配置目标。');
    expect(risks.textContent).not.toContain('原煤用能同比变化最大');
    expect(risks.textContent).not.toContain('往年车间');
    await act(async () => [...risks.querySelectorAll('article')].find(item => item.textContent?.includes('部分用能单元未配置预算'))!.querySelector('button')!.click());
    await click('发送');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('分别为甲车间');
    const question = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, '是否需要调整年度用能预算？');
      question.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('发送');
    const answers = [...container.querySelectorAll('[role="log"] [aria-label="AI能碳预算助手回答"]')];
    expect(answers.at(-1)?.textContent).toContain('建议复核年度预算目标');
    expect(answers.at(-1)?.textContent).toContain('复核年度目标的编制依据');
    await click('余量形成原因？'); await click('发送');
    expect(container.querySelector('[role="log"]')).toHaveTextContent('需核对预算编制采用的同期计划产量');
    expect(container.querySelector('[role="log"]')).toHaveTextContent('核实节能成果还需措施基线及实施后记录');
  });

  it('未启用AI时可核对当前依据，保留查看完整报告入口', async () => {
    useApi(async () => Response.json({ mode: 'local', answer: '按已核实数据保留基础判断。', judgment: {
      state: 'limited', items: [{ title: '当前折标范围', origin: 'rule', analysis: '按已核实数据保留基础判断。', sources: [] }],
      limitations: [], rejected: 0, aiFailure: '模型未启用。',
    } }), false);
    await render('budget'); await click('开始智能分析');
    expect(container.querySelector('[aria-label="数据与依据"]')).toBeNull();
    for (const name of ['查看数据与依据', '查看分月明细', '查看预测详情', '查看分析依据与适用范围', '复制研判', '按本轮依据重新研判']) expect(button(name)).toBeUndefined();
    const judgment = container.querySelector('[aria-label="AI智能研判"]')!;
    await act(async () => judgment.querySelector<HTMLButtonElement>('button')!.click());
    expect(judgment).toHaveTextContent('AI补充分析未完成');
    expect(judgment).toHaveTextContent('按已核实数据保留基础判断。');
    expect(judgment).not.toHaveTextContent('重点核查方向');
    const basis = judgment.querySelector<HTMLDetailsElement>('details')!;
    expect(basis).not.toHaveAttribute('open');
    await act(async () => basis.querySelector('summary')!.click());
    expect(basis).toHaveAttribute('open');
    expect(basis).toHaveTextContent('规则预测');
    expect(button('查看完整报告')).toBeEnabled();
  });

  it('碳预算接口降级为本地摘要时不将摘要展示成AI结果', async () => {
    useApi(async () => Response.json({ mode: 'local', answer: '本地规则摘要测试内容' }));
    const current = buildBudgetInput('carbon', 2026, '全企业', null, new Date('2026-11-24T00:00:00+08:00'), true);
    await render('budget', { current, units: [] }); await click('开始智能分析');
    const judgment = container.querySelector('[aria-label="AI智能研判"]')!;
    expect(judgment.querySelector('button[aria-expanded="false"]')).toHaveTextContent('深度研判');
    expect(judgment).not.toHaveTextContent('本地规则摘要测试内容');
    expect(judgment.querySelector('[aria-label="AI研判正文"]')).toBeNull();
    expect(judgment).toHaveTextContent('尚未生成AI研判');
    expect(container.querySelector('[aria-label="预算差额研判"]')).toHaveTextContent('受限研判');
  });

  it('互斥展开保留草稿，比例只折算一次，编辑后明确保留旧结果', async () => {
    const fetch = useApi(undefined, false);
    await render('budget'); await click('开始智能分析');
    const scenarioToggle = () => container.querySelector<HTMLButtonElement>('#budget-scenario-title')!;
    const judgmentToggle = () => container.querySelector<HTMLButtonElement>('[aria-label="AI智能研判"] > button')!;
    await act(async () => scenarioToggle().click());
    await select('savings');
    await act(async () => {
      const mode = container.querySelector<HTMLSelectElement>('select[name="measure-mode"]')!;
      mode.value = 'percent'; mode.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await input('month-11', '1'); await input('month-12', '2'); await input('source', '经核查的分月节能假设');
    await act(async () => judgmentToggle().click());
    expect(scenarioToggle()).toHaveAttribute('aria-expanded', 'false');
    await act(async () => scenarioToggle().click());
    expect(judgmentToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('[name="month-12"]')).toHaveValue(2);
    await click('开始试算');
    const calls = () => fetch.mock.calls.filter(([url]) => url.endsWith('/budget-scenario'));
    expect(JSON.parse(String(calls()[0][1].body)).values).toEqual([1, 2]);
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('1,197.00');
    await input('month-12', '3');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('上次成功结果');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toHaveTextContent('1,197.00');
    await input('month-12', '101'); await click('开始试算');
    expect(calls()).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')).toHaveTextContent('比例不得超过100%');
    await click('清除试算');
    expect(container.querySelector('[aria-label="情景预测结果"]')).toBeNull();
    expect(container.querySelector('[aria-label="综合研判"]')).toHaveTextContent('1,200.00');
  });

  it('移除明细后趋势图仍保留分月预测及原始精度总量', async () => {
    useApi(undefined, false);
    const current = buildBudgetInput('energy', 2026, '全企业', null, new Date('2026-11-24T00:00:00+08:00'));
    await render('budget', { current, units: [] }); await click('开始智能分析');
    const result = container.querySelector('[aria-labelledby="budget-trend-title"]')!;
    expect(result.textContent).toContain('11月 · 基准预测 7,355.49');
    expect(result.textContent).toContain('12月 · 基准预测 7,948.46');
    expect(container.querySelector('[aria-labelledby="budget-control-title"]')?.textContent).toContain('15,303.96');
    expect(result.querySelector('table')).toBeNull();
  });

  it('仅调整指定月份，原计划作为来源保存，其他月份沿用现有基准', async () => {
    const fetch = useApi(undefined, false);
    await render('budget', sixMonthBudget()); await click('开始智能分析');
    await act(async () => container.querySelector<HTMLButtonElement>('#budget-scenario-title')!.click());
    const period = container.querySelector<HTMLSelectElement>('[aria-label="选择分析月份"]')!;
    await act(async () => { period.value = '9'; period.dispatchEvent(new Event('change', { bubbles: true })); });
    await input('month-9', '12');
    for (let m=7; m<=12; m++) await input('original-'+m, m===9 ? '11' : '10');
    await click('开始试算');
    const calls = fetch.mock.calls.filter(([url]) => url.endsWith('/budget-scenario'));
    expect(JSON.parse(String(calls[0][1].body))).toMatchObject({
      values: [10, 10, 12, 10, 10, 10], source: expect.stringContaining('9月原计划产量 11 t'),
    });
    expect(container.querySelector('[aria-label="情景预测结果"] table')).toHaveTextContent('9月预计用能100.00120.00+20');
  });

  it('主动重新研判绕过开场复用，失败后仍能查看并复制上次成功研判', async () => {
    const replies = vi.fn().mockResolvedValueOnce(openingReply()).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const fetch = useApi(replies);
    await render('budget'); await click('开始智能分析');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="AI智能研判"] > button')!.click());
    await click('重新研判');
    const openings = fetch.mock.calls.filter(([url]) => url.endsWith('/opening'));
    expect(JSON.parse(String(openings[1][1].body)).refresh).toBe(true);
    expect(container.querySelector('[aria-label="AI研判正文"]')).toHaveTextContent('这是基准模型解读');
    expect(button('复制研判')).toBeEnabled();
    expect(button('重试')).toBeEnabled();
  });

  it.each(['no-increment', 'limited'] as const)('结构化零条研判 %s 与服务失败分别显示', async state => {
    const answer = state === 'limited' ? '当前缺少同期间生产计划。' : '当前暂无新增需关注的问题';
    useApi(async () => Response.json({ answer, mode: 'local', judgment: { state, items: [],
      limitations: state === 'limited' ? [answer] : [], rejected: 0 } }));
    await render('budget'); await click('开始智能分析');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="AI智能研判"] > button')!.click());
    const panel = container.querySelector('[aria-label="AI智能研判"]')!;
    expect(panel).toHaveTextContent(answer);
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(panel.querySelector('[aria-label="AI研判正文"]')).toBeNull();
    expect(window.localStorage.getItem('carbon-platform.assistant-conversations.v1')).toContain(answer);
  });
});
