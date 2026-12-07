import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BalanceAiService } from '../server/balance-ai/service.ts';
import {
  getBudgetTarget,
  latestCarbonSnapshot,
  listCarbonAssets,
  resetPlatformMockStore,
  saveBudgetTarget,
} from '../src/mocks/platformMockStore';
import { buildFlowAnalysisDataset, summarizeFlowBalance } from '../src/mocks/energyFlowSelector';
import * as intensitySelector from '../src/mocks/energyIntensitySelector';
import { resetBalanceOptimizationStore } from '../src/mocks/balanceOptimizationStore';
import { AssetOperationsV2, buildStrategyAnalysis } from '../src/pages/newPrototype/AssetOperationsV2';
import assetStyles from '../src/pages/newPrototype/AssetOperationsV2.module.css';
import budgetStyles from '../src/pages/newPrototype/EnergyBudgetOverview.module.css';

let container: HTMLDivElement;
let root: Root;

function button(text: string, scope: ParentNode = container) {
  const result = [...scope.querySelectorAll('button')].find((item) => item.textContent?.includes(text));
  if (!result) throw new Error(`未找到按钮：${text}`);
  return result as HTMLButtonElement;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function setInput(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function render(pathname: string) {
  const routePath = pathname.split('?')[0];
  await act(async () => root.render(
    <MemoryRouter initialEntries={[pathname]}>
      <AssetOperationsV2 pathname={routePath} />
      <LocationProbe />
    </MemoryRouter>,
  ));
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

describe('AssetOperationsV2 V2 prototype fidelity and interactions', () => {
  beforeEach(() => {
    resetPlatformMockStore();
    resetBalanceOptimizationStore();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('uses the shared flow aggregation in the V7 balance overview and opens unit details', async () => {
    const levelOne = buildFlowAnalysisDataset({ year: 2026, grain: 'month', month: 6 }, 'level1');
    const levelTwo = buildFlowAnalysisDataset({ year: 2026, grain: 'month', month: 6 }, 'level2');
    const summary = summarizeFlowBalance(levelOne, levelTwo);
    await render('/asset-strategy/balance');
    expect(container.textContent).toContain('能源分配平衡概览');
    expect(container.textContent).toContain('已确认去向 ÷ 可供分配能源');
    expect(container.textContent).toContain('未匹配能源对应未分配量');
    const distribution = Array.from(container.querySelectorAll('section'))
      .find((section) => section.querySelector('h2')?.textContent === '能源分配平衡概览');
    expect(distribution?.querySelector('dl')?.textContent).toContain(
      summary.availableStandardCoalAmount.toLocaleString('zh-CN', { maximumFractionDigits: 1 }),
    );
    const destinations = Array.from(distribution?.querySelectorAll('li') ?? []);
    expect(destinations).toHaveLength(5);
    const directExternal = summary.directExternalOutputStandardCoalAmount;
    const confirmationRate = (summary.effectiveUseStandardCoalAmount + directExternal)
      / summary.availableStandardCoalAmount * 100;
    expect(container.querySelector(`.${assetStyles.balanceKpiRing} circle[pathLength]`)?.getAttribute('stroke-dasharray'))
      .toBe(`${Math.min(100, confirmationRate)} 100`);
    expect(distribution?.querySelector(`.${assetStyles.balanceSourceCard}`)?.textContent).toContain('可供分配能源');
    expect(destinations[3].textContent).toBe(
      `直接外供${directExternal.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}${(directExternal / summary.availableStandardCoalAmount * 100).toFixed(1)}%`,
    );
    const bandLabels = Array.from(distribution?.querySelectorAll('svg title') ?? [], (title) => title.textContent);
    expect(bandLabels).toEqual(expect.arrayContaining([expect.stringMatching(/^生产系统 /)]));
    expect(bandLabels.some((label) => label?.startsWith('直接外供 '))).toBe(directExternal > 0);
    const sourceHeight = Number(distribution?.querySelector(`.${assetStyles.balanceFlowSource}`)?.getAttribute('height'));
    const targetHeights = Array.from(distribution?.querySelectorAll('svg g rect') ?? [], (node) => Number(node.getAttribute('height')));
    expect(targetHeights.reduce((total, height) => total + height, 0)).toBeCloseTo(sourceHeight, 10);
    const differenceHeight = Number(distribution?.querySelector(`svg .${assetStyles.balanceUnmatched} rect`)?.getAttribute('height'));
    const flowTotal = summary.effectiveUseStandardCoalAmount + directExternal + summary.differenceStandardCoalAmount;
    expect(differenceHeight / sourceHeight).toBeCloseTo(summary.differenceStandardCoalAmount / flowTotal, 10);
    expect(container.textContent).toContain('能效与能耗诊断状态');
    expect(container.textContent).toContain(summary.inputStandardCoalAmount.toLocaleString('zh-CN', { maximumFractionDigits: 1 }));
    expect(container.querySelector('table')?.textContent).toContain('动力中心');
    await click(button('查看详情'));
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('能源消费波动详情');
  });

  it('shows the balance overview empty state without drawing zero-value flows or percentages', async () => {
    await render('/asset-strategy/balance?year=2099&grain=month&month=6');
    const distribution = Array.from(container.querySelectorAll('section'))
      .find((section) => section.querySelector('h2')?.textContent === '能源分配平衡概览');
    expect(distribution?.textContent).toContain('当前期间无可绘制的能源流向');
    expect(distribution?.textContent).toContain('外供输出合计 0 tce');
    expect(distribution?.querySelector('figure svg[role="img"]')).toBeNull();
    expect(distribution?.querySelector('svg g')).toBeNull();
    expect(distribution?.querySelector('ul')?.textContent?.match(/—/g)).toHaveLength(5);
    expect(distribution?.querySelector('li[tabindex]')).toBeNull();
  });

  it('links balance overview bands and details on mouse hover and keyboard focus', async () => {
    await render('/asset-strategy/balance');
    const overview = container.querySelector(`.${assetStyles.balanceOverview}`)!;
    const [productionBand, conversionBand] = Array.from(overview.querySelectorAll('svg g'));
    const [production, conversion] = Array.from(overview.querySelectorAll<HTMLLIElement>('li'));
    const readout = overview.querySelector(`.${assetStyles.balanceFlowReadout}`)!;
    const moveMouse = (element: Element, type: 'mouseover' | 'mouseout') =>
      act(async () => element.dispatchEvent(new MouseEvent(type, { bubbles: true })));

    expect(overview.querySelector('figcaption')?.textContent).toBe('能源分配流向');
    await moveMouse(productionBand, 'mouseover');
    expect(production.dataset.highlighted).toBe('true');
    expect(conversionBand.getAttribute('data-highlighted')).toBe('false');
    expect(readout.textContent).toMatch(/生产系统 [\d,.]+ tce · [\d.]+%/);
    await moveMouse(productionBand, 'mouseout');
    expect(readout.textContent).toBe('');

    await moveMouse(conversion, 'mouseover');
    expect(conversionBand.getAttribute('data-highlighted')).toBe('true');
    await moveMouse(conversion, 'mouseout');
    expect(production.tabIndex).toBe(0);
    await act(async () => production.focus());
    expect(productionBand.getAttribute('data-highlighted')).toBe('true');
    await moveMouse(conversionBand, 'mouseover');
    expect(conversion.dataset.highlighted).toBe('true');
    await moveMouse(conversionBand, 'mouseout');
    expect(productionBand.getAttribute('data-highlighted')).toBe('true');
    await act(async () => production.blur());
    expect(overview.querySelector('[data-highlighted]')).toBeNull();
  });

  it('keeps an isolated June intensity increase outside the pending issue list', async () => {
    await render('/asset-strategy/balance');
    expect(container.textContent).toContain('本期未发现达到处理条件的指标变化');
    expect(container.querySelector('table')?.textContent).not.toContain('生产车间B');
  });

  it('labels annual favorable diagnoses as references while counting only pending issues', async () => {
    await render('/asset-strategy/balance?year=2026&grain=year&month=6');
    const diagnosis = [...container.querySelectorAll('section')]
      .find((section) => section.querySelector('h2')?.textContent === '能效与能耗诊断状态')!;
    const [benchmark, trend, consumption] = diagnosis.querySelectorAll(`.${assetStyles.energyDiagnosisGroup}`);
    expect(benchmark.querySelector('[title="年度诊断参考结果，未计入待处理问题"]')?.textContent).toBe('优于目标');
    expect(trend.querySelector('[title="年度诊断参考结果，未计入待处理问题"]')?.textContent).toBe('改善');
    expect(benchmark.querySelector('em')).toHaveClass(assetStyles.energyDiagnosisFavorable);
    expect(trend.querySelector('em')).toHaveClass(assetStyles.energyDiagnosisFavorable);
    expect(consumption.textContent).toContain('偏低');
    expect(container.querySelector(`.${assetStyles.balanceKpiThree}`)?.textContent).toContain('待处理问题1个');
    const issueTable = [...container.querySelectorAll('section')]
      .find((section) => section.querySelector('h2')?.textContent === '异常问题清单')?.querySelector('table');
    expect(issueTable?.tBodies[0].rows).toHaveLength(1);
    expect(issueTable?.tBodies[0].rows[0].textContent).toContain('动力中心');
  });

  it('shows monthly trends and detail tables for annual benchmark diagnosis', async () => {
    await render('/asset-strategy/balance?year=2026&grain=year&month=6');
    await click(button('查看详情'));

    expect(container.textContent).toContain('能效对标详情｜生产车间A');
    expect(container.querySelector('[aria-label="能耗指标月度趋势图"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="年度能效对标月度明细"]')).not.toBeNull();
    expect(container.textContent).toContain('月度明细');
    expect(container.textContent).toContain('对标目标');
  });

  it('shows decreases in annual energy intensity details as improvements instead of risks', async () => {
    const original = intensitySelector.buildIntensityCalculationViews;
    const views = vi.spyOn(intensitySelector, 'buildIntensityCalculationViews').mockImplementation((...args) =>
      original(...args).map((view) => ({
        ...view,
        metrics: view.metrics.map((metric) => ({
          ...metric,
          monthlyMetrics: metric.monthlyMetrics.map((month) => {
            if (month.month === 5) return { ...month, momChange: -18, yoyChange: null };
            if (month.month === 6) return { ...month, momChange: -22, yoyChange: 17 };
            return month;
          }),
        })),
      })),
    );
    try {
      await render('/asset-strategy/balance?year=2026&grain=year&month=6');
      const trendGroup = [...container.querySelectorAll('section')].find((section) =>
        section.firstElementChild?.textContent === 'B能耗指标变化');
      expect(trendGroup).toBeDefined();
      await click(button('查看详情', trendGroup));

      const table = container.querySelector<HTMLTableElement>('[role="dialog"] table')!;
      const may = table.tBodies[0].rows[4].cells;
      const june = table.tBodies[0].rows[5].cells;
      expect(may[2].classList.contains(assetStyles.diagnosisValueFavorable)).toBe(true);
      expect(may[3].textContent).toBe('—');
      expect(may[4].textContent).toBe('改善');
      expect(june[2].classList.contains(assetStyles.diagnosisValueFavorable)).toBe(true);
      expect(june[3].classList.contains(assetStyles.diagnosisValueDanger)).toBe(true);
      expect(june[4].textContent).toBe('高风险');
    } finally {
      views.mockRestore();
    }
  });

  it('passes applied balance data to the local assistant and keeps rule results in the drawer', async () => {
    const service = new BalanceAiService();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const { snapshot, analysisId } = JSON.parse(String(options?.body));
      if (url === '/api/balance-ai/diagnosis-version') return Response.json(service.readDiagnosis(analysisId));
      return Response.json({ analysis: service.diagnose({ ...snapshot, attachmentIds: [] }) });
    });
    vi.setSystemTime(new Date('2026-11-21T00:00:00+08:00'));
    try {
      await render('/asset-strategy/balance?year=2026&grain=month&month=6');
      const entry = container.querySelector('[data-prd="REQ-AI-BALANCE"]')!;
      const open = button('开始智能分析', entry);
      const drawer = () => container.querySelector<HTMLElement>('[role="dialog"][aria-label="AI能效优化助手"]');
      const escape = async () => act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      const table = container.querySelector('table');
      expect(entry.querySelectorAll('button')).toHaveLength(1);
      expect(drawer()).toBeNull();

      open.focus();
      await click(open);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/balance-ai/diagnose', '/api/balance-ai/diagnosis-version']);
      expect(drawer()?.textContent).toContain('2026 年 6 月');
      expect(drawer()).toHaveTextContent('取数时间 2026/11/21 00:00:00');
      expect(drawer()?.textContent).toContain('725,020 kWh');
      const result = drawer()!.querySelector('[aria-label="当前分析结果"]')!;
      const finding = [...result.querySelectorAll('.energy-finding')].find(item => item.textContent?.includes('动力中心 · 蒸汽消费偏高'))!;
      expect(finding).toHaveTextContent('2,950 GJ');
      await click(button('进一步分析', finding));
      expect(drawer()?.querySelector('textarea')?.value).toContain('动力中心');
      expect(fetch).toHaveBeenCalledTimes(2);
      const draft = drawer()!.querySelector('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, '');
        draft.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(drawer()).toHaveTextContent('本轮尚未生成 AI 报告');
      expect(button('查看完整报告', drawer()!)).toBeDisabled();
      expect(drawer()).not.toHaveTextContent('查看基础报告');
      await escape();
      expect(drawer()).toBeNull();
      expect(document.activeElement).toBe(open);
      expect(container.querySelector('table')).toBe(table);
    } finally {
      fetch.mockRestore();
      vi.useRealTimers();
      service.close();
    }
  });

  it('loads an independent annual assistant diagnosis and uses it for report preview and Word', async () => {
    const service = new BalanceAiService();
    const aiReading = '目标差距与同期变化均指向单位产品能耗，优先核对相近产量下的用能记录。';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      if (url === '/api/balance-ai/report-pdf') return Response.json({ message: 'PDF 排版服务暂不可用。' }, { status: 503 });
      const { snapshot, analysisId } = JSON.parse(String(options?.body));
      if (url === '/api/balance-ai/diagnosis-version') {
        const { result, pending } = service.readDiagnosis(analysisId);
        if (result.period.grain === 'month') return Response.json({ result, pending });
        const opportunity = result.diagnosis.analysis?.optimizationOpportunities?.[0];
        const target = result.targets.find(item => item.kind === 'theme' && item.ids[0] === opportunity?.themeId)!;
        return Response.json({ pending: false, result: { ...result, revision: 1, status: 'partial', items: result.items.map(item =>
          item.targetKey === target.key ? { ...item, source: 'ai', validation: 'accepted', details: { priorityReason: aiReading } } : item) } });
      }
      return Response.json({ analysis: service.diagnose({ ...snapshot, attachmentIds: [] }) });
    });
    vi.setSystemTime(new Date('2026-11-21T00:00:00+08:00'));
    try {
      await render('/asset-strategy/balance?year=2026&grain=month&month=6');
      const drawer = () => container.querySelector<HTMLElement>('[role="dialog"][aria-label="AI能效优化助手"]')!;
      await click(button('开始智能分析'));
      expect(drawer().textContent).toContain('725,020 kWh');
      await click(drawer().querySelector<HTMLButtonElement>('[aria-label="关闭抽屉"]')!);
      await click(button('年度'));
      expect(button('年度')).toHaveAttribute('aria-pressed', 'true');
      expect(container).toHaveTextContent('已更新至2026 年度');
      await click(button('开始智能分析'));
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        '/api/balance-ai/diagnose', '/api/balance-ai/diagnosis-version', '/api/balance-ai/diagnose', '/api/balance-ai/diagnosis-version',
      ]);
      expect(drawer().textContent).toContain('2026 年度');
      expect(drawer()).not.toHaveTextContent('当前期间的分析依据已更新');
      const annualFinding = '动力中心 · 蒸汽消费偏低';
      expect(drawer().querySelector('[aria-label="当前分析结果"]')).toHaveTextContent(annualFinding);
      await click(button('查看完整报告', drawer()));
      const report = document.querySelector('[role="dialog"][aria-label="能效平衡与优化分析报告"]')!;
      expect(report).toHaveTextContent(aiReading);
      expect(report).toHaveTextContent(annualFinding);
      expect(report).toHaveTextContent('128.97');
      expect(report.querySelectorAll('.report-section > h2')).toHaveLength(4);
      expect(report).toHaveTextContent(/1[—–]10\s*月/);
      const { createBalanceDiagnosisDocx } = await import('../src/modules/energy-efficiency/balanceDiagnosisWord');
      const file = await createBalanceDiagnosisDocx(report.querySelector('article')!);
      const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
      });
      const zip = await JSZip.loadAsync(bytes);
      const documentXml = await zip.file('word/document.xml')!.async('string');
      expect(documentXml).toContain(aiReading);
      expect(documentXml).toContain('2026 年度');
      expect(documentXml).toContain('蒸汽消费偏低');
      expect(documentXml).toContain('128.97');
      await click(button('导出 PDF', report));
      expect(report.querySelector('[role="alert"]')?.textContent).toContain('PDF 排版服务暂不可用');
      const [pdfUrl, options] = fetch.mock.calls.at(-1)!;
      expect(pdfUrl).toBe('/api/balance-ai/report-pdf');
      expect(String(options?.body)).toContain(aiReading);
      expect(String(options?.body)).toContain('128.97');
      expect(button('导出 PDF', report).disabled).toBe(false);
    } finally {
      fetch.mockRestore();
      service.close();
    }
  });

  it('opens the budget assistant, answers from the matching snapshot, and exports the same result to Word', async () => {
    const service = new BalanceAiService();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    let finishEnergy: (() => void) | undefined;
    let firstOpening = true;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const input = JSON.parse(String(options?.body));
      const endpoint = String(url).split('/').at(-1);
      if (endpoint === 'opening') {
        if (!firstOpening) return Response.json({ message: '研判暂不可用' }, { status: 503 });
        firstOpening = false;
        return new Promise<Response>(resolve => {
          const analysis = '已核对本轮用能依据。请在排产确定后复算余量。';
          finishEnergy = () => resolve(Response.json({ mode: 'deepseek', answer: analysis, judgment: {
            state: 'accepted', items: [{ origin: 'ai', title: '核对排产', analysis, sources: [] }], limitations: [], rejected: 0,
          } }));
        });
      }
      if (endpoint === 'budget-diagnose') return Response.json({
        analysis: { ...service.diagnoseBudget(input.snapshot), conversation: { mode: 'deepseek' } },
      });
      if (endpoint === 'conversation-status') return Response.json(service.readConversation(input.analysisId, input.scenarioContext));
      if (endpoint === 'budget-report') return Response.json({narrative: {}});
      if (endpoint === 'budget-forecast') return Response.json({notice:'测试同比降级'});
      return Response.json(endpoint === 'answer'
        ? service.answer(input.analysisId, input.question, input.history, input.attachmentIds, input.scenarioContext)
        : endpoint === 'budget-scenario' ? await service.simulateBudgetRequest(input.analysisId, input.kind, input.values, input.source, input.carbonParameters, input.originalPlan)
        : { analysis: service.diagnoseBudget(input.snapshot) });
    });
    vi.setSystemTime(new Date('2026-12-04T12:00:00+08:00'));
    try {
      await render('/asset-strategy/budget?carbon-demo=legacy');
      const entry = container.querySelector('[data-prd="REQ-AI-BUDGET"]')!;
      expect(entry.querySelector('h2')?.textContent).toBe('AI能碳预算助手');
      expect(entry.textContent).toContain('结合预算执行与生产经营计划，智能研判年度目标达成风险，推演不同经营情景，辅助制定能碳管控策略。');
      expect(entry.textContent).toContain('智能分析年度目标研判、经营情景推演与管控策略分析。');
      expect(entry.textContent).toContain('诊断报告汇总预算执行、目标达成风险及优化策略。');
      expect(entry.querySelectorAll('button')).toHaveLength(1);
      const open = button('开始智能分析', entry);
      const drawer = () => container.querySelector<HTMLElement>('[role="dialog"][aria-label="AI能碳预算助手"]')!;
      await click(open);
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/budget-diagnose'))).toHaveLength(2);
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/opening'))).toHaveLength(2);
      expect(drawer()).toHaveTextContent('AI 正在研判预算风险');
      const energy = drawer().querySelector('[aria-label="用能预算卡"]')!;
      const carbon = drawer().querySelector('[aria-label="碳排放预算卡"]')!;
      expect(energy).not.toHaveTextContent('查看依据');
      expect(carbon).not.toHaveTextContent('查看依据');
      expect(carbon).not.toHaveTextContent('参考比例');
      expect(carbon).toHaveTextContent('核对预算范围');
      await click(button('深度研判', drawer()));
      const judgment = drawer().querySelector('[aria-label="AI智能研判"]')!;
      expect(judgment.querySelector('[aria-label="基础研判"]')).toBeInTheDocument();
      expect(judgment.querySelectorAll('button')).toHaveLength(2);

      expect(judgment).toHaveTextContent('正在研判');
      expect(button('重新研判', judgment)).toBeDisabled();
      await click(button('开展试算', drawer()));
      const availableForm = drawer().querySelector<HTMLFormElement>('form:has([name="month-12"])')!;
      expect(availableForm.querySelector('[name="month-12"]')).toBeEnabled();
      expect(availableForm.querySelector('[type="submit"]')).toBeEnabled();
      await click(button('深度研判', drawer()));
      await act(async () => finishEnergy!());
      expect(judgment).toHaveTextContent('已核对本轮用能依据');
      expect(judgment).toHaveTextContent('部分 AI 研判未完成');
      await click(button('重新研判', judgment));
      expect(judgment).toHaveTextContent('已核对本轮用能依据');

      await click(button('开展试算', drawer()));
      const form = drawer().querySelector<HTMLFormElement>('form:has([name="month-12"])')!;
      await setInput(form.querySelector('[name="original-12"]')!, '24000');
      await setInput(form.querySelector('[name="month-12"]')!, '25200');
      await setInput(form.querySelector('[name="source"]')!, '年度试算测试计划');
      fetch.mockImplementationOnce(async () => Response.json({ message: '试算服务暂不可用，请重试。' }, { status: 503 }));
      await act(async () => form.requestSubmit());
      expect(drawer()).toHaveTextContent('试算服务暂不可用');
      expect(form.querySelector<HTMLInputElement>('[name="month-12"]')!.value).toBe('25200');
      await act(async () => form.requestSubmit());
      const result = drawer().querySelector('[aria-label="能碳试算结果"]')!;
      expect(result).toHaveTextContent('397.42');
      expect(result).toHaveTextContent('1,467.25');
      expect(result).toHaveTextContent('碳预算范围待确认');
      expect(result).not.toHaveTextContent('测算说明');
      expect(drawer()).toHaveTextContent('本次情景怎样影响全年预算？');
      const question = drawer().querySelector('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, '本次试算对全年用能有什么影响？');
        question.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(button('发送', drawer()));
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/answer')).some(([, options]) =>
        JSON.parse(String(options?.body)).scenarioContext.kind === 'production')).toBe(true);

      await click(button('查看完整报告', drawer()));
      const report = document.querySelector('[aria-label="能碳预算完整分析报告"]')!;
      expect(button('导出 Word', report).disabled).toBe(false);
      expect(report.querySelectorAll('article > section')).toHaveLength(12);
      const { createBalanceDiagnosisDocx } = await import('../src/modules/energy-efficiency/balanceDiagnosisWord');
      const file = await createBalanceDiagnosisDocx(report.querySelector('article')!);
      const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
      });
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(xml).toContain('年度预算执行与预测对比');
      expect(xml).toContain('年度试算测试计划');
      expect(xml).toContain('87,227.53');
      expect(xml).toContain('322,910.06');
      expect(zip.file('word/footer1.xml')).not.toBeNull();
      await click(report.querySelector<HTMLButtonElement>('[aria-label="关闭分析报告"]')!);
      await click(button('清除试算', drawer()));
      expect(drawer().querySelector('[aria-label="能碳试算结果"]')).toBeNull();
      expect(drawer()).toHaveTextContent('用能预算需要关注什么？');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
      fetch.mockRestore();
      service.close();
    }
  });

  it('opens the follow-up dialog from a pending status and keeps progress out of the metric detail', async () => {
    await render('/asset-strategy/balance');
    const unitRow = [...container.querySelectorAll('tr')].find(row => row.textContent?.includes('动力中心'))!;
    await click(button('去核查', unitRow));

    expect(container.textContent).toContain('问题核查｜动力中心');
    expect(container.textContent).toContain('处理进展');
    expect(container.textContent).toContain('保存处理结果');
    expect(container.textContent).not.toContain('完成依据');
    expect(container.textContent).not.toContain('指标证据');

    await click(button('关闭'));
    expect(container.textContent).not.toContain('问题核查｜动力中心');
  });

  it('replaces C with consumption fluctuation and excludes incomplete metrics from issues', async () => {
    await render('/asset-strategy/balance');
    const groups = [...container.querySelectorAll('section[class*="energyDiagnosisGroup"]')];
    expect(groups.map((group) => group.querySelector('b')?.textContent)).toEqual(['A', 'B', 'C']);
    const consumption = groups.find((section) => section.textContent?.includes('能源消费异常波动'))!;
    expect(consumption.textContent).toContain('动力中心');
    expect(consumption.textContent).toContain('蒸汽');
    expect(consumption.textContent).toContain('偏高');
    expect(consumption.textContent).not.toContain('高风险');
    const issueTable = container.querySelector('table')!;
    expect(issueTable.textContent).not.toContain('数据完整性异常');
    expect(issueTable.textContent).not.toContain('办公区域');
    await click(button('查看详情', consumption));
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('能源消费波动详情');
    expect(dialog.textContent).toContain('有效月份均值');
    expect(dialog.querySelector('table[aria-label="消费波动明细"]')?.textContent).toContain('蒸汽');
    await click(button('查看能耗查询', dialog));
    const target = container.querySelector('[data-testid="location"]')!.textContent!;
    expect(target).toContain('/energy-analysis/consumption-query?');
    expect(target).toContain('year=2026');
    expect(target).toContain('month=6');
    expect(target).toContain('scope=eu-utilities');
  });

  it('keeps the C label when months are insufficient and shows an empty result', async () => {
    await render('/asset-strategy/balance?year=2026&grain=month&month=2');
    const groups = [...container.querySelectorAll('section[class*="energyDiagnosisGroup"]')];
    expect(groups.map((group) => group.querySelector('b')?.textContent)).toEqual(['A', 'B', 'C']);
    const consumption = groups[2];
    expect(consumption.textContent).toContain('不足 3 个有效月份');
    expect(consumption.querySelector('button')).toBeNull();
    expect(container.querySelector('table')?.textContent).not.toContain('能源消费异常波动');
  });

  it('keeps the balance overview at enterprise scope without treating missing level-two decomposition as loss', async () => {
    await render('/asset-strategy/balance');
    const filterBar = container.querySelector('section');
    expect(filterBar?.textContent).not.toContain('统计范围');
    expect(filterBar?.textContent).not.toContain('对比口径');
    expect(container.textContent).toContain('能源分配平衡概览');
    expect(container.textContent).not.toContain('8,095.7 tce');
    expect(container.textContent).toContain('已确认去向 ÷ 可供分配能源');
  });

  it('keeps enterprise scope when opened with a legacy level-one scope URL', async () => {
    const levelTwo = buildFlowAnalysisDataset({ year: 2025, grain: 'year', month: 6 }, 'level2');
    const unitId = levelTwo.levelTwoBalanceRows[0]?.level1EnergyUnitId;
    expect(unitId).toBeTruthy();
    await render(`/asset-strategy/balance?year=2025&grain=year&month=6&scope=${unitId}`);

    expect(container.textContent).toContain('2025年');
    expect(container.textContent).toContain('能源分配平衡概览');
    expect(container.textContent).not.toContain('单元分配异常');
  });

  it('keeps multiple balance diagnosis data scenarios connected to the shared calculation views', () => {
    const views = intensitySelector.buildIntensityCalculationViews(2026, 'unit', 'level1');
    const byName = (name: string) => views.find((view) => view.object.objectName === name)!;
    const productionA = byName('生产车间A');
    const productionB = byName('生产车间B');
    const office = byName('办公区域');
    const warehouse = byName('仓储物流区域');
    const metric = (view: typeof productionA) => view.metrics[0];

    expect(metric(productionA).monthlyMetrics[5]?.status).toBe('已计算');
    expect(metric(productionA).value).not.toBeNull();
    expect(metric(productionB).monthlyMetrics[5]?.status).toBe('已计算');
    expect(metric(productionB).monthlyMetrics[5]?.momChange).toBeCloseTo(9.36);
    expect(metric(office).monthlyMetrics[5]?.status).not.toBe('已计算');
    expect(metric(warehouse).monthlyMetrics[5]?.status).not.toBe('已计算');
  });

  it('keeps the saved carbon budget scope when the management scope changes', async () => {
    const seed = getBudgetTarget('carbon', 2026, null, true)!;
    saveBudgetTarget({ ...seed, carbonManagementScope: { boundary: '企业法人边界', sourceIds: ['v11-energy-coal'] } }, true);
    await render('/asset-strategy/budget');
    expect(container.textContent).toContain('管理对象的排放范围已变化');
    expect(container.textContent).toContain('预计预算执行率 91.8%');
    await click(button('调整目标'));
    expect((container.querySelector('[aria-label="碳预算覆盖范围"]') as HTMLSelectElement).value).toBe('saved');
    await setInput(container.querySelector<HTMLInputElement>('[aria-label="年度目标"]')!, '300000');
    await click(button('保存配置'));
    expect(container.textContent).toContain('预计预算执行率 107.1%');
    expect(getBudgetTarget('carbon', 2026, null, true)?.carbonScope).toEqual(seed.carbonScope);
    expect(getBudgetTarget('carbon', 2026)?.targetValue).toBe(95000);
  });

  it('shows budget endpoint values only while hovered or focused', async () => {
    vi.setSystemTime(new Date('2026-11-21T12:00:00+08:00'));
    await render('/asset-strategy/budget');
    await click(button('能源预算管理'));
    const energyChart = container.querySelector('[aria-label="年度预算累计趋势图"]')!;
    const actualEndpoint = energyChart.querySelector<SVGCircleElement>('circle[data-kind="actual"]')!;
    const forecastEndpoint = energyChart.querySelector<SVGCircleElement>('circle[data-kind="forecast"]')!;
    expect(energyChart.querySelector(`.${budgetStyles.actualCallout}`)).toBeNull();
    expect(energyChart.querySelector(`.${budgetStyles.forecastCallout}`)).toBeNull();
    await act(async () => actualEndpoint.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(energyChart.querySelector(`.${budgetStyles.actualCallout}`)?.textContent).toContain('实际累计');
    await act(async () => actualEndpoint.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
    expect(energyChart.querySelector(`.${budgetStyles.actualCallout}`)).toBeNull();
    await act(async () => forecastEndpoint.focus());
    expect(energyChart.querySelector(`.${budgetStyles.forecastCallout}`)?.textContent).toContain('预计全年');
    await act(async () => forecastEndpoint.blur());
    expect(energyChart.querySelector(`.${budgetStyles.forecastCallout}`)).toBeNull();
  });

  it('switches budget tabs and saves target configuration into the shared store', async () => {
    vi.setSystemTime(new Date('2026-12-05T12:00:00+08:00'));
    await render('/asset-strategy/budget?carbon-demo=legacy');
    await click(button('能源预算管理'));
    expect(container.textContent).toContain('120,600');
    expect(container.textContent).toContain('调整目标');
    expect(container.textContent).toContain('配置目标');
    const energyChart = container.querySelector('[aria-label="年度预算累计趋势图"]')!;
    expect(energyChart.textContent).toContain('11月累计 78,881.66 tce');
    expect(energyChart.textContent).toContain('目标 120,600');
    expect(energyChart.querySelectorAll('g[data-forecast="true"] rect')).toHaveLength(1);
    expect(container.querySelector('[aria-label="预算执行进度"]')).toHaveTextContent('预计执行率');
    await click(button('碳排放预算管理'));
    const summary = container.querySelector('[data-prd="REQ-ASSET-BUDGET"]')!;
    expect(summary.textContent).toContain('95,000 tCO₂e');
    expect(summary.textContent).toContain('累计碳排放（估算）292,097.88 tCO₂e');
    expect(summary.textContent).toContain('全年预计碳排放321,442.81 tCO₂e');
    expect(summary.textContent).toContain('打开「调整目标」，核对并保存碳预算覆盖范围。');
    expect(summary.textContent).not.toContain('预计预算执行率');
    expect(container.querySelector('[aria-label="年度预算累计趋势图"]')).toBeNull();
    const carbonChart = summary.querySelector('[aria-label="碳排放年度预算累计趋势图"]')!;
    expect(carbonChart.textContent).toContain('11月累计碳排放（估算） 292,097.88 tCO₂e');
    expect(carbonChart.textContent).toContain('全年预计 321,442.81 tCO₂e');
    expect(carbonChart.textContent).not.toContain('目标 95,000');
    expect(carbonChart.textContent).not.toContain('实际累计');
    const carbonTable = summary.querySelector('table')!;
    const unitRows = [...carbonTable.querySelectorAll('tbody tr')];
    expect(unitRows.map((row) => row.cells[0].textContent)).toEqual(['生产车间A', '生产车间B', '动力中心', '办公区域', '仓储物流区域']);
    expect([...carbonTable.querySelectorAll('th')].map((cell) => cell.textContent)).toEqual([
      '管理对象', '年度目标（tCO₂e）', '当前累计（tCO₂e）', '预计全年（tCO₂e）', '年末偏差（tCO₂e）', '偏差（%）', '状态', '操作',
    ]);
    const office = unitRows[3];
    expect(office.cells[1].textContent).toBe('未配置');
    expect(office.cells[2].textContent).toContain('1,582.58');
    const officeForecast = Number(office.cells[3].textContent?.replaceAll(',', ''));
    expect(officeForecast).toBeGreaterThan(1500);
    expect(summary.textContent).toContain('蒸汽无法区分外购与自产');
    await click(button('配置目标', office));
    expect((container.querySelector('[aria-label="目标单位"]') as HTMLInputElement).value).toBe('tCO₂e');
    const scopeCheckbox = container.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]');
    expect(button('保存配置')).toBeDisabled();
    await click(scopeCheckbox!);
    await setInput(container.querySelector<HTMLInputElement>('[aria-label="年度目标"]')!, '1500');
    await click(button('保存'));
    expect(office.cells[1].textContent).toBe('1,500');
    expect(office.cells[4].textContent).toBe('+230.86');
    expect(office.cells[5].textContent).toContain('+15.39');
    expect(office.cells[6].textContent).toBe('已超预算');
    expect(getBudgetTarget('carbon', 2026, 'eu-office')?.targetValue).toBe(1500);
    expect(getBudgetTarget('carbon')?.targetValue).toBe(95000);
    expect(getBudgetTarget('energy', 2026, 'eu-office')).toBeUndefined();

    await click(button('调整目标', summary));
    expect(container.textContent).not.toContain('分解方式');
    const target = container.querySelector('input[aria-label="年度目标"]') as HTMLInputElement;
    await setInput(target, '96000');
    expect(button('保存配置')).toBeDisabled();
    const sourceList = container.querySelector('[role="dialog"] fieldset')!;
    const pick = Array.from(sourceList.querySelectorAll('label')).filter(label => /天然气燃烧|外购电力|外购热力|原煤/.test(label.textContent ?? ''));
    expect(pick).toHaveLength(4);
    for (const label of pick) await click(label.querySelector('input')!);
    await click(button('保存'));

    expect(getBudgetTarget('carbon')?.targetValue).toBe(96000);
    expect(summary.textContent).toContain('96,000 tCO₂e');
    expect(summary.textContent).toContain('全年预计碳排放321,442.81 tCO₂e');
    expect(summary.textContent).toContain('预计预算执行率');
    expect(carbonChart.textContent).toContain('目标 96,000');
    await click(button('能源预算管理'));
    expect(summary.textContent).toContain('累计实际78,881.66 tce');
    expect(summary.textContent).not.toContain('累计排放估算');
    expect(summary.textContent).toContain('用能单元预算执行');
  });

  it('links the enterprise trend to the selected energy-unit breakdown row', async () => {
    await render('/asset-strategy/budget');
    await click(button('能源预算管理'));
    expect(container.querySelector('[aria-label="年度预算累计趋势图"]')).not.toBeNull();

    const trendSelect = container.querySelector('select[aria-label="趋势对象"]') as HTMLSelectElement;
    await act(async () => {
      trendSelect.value = '生产车间A';
      trendSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(container.querySelector('[aria-label="生产车间A年度预算累计趋势图"]')).not.toBeNull();
    expect(container.textContent).not.toContain('当前趋势');
    expect(container.querySelector('button').textContent).not.toContain('返回企业总览');

    await act(async () => {
      trendSelect.value = '全企业';
      trendSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.querySelector('[aria-label="年度预算累计趋势图"]')).not.toBeNull();
  });

  it('includes every first-level energy unit in the budget breakdown and trend selector', async () => {
    await render('/asset-strategy/budget');
    for (const name of ['生产车间A', '生产车间B', '动力中心', '办公区域', '仓储物流区域']) {
      expect(container.textContent).toContain(name);
      expect(container.querySelector('select[aria-label="趋势对象"]')?.textContent).toContain(name);
    }
  });

  it('acknowledges scenario calculation and applies changed parameters without inventing quota coverage', async () => {
    await render('/asset-strategy/assets');
    const heading = [...container.querySelectorAll('h2')].find((item) => item.textContent?.includes('下一履约周期情景测算'));
    const forecast = heading?.closest('section');
    if (!forecast) throw new Error('未找到下一履约周期情景测算');
    const result = forecast.querySelector('[class*="forecastResultV2"]')!;
    const baseEmission = latestCarbonSnapshot(2026)!.totalEmission;
    const initialEmission = Math.round(baseEmission * 1.1 * 0.98).toLocaleString('en-US');
    expect(result.textContent).toContain(initialEmission);

    await click(button('开始测算', forecast));
    expect(container.textContent).toContain(`预计排放已测算：${initialEmission} tCO₂`);
    expect(result.textContent).toContain('规则或数据待完善');

    const productionSelect = forecast.querySelector('select')!;
    await act(async () => {
      productionSelect.value = '0.15';
      productionSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(result.textContent).toContain(initialEmission);
    await click(button('开始测算', forecast));
    const updatedEmission = Math.round(baseEmission * 1.15 * 0.98).toLocaleString('en-US');
    expect(result.textContent).toContain(updatedEmission);
    expect(container.textContent).toContain(`预计排放已测算：${updatedEmission} tCO₂`);
    expect(result.textContent).toContain('暂不判断履约余量与缺口');
    expect(result.textContent).not.toContain('余量正常');

    await click(button('恢复默认情景', forecast));
    expect(result.textContent).toContain(initialEmission);
  });

  it('explains why an invalid custom scenario cannot produce an emission estimate', async () => {
    await render('/asset-strategy/assets');
    const forecast = [...container.querySelectorAll('h2')].find((item) => item.textContent?.includes('下一履约周期情景测算'))!.closest('section')!;
    const productionSelect = forecast.querySelector('select')!;
    await act(async () => {
      productionSelect.value = 'custom';
      productionSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const input = forecast.querySelector<HTMLInputElement>('input[type="number"]')!;
    await setInput(input, '-101');
    await click(button('开始测算', forecast));
    expect(input.value).toBe('-101');
    expect(forecast.querySelector('[role="status"]')?.textContent).toContain('暂无法测算预计排放');
    expect(forecast.querySelector('[class*="forecastResultV2"]')?.textContent).not.toContain('13,993');
    expect(forecast.querySelector('[class*="forecastResultV2"]')?.textContent).toContain('规则或数据待完善');
  });

  it('creates a carbon asset and updates the new-cycle compliance demand forecast', async () => {
    await render('/asset-strategy/assets');
    expect(container.textContent).toContain('95,000');
    expect(container.textContent).toContain('履约缺口趋势');
    expect(container.textContent).toContain('新周期履约需求预测');
    expect(container.textContent).toContain('99,000');
    expect(container.textContent).toContain('4,000');

    await click(button('录入碳资产'));
    const amount = container.querySelector('input[aria-label="资产数量（tCO₂）"]') as HTMLInputElement;
    await setInput(amount, '800');
    await click(button('保存'));
    expect(listCarbonAssets('2026年度')).toHaveLength(4);

    await click(button('开始预测'));
    expect(container.textContent).toContain('用于企业内部未来排放预测和碳资产需求规划');
    const baseline = container.querySelector('input[aria-label="历史基准排放"]') as HTMLInputElement;
    await setInput(baseline, '100000');
    await click(button('保存预测'));
    expect(container.textContent).toContain('101,000');
    expect(container.textContent).toContain('5,200');
  });

  it('keeps template-dependent quota and carryover estimates explicitly unavailable', async () => {
    await render('/asset-strategy/assets');
    expect(container.textContent).toContain('预计可取得配额');
    expect(container.textContent).toContain('预计可结转资产（结算后）');
    expect(container.textContent).toContain('参考基准待配置');
    expect(container.textContent).toContain('规则或数据待完善');
    expect(container.textContent).not.toContain('情景配额需求');
  });

  it.each([
    ['/asset-strategy/assets', 'AI履约准备分析', '预计全年排放约10.5万吨'],
  ])('renders the V7 AI summary on %s with one report entry', async (pathname, title, judgement) => {
    await render(pathname);

    expect(container.textContent).toContain(title);
    if (pathname.endsWith('/assets')) {
      expect(container.textContent).toContain('开始分析');
      expect(container.textContent).not.toContain(judgement);
      await click(button('开始分析'));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 750)); });
      expect(container.textContent).toContain(judgement);
      expect([...container.querySelectorAll('button')].filter((item) => item.textContent?.includes('查看研判依据'))).toHaveLength(0);
      expect([...container.querySelectorAll('button')].filter((item) => item.textContent?.includes('重新生成'))).toHaveLength(0);
    } else {
      expect(container.textContent).toContain(judgement);
    }
    const reportButtons = [...container.querySelectorAll('button')]
      .filter((item) => item.textContent?.includes('导出分析报告'));
    expect(reportButtons).toHaveLength(1);
  });

  it('turns duplicated structure charts into a finding-to-action analysis flow', async () => {
    const analysis = buildStrategyAnalysis('month', '全企业');
    await render('/asset-strategy/analysis');

    expect(container.textContent).not.toContain('统计范围');
    expect(container.textContent).toContain('能源品种消耗与成本对比');
    expect(container.textContent).toContain('单位综合用能成本');
    expect(container.textContent).toContain('元/tce');
    expect(container.textContent).toContain('结构对比分析发现');
    expect(container.textContent).toContain('从能源结构、成本结构和单位成本');
    expect(container.textContent).toContain('重点用能单元分析');
    expect(container.textContent).toContain('分析结论');
    expect(container.textContent).toContain('能耗量（tce）');
    expect(container.textContent).toContain('能耗占比');
    expect(container.textContent).toContain('能效指标');
    expect(container.textContent).toContain('能耗量同比');
    expect(container.textContent).not.toContain('能效依据');
    expect(container.textContent).not.toContain('优先关注级别');
    expect(container.textContent).toContain('能耗量');
    expect(container.textContent).toContain('估算成本（万元）');
    expect(container.textContent).toContain('不代表用能单元实际财务成本');
    expect(container.textContent).toContain('能效');
    expect(container.textContent).not.toContain('来源：');
    expect([...container.querySelectorAll('button')].some((item) => item.textContent?.includes('查看分析'))).toBe(true);
    const officeUnitRow = [...container.querySelectorAll('tr')].find((row) => row.textContent?.includes('办公区域'));
    const logisticsUnitRow = [...container.querySelectorAll('tr')].find((row) => row.textContent?.includes('仓储物流区域'));
    expect(officeUnitRow?.textContent).toContain('查看缺失数据');
    expect(logisticsUnitRow?.textContent).toContain('补充运营数据');
    expect(container.textContent).toContain('能耗占比');
    expect(container.textContent).toContain('成本占比');
    expect(container.textContent).toContain('单位用能成本');
    expect(container.textContent).not.toContain('单位成本 = 成本 ÷ 能耗量');
    expect(container.textContent).toContain('元/tce');
    expect(container.textContent).not.toContain('tce · 估算成本');
    expect(container.textContent).toContain('能耗占比');
    expect(container.textContent).toContain('成本占比');
    expect(container.textContent).toContain('操作');
    expect(container.textContent).not.toContain('能源消费结构');
    expect(container.textContent).not.toContain('能源成本结构');
    expect(analysis.structureDiagnosis).toHaveLength(analysis.query.structure.length);
    expect(analysis.coreFindings).toHaveLength(3);
    expect(analysis.coreFindings.map((finding) => finding.title).join(' ')).not.toContain('生产车间');
    expect(analysis.coreFindings.map((finding) => finding.title).join(' ')).toContain('成本结构差异');
    expect(analysis.coreFindings.map((finding) => finding.title).join(' ')).toContain('单位用能成本最高');
    expect(container.querySelectorAll('[class*="findingNeutral"]')).toHaveLength(3);
    expect(container.textContent).not.toContain('成本贡献显著偏高');
    expect(analysis.rows[0]?.action).toBeTruthy();
    expect(analysis.rows.find((row) => row.name === '生产车间B')?.efficiency?.ruleCode).toBe('BENCHMARK_DEVIATION');
    expect(analysis.rows.find((row) => row.name === '生产车间B')?.actionCode).toBe('GO_BENCHMARK');
    expect(analysis.rows.find((row) => row.name === '办公区域')?.efficiency?.ruleCode).toBe('METRIC_PERIOD_INCOMPLETE');
    expect(analysis.rows.find((row) => row.name === '办公区域')?.actionCode).toBe('GO_INTENSITY');

    await click(button('查看分析'));
    expect(container.textContent).toContain('生产车间A｜用能分析详情');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain('纳入分析原因');
    expect(container.textContent).toContain('判断依据');
    expect(container.textContent).toContain('关键指标');
    expect(container.textContent).toContain('能耗量');
    expect(container.textContent).toContain('能耗占比');
    expect(container.textContent).toContain('单位产品综合能耗');
    expect(container.textContent).not.toContain('基于当前诊断类型');
    expect(container.textContent).toContain('暂无明显偏差');
    expect(container.textContent).toContain('继续观察单位产品综合能耗变化');
    expect(container.textContent).not.toContain('数据口径');
    expect(container.textContent).not.toContain('能源计量数据是否完整');
    expect(container.textContent).not.toContain('采购价格或计价方式影响');
    expect(container.textContent).not.toContain('分析指标');
    expect(container.textContent).not.toContain('问题编码');
  });



  it('opens the cost assistant with one entry, analyzes the applied month, and offers a Word report', async () => {
    const service = new BalanceAiService();
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(620);
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(220);
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (value: string) => ({ width: value.length * 8 }),
    } as CanvasRenderingContext2D);
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      const input = JSON.parse(String(options?.body));
      if (String(_url).endsWith('/cost-report')) return Response.json({ report: await service.costReport(input.analysisId) });
      return Response.json({ analysis: service.diagnoseCost(input.snapshot) });
    });
    vi.setSystemTime(new Date('2026-11-21T00:00:00+08:00'));
    try {
      await render('/asset-strategy/analysis');
      await act(async () => {
        const month = container.querySelector<HTMLSelectElement>('select[aria-label="分析月份"]')!;
        month.value = '6';
        month.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await click(button('查询'));
      const entry = container.querySelector('[data-prd="REQ-AI-ANALYSIS"]')!;
      expect(entry.querySelectorAll('button')).toHaveLength(1);
      await click(button('开始智能分析', entry));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe('/api/balance-ai/cost-diagnose');
      const drawer = container.querySelector('[role="dialog"][aria-label="AI用能成本优化助手"]')!;
      expect(drawer.textContent).toContain('460.10 万元');
      expect(drawer.textContent).toContain('增加 5.70 万元');
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(drawer.textContent).toContain('主要增支贡献占比');
      expect(drawer.querySelectorAll('figure svg')).toHaveLength(1);
      expect(drawer.textContent).toContain('综合成本变化分解');
      await click(button('电力', drawer));
      expect(drawer.textContent).toContain('电力成本变化分解');
      expect(drawer.textContent).toContain('用量变化影响 +5.27 万元');
      await click(button('原煤', drawer));
      expect(drawer.textContent).toContain('原煤成本变化分解');
      expect(drawer.textContent).toContain('用量变化影响 +1.13 万元');
      await click(button('查看完整报告', drawer));
      const report = document.querySelector('[role="dialog"][aria-label="用能成本分析与优化策略报告"]')!;
      expect(report.textContent).toContain('电力330.00334.00+4.00');
      expect(report.textContent).toContain('+5.27');
      expect(report.textContent).toContain('-1.27');
      expect(report.textContent).toContain('平均综合成本影响');
      expect(report.textContent).toContain('导出 Word');
      expect(report.textContent).toContain('导出 PDF');
    } finally {
      fetch.mockRestore();
      width.mockRestore();
      height.mockRestore();
      canvas.mockRestore();
      vi.useRealTimers();
      service.close();
    }
  });

  it('does not expose regeneration after strategy query conditions change', async () => {
    await render('/asset-strategy/analysis');
    await click(button('查询'));

    expect(container.textContent).toContain('查询条件已更新');
    expect([...container.querySelectorAll('button')]
      .filter((item) => item.textContent?.includes('重新生成'))).toHaveLength(0);
  });
});
