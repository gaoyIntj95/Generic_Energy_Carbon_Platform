import { act } from 'react';
import { readFileSync } from 'node:fs';
import { ThemeDrawer } from '../src/pages/newPrototype/BalanceThemeContent';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BalanceAiAssistant, type BalanceAiContext } from '../src/pages/newPrototype/BalanceAiAssistant';
import { buildBalanceAiObjects, validateBalanceSupplement } from '../src/pages/newPrototype/balanceAiWorkflow';
import * as records from '../src/mocks/dataManagementV11Store';
import JSZip from 'jszip';
import { BalanceAiService } from '../server/balance-ai/service';
import { balanceResultFocus } from '../src/pages/newPrototype/balanceResultFocus';
import type { BalanceDiagnosis } from '../src/modules/energy-efficiency/balanceAiContract';

vi.mock('../src/pages/newPrototype/BalanceAiDecompositionChart', () => ({ default: () => <div data-testid="decomposition-chart" /> }));

const fixture = (): BalanceAiContext => ({
  organization: '测试企业', period: '2026年6月', cutoff: '未记录', evidence: [], pendingCount: 1,
  objects: [{ id: 'enterprise', name: '测试企业', kind: '全企业', parent: '—', evidence: [{ label: '电力消费', value: '0 kWh', note: '记录 R1' }], gaps: [] }],
  issues: [{ objectId: 'enterprise', object: '测试企业', issue: '分配差额', evidence: '10 tce', action: '核对原始计量记录', status: '待核查' }],
});
const diagnosis = {
  summary: '电力分配差额需要核对。', relationships: [], recommendations: ['核对原始计量记录'], limitations: ['损失量待核实'],
  highlights: [{
    object: '测试企业', issue: '分配差额', summary: '待分配量需要核实', action: '核对原始计量记录', evidence: '待分配 10 tce。来源 R1。', conclusion: '定位到电力', limitation: '损失量待核实',
    reportFindings: [{
      findingId: 'finding-electricity', title: '核对电力分配', judgement: '定位到电力。', facts: ['待分配 10 tce。'], priority: 'first' as const,
      owner: '计量人员', action: '核对原始计量记录。', verification: '对齐结算期后重算。',
      limitation: '损失量待核实。', method: ['可分配量减去一级分配量。'], sourceIds: ['R1'],
      decomposition: { baseMonth: 5, month: 6, scale: -31.52, intensity: 36.37, net: 4.85 },
    }],
  }],
};
let container: HTMLDivElement;
let root: Root;
const findButton = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent?.replace(/\s*→\s*$/, '').trim() === label);
const click = async (label: string) => act(async () => { findButton(label)?.click(); });
const ask = async (value: string) => {
  const chat = container.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(chat, value);
    chat.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('发送');
};
const render = async (context = fixture()) => act(async () => { root.render(<BalanceAiAssistant context={context} notify={() => undefined} />); });
const diagnosed = (analysisId = 'analysis-1') => Response.json({ analysis: { analysisId, diagnosis } });
const modelDiagnosed = (analysisId = 'model-1') => Response.json({ analysis: { analysisId, diagnosis, conversation: { mode: 'deepseek', model: 'deepseek-flash' } } });
const versionedFixture = (): BalanceAiContext => ({ ...fixture(), facts: { period: { year: 2026, month: 6, grain: 'month' }, objects: [], allocations: [] } });
const aiVersion = (analysisId = 'model-1') => Response.json({ pending: false, result: {
  analysisId, revision: 1, status: 'partial', diagnosis,
  targets: [{ key: 'finding-electricity', kind: 'finding', ids: ['finding-electricity'] }],
  items: [{ targetKey: 'finding-electricity', source: 'ai', validation: 'accepted', text: '按供用记录逐项核对电量。', details: {} }],
} });
const setDraft = async (value: string) => act(async () => {
  const chat = container.querySelector<HTMLTextAreaElement>('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(chat, value);
  chat.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('能效助手闭环', () => {
  it('六月抽屉展示关键差异，重要观察保留在分析数据中', async () => {
    const snapshot = JSON.parse(readFileSync('outputs/20261125-balance-release/六月-输入.json', 'utf8')).snapshot;
    const service = new BalanceAiService();
    try {
      const { diagnosis } = service.diagnose({ ...snapshot, attachmentIds: [] });
      await act(async () => root.render(<ThemeDrawer diagnosis={diagnosis} cutoff="2026-06-30" disabled={false} onQuestion={() => undefined} />));
      expect(container.querySelector('.drawer-energy-lead')).toBeNull();
      const opportunity = container.querySelector('.drawer-energy-opportunity')!;
      expect(opportunity.querySelector('h4')).toHaveTextContent('生产车间B · 优先核查电力单耗');
      expect(opportunity.querySelector('p')).toHaveTextContent('产量下降 7.5%，综合能耗仍上升 1.15%，单位产品综合能耗上升 9.36%');
      expect(opportunity.querySelector('p')).not.toHaveTextContent('31.52');
      expect(opportunity.querySelector('[aria-label="关键指标"]')).not.toHaveTextContent('9.36%');

      expect(findButton('展开分析详情')).toBeUndefined();
      expect(findButton('收起分析详情')).toBeUndefined();
      const evidence = container.querySelector('.drawer-energy-opportunity section[aria-labelledby]')!;
      expect(evidence).toBeVisible();
      expect(evidence).toHaveTextContent('规模贡献');
      expect(evidence).toHaveTextContent('31.52');
      expect(evidence).toHaveTextContent('本期与比较期实绩');
      expect(evidence).not.toHaveTextContent('单位能耗上升抵消了业务量下降带来的能耗减少');

      expect(container).not.toHaveTextContent('能源去向核查');
      expect(container).not.toHaveTextContent('重点问题与处理建议');
      expect(container).not.toHaveTextContent('本期重要观察');
      expect(diagnosis.observations).toHaveLength(3);
      const judgment = container.querySelector('[aria-label="AI智能研判"]')!;
      expect(judgment).toHaveTextContent('AI 模型未配置');
      expect(container).not.toHaveTextContent('查看分析依据');
      const first = diagnosis.analysis!.optimizationOpportunities![0];
      const theme = diagnosis.analysis!.themes.find(item => item.id === first.themeId)!;
      const second = { ...first, themeId: 'another-opportunity', title: '第二项优化机会' };
      diagnosis.analysis!.themes.push({ ...theme, id: second.themeId });
      diagnosis.analysis!.optimizationOpportunities!.push(second);
      const investigate = vi.fn().mockResolvedValue({ status: 'needs-data', message: '请先补齐第二项机会的记录。' });
      await act(async () => root.render(<ThemeDrawer diagnosis={diagnosis} disabled={false} onQuestion={() => undefined} onInvestigate={investigate} />));
      const select = judgment.querySelector('select')!;
      expect(select.value).toBe(first.themeId);
      await act(async () => {
        select.value = second.themeId;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await click('深度研判');
      expect(investigate).toHaveBeenCalledExactlyOnceWith(second.themeId);
      expect(judgment).toHaveTextContent('请先补齐第二项机会的记录。');
    } finally {
      service.close();
    }
  });

  it('零正式发现的对标机会支持定向研判和规则报告', async () => {
    const service = new BalanceAiService();
    const analysis = service.diagnose({
      organization: '测试企业', period: '2026年6月', cutoff: '未记录', issues: [], attachmentIds: [],
      facts: {
        period: { year: 2026, grain: 'month', month: 6 }, allocations: [],
        objects: [{
          id: 'workshop', name: '装配车间', kind: '一级用能单元', parent: '测试企业', evidence: [], gaps: [], consumption: [],
          intensity: {
            metricId: 'specific', name: '单位产品综合能耗', unit: 'tce/t', denominatorName: '产量',
            productBased: true, sourceIds: ['meter', 'output'],
            months: [{ month: 5, energy: 104, output: 100 }, { month: 6, energy: 102, output: 100 }],
          },
          benchmarks: [{ id: 'specific', name: '单位产品综合能耗', unit: 'tce/t', actual: 1.02, target: 1, direction: 'low', sourceIds: ['target'] }],
        }],
      },
    });
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body));
      if (url.endsWith('/diagnose')) return Response.json({ analysis });
      if (url.endsWith('/diagnosis-version')) {
        return Response.json(service.readDiagnosis(analysis.analysisId));
      }
      if (url.endsWith('/opportunity-investigation')) {
        return Response.json(await service.investigateOpportunity(input.analysisId, input.revision, input.themeId));
      }
      return Response.json(service.answer(analysis.analysisId, input.question));
    });
    vi.stubGlobal('fetch', fetch);
    await render({ ...versionedFixture(), issues: [], pendingCount: 0 });
    await click('开始智能分析');
    expect(analysis.diagnosis.findingCount).toBe(0);
    expect(container).toHaveTextContent('能效优化机会');
    const result = container.querySelector('[aria-label="当前分析结果"]')!;
    expect(result.querySelector('.drawer-energy-lead')).toBeNull();
    expect(result.querySelectorAll('[aria-label="关键指标"]')).toHaveLength(1);
    const opportunity = result.querySelector('.drawer-energy-opportunity')!;
    expect(result.firstElementChild).toContainElement(opportunity);
    expect(opportunity.querySelectorAll('button')).toHaveLength(0);
    expect(opportunity.querySelector('button[aria-expanded]')).toBeNull();
    const details = opportunity.querySelector('section[aria-labelledby]')!;
    expect(details).toBeVisible();
    expect(opportunity.querySelector('h4')).toHaveTextContent('装配车间 · 单位产品综合能耗目标差距');
    expect(opportunity.querySelector('[data-tone="attention"] dt')).toHaveTextContent('不利偏差');
    expect(opportunity.querySelector('[data-tone="attention"] dd')).toHaveTextContent('+2%');
    expect(opportunity.querySelector('[data-direction]')).toBeNull();
    expect(opportunity.querySelector('h4')).not.toHaveTextContent('待机');
    expect(details).not.toHaveTextContent('补充参照');
    expect(details.querySelector('details')).toBeNull();
    expect(details).toHaveTextContent('措施评估');
    expect(details).toHaveTextContent('效果复测');
    expect(details).toHaveTextContent('在可比工况下实测节能量');
    await click('装配车间先查什么？');
    const suggestedQuestion = container.querySelector('textarea')?.value;
    expect(suggestedQuestion).toContain('装配车间 · 单位产品综合能耗目标差距');
    const judgment = container.querySelector('[aria-label="AI智能研判"]')!;
    const investigate = findButton('深度研判')!;
    expect(judgment).toContainElement(investigate);
    expect(judgment.querySelector('p')).toBeNull();
    expect(judgment).not.toHaveTextContent('取数时间');
    expect(fetch.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['diagnose', 'diagnosis-version']);
    expect(judgment).not.toHaveTextContent('展开研判');
    await act(async () => investigate.click());
    expect(container.querySelector('textarea')?.value).toBe(suggestedQuestion);
    expect(container).toHaveTextContent('模型暂不可用');
    expect(findButton('深度研判')).toBeDefined();
    await click('发送');
    expect(container).toHaveTextContent('复核目标适用范围及实绩口径');
    await click('查看回答依据（2）');
    expect(container).toHaveTextContent('装配车间 · 能效对标与适用目标');
    expect(container).not.toHaveTextContent('来源记录 meter');
    expect(findButton('查看完整报告')).toBeEnabled();
    service.close();
  });

  it('数据不足时保留诊断摘要和补齐数据提示', async () => {
    const emptyDiagnosis = { ...diagnosis, summary: '本期数据不足，暂未形成诊断结论。', highlights: [] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ analysis: { analysisId: 'empty', diagnosis: emptyDiagnosis } })));
    await render({ ...fixture(), issues: [], pendingCount: 0 }); await click('开始智能分析');
    expect(container.textContent).toContain(emptyDiagnosis.summary);
    expect(container.querySelector('figure')).toBeNull();
    expect(container.querySelector('[aria-label="待核查问题"]')).toBeNull();
    expect(container.textContent).not.toContain('下一步行动建议');
    const basis = [...container.querySelectorAll('details')].filter((item) => item.querySelector('summary')?.textContent === '数据来源');
    expect(basis).toHaveLength(0);
    expect(findButton('查看完整报告')).toBeDisabled();
  });

  it('现场说明随本轮对象和来源保存，并在对话中标记待核实', async () => {
    const service = new BalanceAiService();
    const context = versionedFixture();
    context.facts!.objects = [{ id: 'unit-a', name: '装配车间', kind: '一级用能单元', parent: '测试企业', evidence: [], gaps: [], consumption: [] }];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body));
      if (url.endsWith('/diagnose')) return Response.json({ analysis: service.diagnose({ ...input.snapshot, attachmentIds: [] }) });
      if (url.endsWith('/diagnosis-version')) return Response.json(service.readDiagnosis(input.analysisId));
      return Response.json(service.recordSupplement(input.analysisId, input.question, input.supplement, input.attachmentIds));
    });
    vi.stubGlobal('fetch', fetch);
    await render(context);
    await click('开始智能分析');
    expect(findButton('补充现场说明')).toBeUndefined();
    await setDraft('如果装配车间6月设备停机后没有断电，会影响用电吗？');
    expect(container.querySelector('[aria-label="现场资料关联"]')).toBeNull();
    await setDraft('夜班部分设备持续待机。\n提供者：值班工程师\n来源：巡检记录');
    expect(findButton('发送')).toBeDisabled();
    await act(async () => {
      const association = container.querySelector('[aria-label="现场资料关联"]')!;
      const selector = association.querySelector('select')!;
      selector.value = 'unit-a';
      selector.dispatchEvent(new Event('change', { bubbles: true }));
      association.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    });
    expect(findButton('发送')).toBeEnabled();
    await click('发送');
    expect(container.querySelector('[aria-label="现场说明"]')).toHaveTextContent('装配车间 · 2026 年 6 月 · 待核实 · 提供者 值班工程师 · 来源 巡检记录');
    expect(findButton('查看完整报告')).toBeDisabled();
    service.close();
  });

  it('研判等待期间可打开规则报告，后续修订不覆盖已打开正文',async()=>{
    let publish!:(r:Response)=>void;
    const transport=vi.fn().mockResolvedValueOnce(modelDiagnosed('versioned'))
      .mockImplementationOnce(()=>new Promise<Response>(resolve=>{publish=resolve;}));
    vi.stubGlobal('fetch',transport);
    await render(versionedFixture());await click('开始智能分析');
    expect(findButton('查看基础报告')).toBeUndefined();
    expect(container).not.toHaveTextContent('本轮分析结果');
    const reportButton = findButton('查看完整报告');
    expect(reportButton).toBeEnabled();
    const report=()=>document.querySelector('article.balance-diagnosis-report');
    await click('查看完整报告');
    expect(report()?.textContent).not.toContain('按供用记录逐项核对电量。');
    await act(async()=>publish(aiVersion('versioned')));
    expect(container).not.toHaveTextContent('AI 研判部分采用');
    expect(report()?.textContent).not.toContain('按供用记录逐项核对电量。');
    await act(async()=>document.querySelector<HTMLButtonElement>('.balance-report-page .top-left button')!.click());
    expect(findButton('查看完整报告')).toBe(reportButton);
    expect(reportButton).toBeEnabled();
    await click('查看完整报告');expect(report()?.textContent).toContain('按供用记录逐项核对电量。');
    await act(async()=>document.querySelector<HTMLButtonElement>('.balance-report-page .top-left button')!.click());
    await click('查看完整报告');expect(report()?.textContent).toContain('按供用记录逐项核对电量。');
    expect(transport.mock.calls.map(([url])=>String(url).split('/').at(-1))).toEqual(['diagnose','diagnosis-version']);
  });
  it('模型仅选择预设核查路径时，继续展示规则分析和报告', async () => {
    const version = {
      pending: false, result: { analysisId: 'model-1', revision: 1, status: 'rule-assessment', diagnosis,
        targets: [{ key: 'theme', kind: 'theme', ids: ['electricity'] }],
        items: [{ targetKey: 'theme', source: 'ai', validation: 'accepted', text: '先核对电力分配。', details: { check: 'meter' } }],
      },
    };
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed()).mockResolvedValueOnce(Response.json(version));
    vi.stubGlobal('fetch', fetch);
    await render(versionedFixture()); await click('开始智能分析');
    expect(container).toHaveTextContent('规则分析');
    expect(findButton('查看完整报告')).toBeEnabled();
    expect(findButton('重新生成 AI 研判')).toBeUndefined();
    expect(fetch.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual([
      'diagnose', 'diagnosis-version',
    ]);
  });

  it.each(['month', 'year'] as const)('%s 没有适用 AI 任务时正常展示本轮结果', async (grain) => {
    const context = versionedFixture();
    const diagnosisWithGap = { ...diagnosis, review: { status: 'checked', checks: [],
      gaps: [{ label: '电力分配覆盖期待核对', action: '核对总表和分表的统计月份。' }] } };
    const response = {
      pending: false,
      result: { analysisId: 'model-1', revision: 0, status: 'base', diagnosis: diagnosisWithGap, targets: [], items: [] },
      assessment: { status: 'rule-assessment', usage: { modelCalls: 0 } },
    };
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed()).mockResolvedValueOnce(Response.json(response));
    vi.stubGlobal('fetch', fetch);
    await render({ ...context, period: grain === 'month' ? '2026年6月' : '2026年度',
      facts: { ...context.facts!, period: { year: 2026, month: 6, grain } } });
    await click('开始智能分析');
    const sources = [...container.querySelectorAll('details')].find(item => item.querySelector('summary')?.textContent === '数据来源');
    expect(sources).toBeUndefined();
    expect(container).toHaveTextContent('规则分析');
    expect(container).not.toHaveTextContent('没有可继续研判的项目');
    expect(findButton('重新生成 AI 研判')).toBeUndefined();
    expect(findButton('查看完整报告')).toBeEnabled();
  });

  it.each(['DeepSeek 问答超时或已取消', '年度研判结构无效'])('AI 研判失败时保留报告及规则分析（%s）', async (failure) => {
    const result = { analysisId: 'model-1', revision: 0, status: 'base', diagnosis, targets: [], items: [] };
    const failed = { pending: false, result, assessment: { status: 'fallback', usage: { failure } } };
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed()).mockResolvedValueOnce(Response.json(failed));
    vi.stubGlobal('fetch', fetch);
    await render(versionedFixture());
    await click('开始智能分析');
    expect(container).toHaveTextContent('规则分析');
    expect(container).not.toHaveTextContent(/未通过校验|AI 研判超时/);
    expect(findButton('重新生成 AI 研判')).toBeUndefined();
    expect(findButton('查看完整报告')).toBeEnabled();
  });
  it('先展示计算事实，开场失败可单独重试，关闭重开复用成功解读', async () => {
    let rejectOpening!: (error: Error) => void;
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed())
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOpening = reject; }))
      .mockResolvedValueOnce(Response.json({ answer: '关联解读完成，原因仍待验证。', mode: 'deepseek' }));
    vi.stubGlobal('fetch', fetch);
    await render(); await click('开始智能分析');
    expect(container.textContent).not.toContain('正在综合分析');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('定位到电力。');
    expect(findButton('查看完整报告')).toBeEnabled();
    expect(findButton('查看完整报告')?.closest('form')).toBe(findButton('分析记录')?.closest('form'));
    expect(findButton('查看完整报告')?.closest('header')).toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>('[aria-label="AI智能研判"] button[aria-expanded]')!;
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await act(async () => toggle.click());
    expect(toggle).toHaveTextContent('收起研判');
    expect(container.textContent).toContain('正在综合分析');
    await click('哪些原因有依据？');
    expect(container.querySelector('textarea')?.value).toContain('2026年6月，测试企业');
    expect(findButton('分析中…')).toBeDisabled();
    await setDraft('');
    await act(async () => rejectOpening(new Error('模型暂不可用')));
    expect(container.textContent).toContain('当前保留数据摘要');
    await click('重试解读');
    expect(container.textContent).toContain('AI 解读完成');
    expect(container.textContent).toContain('关联解读完成，原因仍待验证。');
    expect(fetch.mock.calls.map((args) => String(args[0]).split('/').at(-1))).toEqual(['diagnose', 'opening', 'opening']);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="关闭抽屉"]')!.click());
    await click('开始智能分析');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('关联解读完成，原因仍待验证。');
  });

  it('旧开场迟到时不覆盖重新分析或新期间的结果', async () => {
    let resolveOld!: (value: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed('old'))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(modelDiagnosed('fresh'))
      .mockResolvedValueOnce(Response.json({ answer: '最新口径的解读', mode: 'deepseek' }))
      .mockResolvedValueOnce(modelDiagnosed('july'))
      .mockResolvedValueOnce(Response.json({ answer: '七月解读', mode: 'deepseek' }));
    vi.stubGlobal('fetch', fetch);
    const context = fixture();
    await render(context); await click('开始智能分析');
    const startJudgment = () => act(async () => container.querySelector<HTMLButtonElement>('[aria-label="AI智能研判"] button[aria-expanded="false"]')!.click());
    await startJudgment();
    await render({ ...context, cutoff: '更新口径' });
    await click('重新分析');
    await startJudgment();
    expect(container.textContent).toContain('最新口径的解读');
    await render({ ...context, period: '2026年7月' });
    await startJudgment();
    await act(async () => resolveOld(Response.json({ answer: '旧解读不应显示', mode: 'deepseek' })));
    expect(container.textContent).toContain('七月解读');
    expect(container.textContent).not.toContain('旧解读不应显示');
    await render({ ...context, cutoff: '更新口径' });
    expect(container.textContent).toContain('最新口径的解读');
    expect(container.textContent).not.toContain('旧解读不应显示');
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('建议问题只追加草稿，超长时保留原文并提示，不自动请求模型', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(diagnosed());
    const notify = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<BalanceAiAssistant context={fixture()} notify={notify} />));
    await click('开始智能分析'); await setDraft('已有补充资料');
    await click('需要补充什么资料？');
    expect(container.querySelector('textarea')?.value).toBe('已有补充资料\n2026年6月，测试企业：要验证当前原因假设，还需要补充哪些记录？');
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    await setDraft('测'.repeat(2000)); await click('哪些原因有依据？');
    expect(container.querySelector('textarea')?.value).toBe('测'.repeat(2000));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已保留原有输入'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('无可比数据不补零或固定车间，多个关联选择不改动原诊断顺序', () => {
    const base: BalanceDiagnosis = { ...diagnosis, highlights: [{ ...diagnosis.highlights[0], object: '新车间', reportFindings: [] }] };
    expect(balanceResultFocus(base)).toMatchObject({ title: '新车间：分配差额', data: undefined, metrics: [] });
    const small = { ...base.highlights[0], decomposition: { baseMonth: 5, month: 6, scale: 10, intensity: -5, net: 5 } };
    const large = { ...small, object: '另一车间', decomposition: { baseMonth: 5, month: 6, scale: -10, intensity: 30, net: 20 } };
    const multi = { ...base, highlights: [small, large] };
    expect(balanceResultFocus(multi).primary.object).toBe('另一车间');
    expect(multi.highlights[0]).toBe(small);
    expect(balanceResultFocus({ ...base, highlights: [] }).metrics).toEqual([]);
  });

  it('按同一对象同期间计算三个变化指标，零分母和重名记录不制造增长率', () => {
    const facts = { period: { year: 2026, grain: 'month' as const, month: 6 }, allocations: [], objects: [{
      id: 'test-unit', name: '测试企业', parent: '', kind: '车间', evidence: [], gaps: [], consumption: [],
      intensity: { name: '单耗', unit: 'tce/t', denominatorName: '产量', productBased: true, sourceIds: [],
        months: [{ month: 5, output: 8000, energy: 420.285991 }, { month: 6, output: 7400, energy: 425.134642 }] },
    }] };
    const result = balanceResultFocus(diagnosis, facts);
    expect(result.title).toContain('抵消了减产带来的降耗');
    expect(result.metrics[0].value).toBeCloseTo(-7.5, 2);
    expect(result.metrics[1].value).toBeCloseTo(1.15, 2);
    expect(result.metrics[2].value).toBeCloseTo(9.36, 2);
    expect(balanceResultFocus(diagnosis, { ...facts, objects: [...facts.objects, { ...facts.objects[0], id: 'duplicate-name' }] }).metrics).toEqual([]);
    facts.objects[0].intensity.months[0].output = 0;
    expect(balanceResultFocus(diagnosis, facts).metrics).toEqual([]);
  });

  it('区分已配置模型与成功回答，认证失败保留输入，成功后显示业务依据', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ analysis: {
      analysisId: 'model-analysis', diagnosis, conversation: { mode: 'deepseek', model: 'deepseek-flash' },
    } }))
      .mockResolvedValueOnce(Response.json({ message: 'DeepSeek 身份验证失败，请检查服务端密钥。' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ answer: '当前差额应先核对计量边界。', mode: 'deepseek', sources: [{ id: 'E1', label: '企业能源分配与计量边界' }] })));
    await render(); await click('开始智能分析');
    expect(container.textContent).not.toContain('已配置 DeepSeek 问答');
    await ask('差额是什么原因？');
    expect(container.querySelector('textarea')?.value).toBe('差额是什么原因？');
    expect(container.textContent).toContain('智能问答服务暂不可用，问题已保留');
    expect(container.textContent).not.toContain('当前差额应先核对计量边界');
    await click('发送');
    expect(container.textContent).toContain('当前差额应先核对计量边界');
    expect(container.textContent).not.toContain('DeepSeek');
    expect(container.textContent).toContain('企业能源分配与计量边界');
  });

  it('分析超时后可重试，不永久停留在加载状态', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(diagnosed());
    vi.stubGlobal('fetch', fetch);
    await render(); await click('开始智能分析');
    expect(container.textContent).toContain('正在分析');
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('请求超时');
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await click('重试分析');
    expect(container.textContent).toContain('定位到电力。');
  });

  it('依据更新后标记历史回答，重新分析不把旧对话当成本轮证据', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(diagnosed())
      .mockResolvedValueOnce(Response.json({ answer: '旧轮次回答' }))
      .mockResolvedValueOnce(diagnosed('analysis-2'))
      .mockResolvedValueOnce(Response.json({ answer: '新轮次回答' }));
    vi.stubGlobal('fetch', fetch);
    const context = fixture();
    await render(context); await click('开始智能分析'); await ask('哪些问题？');
    await render({ ...context, cutoff: '2026-06-30' });
    expect(container.querySelector('[role="log"]')?.textContent).toContain('历史回答');
    await click('重新分析'); await ask('当前呢？');
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toMatchObject({ analysisId: 'analysis-2', history: [] });
    expect(container.querySelector('[role="log"]')?.textContent).not.toContain('旧轮次回答');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('新轮次回答');
    await click('分析记录');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find((item) => item.textContent?.includes('哪些问题？'))?.click());
    expect(container.querySelector('[aria-label="历史对话记录"]')?.textContent).toContain('旧轮次回答');
    expect(findButton('重新分析')).toBeDefined();
  });

  it('刷新后保留历史和原草稿，应用原范围只核验原分析并按原编号续问', async () => {
    let analysisCount = 0;
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith('/conversation-status')) return Response.json({ available: true });
      if (url.endsWith('/diagnose')) return diagnosed('analysis-' + ++analysisCount);
      const input = JSON.parse(String(options.body));
      return Response.json({ answer: '回答：' + input.question, diagnosisId: input.analysisId });
    });
    const applyScope = vi.fn(({ year, period, month }: { year: number; period: 'month' | 'year'; month: number }) => {
      root.render(<BalanceAiAssistant context={{ ...fixture(), period: year + '年' + month + '月' }}
        notify={() => undefined} pageFilters={{ year, period, month }} onApplyHistoryFilters={applyScope} />);
    });
    const openRecord = async () => {
      await click('分析记录');
      expect(container.querySelector('details:has(> summary)')?.querySelector('summary')?.textContent).toContain('仅分析');
      expect(container.querySelector('details:has(> summary)')).not.toHaveAttribute('open');
      expect(container.querySelector('ul li button strong')?.textContent).toBe('六月差额从哪来？');
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find(
        (item) => item.textContent?.includes('六月差额从哪来？'),
      )?.click());
    };
    vi.stubGlobal('fetch', fetch);
    await render();
    await click('开始智能分析');
    await ask('六月差额从哪来？');
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<BalanceAiAssistant context={{ ...fixture(), period: '2026年7月' }}
      notify={() => undefined} pageFilters={{ year: 2026, period: 'month', month: 7 }} onApplyHistoryFilters={applyScope} />));
    await click('开始智能分析');
    await setDraft('七月尚未发送的问题');
    await openRecord();
    expect(container.querySelector('[aria-label="历史对话记录"]')?.textContent).toContain('回答：六月差额从哪来？');
    expect(findButton('继续此对话')).toBeUndefined();
    await click('返回当前对话');
    expect(container.querySelector('textarea')?.value).toBe('七月尚未发送的问题');
    await openRecord();
    await click('应用原范围并核验');
    expect(applyScope).toHaveBeenCalledWith({ year: 2026, period: 'month', month: 6 }, 'balance');
    expect(analysisCount).toBe(2);
    expect(container.querySelector('[aria-label="历史对话操作"]')).toContainElement(findButton('继续此对话'));
    await click('继续此对话');
    await ask('那要查哪条记录？');
    const requests = fetch.mock.calls.filter(([url]) => url.endsWith('/answer'));
    expect(JSON.parse(String(requests.at(-1)?.[1].body))).toMatchObject({
      analysisId: 'analysis-1', question: '那要查哪条记录？', history: ['六月差额从哪来？'],
    });
    expect(container.querySelector('[aria-label="历史对话记录"]')?.textContent).toContain('回答：那要查哪条记录？');
    await click('返回当前对话');
    expect(applyScope).toHaveBeenLastCalledWith({ year: 2026, period: 'month', month: 7 }, 'balance');
    expect(container.querySelector('textarea')?.value).toBe('七月尚未发送的问题');
    expect(analysisCount).toBe(2);
  });

  it('按批显示服务端历史问答，应用筛选并按原分析继续提问', async () => {
    const id = 'saved-june';
    const row = { id, analysisId: id, kind: 'balance', organization: '某制造企业', scope: '某制造企业',
      period: fixture().period, generatedAt: '2026/6/30', updatedAt: 1, summary: '此前分析',
      firstQuestion: '六月蒸汽怎么查？', fingerprint: '', messages: [], serverSaved: true };
    const message = (index: number) => ({ analysisId: id, requestId: 'turn-' + index,
      text: '问题 ' + index, answer: '回答 ' + index, attachments: [] });
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      const request = JSON.parse(String(options.body));
      if (url.endsWith('/diagnose')) return Response.json({ analysis: { analysisId: 'current', diagnosis, serverSaved: true } });
      if (url.endsWith('/history')) return Response.json({ records: [row] });
      if (url.endsWith('/conversation-status')) return Response.json({ available: true, basisChanged: false });
      if (url.endsWith('/history-messages')) return Response.json(request.before ? { messages: [message(1)] } : {
        before: 2, messages: Array.from({ length: 20 }, (_, i) => message(i + 2)),
      });
      if (url.endsWith('/answer')) return Response.json({ ...message(22), diagnosisId: id });
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetch);
    await render({ ...fixture(), organization: row.organization });
    await click('开始智能分析');
    await click('分析记录');
    const objectFilter = container.querySelector<HTMLInputElement>('input[name="object"]')!;
    objectFilter.value = '动力中心';
    await click('筛选');
    expect(fetch.mock.calls.some(([url, options]) => url.endsWith('/history') && JSON.parse(String(options.body)).object === '动力中心')).toBe(true);
    await act(async () => container.querySelector<HTMLButtonElement>('li button')!.click());
    const historyLog = () => container.querySelector('[aria-label="历史对话记录"]')!;
    expect(historyLog().querySelectorAll('article')).toHaveLength(20);
    await click('加载更早消息');
    expect(historyLog().querySelectorAll('article')).toHaveLength(21);
    expect(historyLog().querySelector('article')?.textContent).toContain('问题 1');
    await click('继续此对话');
    await ask('接下来怎么查？');
    expect(historyLog().querySelector('article:last-child')?.textContent).toContain('回答 22');
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body))).toMatchObject({ analysisId: id, question: '接下来怎么查？', requestId: expect.any(String) });
  });

  it('保存失败后保留回答，重试仅保存一次', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(diagnosed()).mockResolvedValueOnce(Response.json({ answer: '已核对总表。' }));
    vi.stubGlobal('fetch', fetch);
    await render();
    await click('开始智能分析');
    vi.mocked(window.localStorage.setItem).mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    await ask('总表是否已核对？');
    expect(container.querySelector('[role="log"]')?.textContent).toContain('已核对总表。');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('回答尚未保存');
    await click('重试保存');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('[role="log"] article')).toHaveLength(1);
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    await click('开始智能分析');
    await click('分析记录');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('li button')].find(
      (item) => item.textContent?.includes('总表是否已核对？'),
    )?.click());
    expect(container.querySelectorAll('[aria-label="历史对话记录"] article')).toHaveLength(1);
  });

  it('重新分析失败时旧结果只作历史，不继续问答或导出为当前报告', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(diagnosed())
      .mockResolvedValueOnce(Response.json({ message: '当前分析已失效' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ message: '重新分析失败' }, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await render(); await click('开始智能分析'); await ask('当前结果？');
    await click('重新分析');
    expect(container.textContent).toContain('上次分析');
    expect(findButton('查看完整报告')).toBeDisabled();
    expect(findButton('发送')).toBeDisabled();
    expect(container.querySelector('textarea')?.value).toBe('当前结果？');
    expect(findButton('重试分析')).toBeDefined();
  });
  it('一个入口自动诊断，完整报告保留计算证据与限制', async () => {
    const fetch = vi.fn(async (url: string) => url.endsWith('/diagnosis-version') ? aiVersion() : modelDiagnosed());
    vi.stubGlobal('fetch', fetch);
    await render(versionedFixture());
    expect(findButton('智能对话')).toBeUndefined();
    expect(findButton('诊断报告')).toBeUndefined();
    expect(container.querySelectorAll('[data-prd="REQ-AI-BALANCE"]')).toHaveLength(1);
    await click('开始智能分析');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('定位到电力。');
    expect(container.querySelector('[data-testid="decomposition-chart"]')).not.toBeNull();
    expect([...container.querySelectorAll('button')].filter((item) => item.textContent === '查看完整报告')).toHaveLength(1);
    const followUp = [...container.querySelectorAll('details')].find((item) => item.querySelector('summary')?.textContent === '查看核查要点');
    expect(followUp?.textContent).toContain('对齐结算期后重算。');
    expect(followUp?.textContent).not.toContain('来源 R1');
    await click('查看完整报告');
    const report = document.querySelector('[aria-label="能源平衡与能效诊断报告"]');
    expect(report?.querySelector('.balance-report-finding')?.textContent).toContain('待分配 10 tce。');
    expect(report?.querySelector('.balance-report-finding')?.textContent).not.toContain('来源记录');
    expect(report?.querySelector('.balance-report-finding')?.textContent).toContain('损失量待核实。');
    expect(report?.querySelector('.source-grid')).toBeNull();
    expect([...report!.querySelectorAll('.report-section > h2')].map((heading) => heading.textContent)).toEqual([
      '01诊断摘要', '02分析依据与结果', '03重点问题诊断', '04优化措施与实施路径',
    ]);
    expect([...report!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['‹返回', '导出 PDF', '导出 Word']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(report?.textContent).toContain('对齐结算期后重算。');
    expect(report?.textContent).not.toContain('调整工艺参数');
    let exported: Blob | undefined;
    const url = vi.fn((blob: Blob) => { exported = blob; return 'blob:balance-report'; });
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: url, revokeObjectURL: vi.fn() }));
    let filename = '';
    const link = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    await act(async () => {
      [...report!.querySelectorAll('button')].find((item) => item.textContent === '导出 Word')?.click();
      await vi.waitFor(() => expect(link).toHaveBeenCalledOnce());
    });
    expect(filename).toBe('2026年6月_能源平衡与能效诊断报告.docx');
    expect(exported?.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(exported!);
    });
    const zip = await JSZip.loadAsync(bytes);
    const documentXml = await zip.file('word/document.xml')!.async('string');
    for (const filename of ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/document.xml']) {
      const xml = new DOMParser().parseFromString(await zip.file(filename)!.async('string'), 'application/xml');
      expect(xml.querySelector('parsererror')).toBeNull();
    }
    expect(documentXml).not.toContain('analysis-1');
    expect(documentXml).toContain('待分配 10 tce。');
    expect(documentXml).toContain('对齐结算期后重算。');
    expect(documentXml).not.toContain('来源记录 R1');
    expect(documentXml).toContain('04 优化措施与实施路径');
    const stylesXml = await zip.file('word/styles.xml')!.async('string');
    const footerXml = await zip.file('word/footer1.xml')!.async('string');
    const fonts = [...(stylesXml + footerXml).matchAll(/<w:rFonts[^>]+>/g)].map(([font]) => font);
    expect(fonts.length).toBeGreaterThan(5);
    for (const font of fonts) {
      for (const script of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
        expect(font).toContain(`w:${script}="Microsoft YaHei"`);
      }
    }
    expect(stylesXml).toContain('w:firstLineChars="200"');
    expect(stylesXml).toContain('w:after="120" w:line="360" w:lineRule="auto"');
    expect(documentXml).toContain('<w:tbl>');
    expect(documentXml).toContain('强度贡献');
    expect(documentXml).toContain('+36.37');
    expect(documentXml).toContain('w:fill="087B58"');
    expect(documentXml).toContain('w:fill="196C9E"');
  });

  it('问答失败保留输入，重试成功后用当前分析的对话历史承接追问', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(diagnosed())
      .mockResolvedValueOnce(Response.json({ message: '服务暂时不可用' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ answer: '车间B损失量待核实。' }))
      .mockResolvedValueOnce(Response.json({ answer: '按班次核对电力。' }));
    vi.stubGlobal('fetch', fetch);
    await render(); await click('开始智能分析');
    const question = '车间B的损耗是什么情况？';
    await ask(question);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('已保留本次输入');
    expect(container.querySelector('textarea')?.value).toBe(question);
    await click('发送');
    expect(container.textContent).toContain('车间B损失量待核实');
    await ask('那下一步怎么办？');
    expect(container.textContent).toContain('按班次核对电力');
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toMatchObject({ analysisId: 'analysis-1', history: [question] });
  });

  it('规则处置状态变化后仍可看报告，证据变化后要求重新诊断', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(modelDiagnosed()).mockResolvedValueOnce(aiVersion())
      .mockResolvedValueOnce(modelDiagnosed('analysis-2')).mockResolvedValueOnce(aiVersion('analysis-2'));
    vi.stubGlobal('fetch', fetch);
    const context = versionedFixture();
    await render(context); await click('开始智能分析');
    await render({ ...context, issues: context.issues.map((issue) => ({ ...issue, status: '已完成' })) });
    expect(findButton('查看完整报告')).toBeEnabled();
    await render({ ...context, issues: context.issues.map((issue) => ({ ...issue, evidence: '修改后的事实' })) });
    expect(findButton('查看完整报告')).toBeDisabled();
    expect(container).toHaveTextContent('当前期间的分析依据已更新。重新分析后可继续提问或导出报告。');
    await click('重新分析');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(findButton('查看完整报告')).toBeEnabled();
  });

  it('运行台账自动解析期间可写问题，完成后才随消息发送', async () => {
    const service = new BalanceAiService();
    const context = versionedFixture();
    context.facts!.objects = [{ id: 'unit-a', name: '装配车间', kind: '一级用能单元', parent: '测试企业', evidence: [], gaps: [], consumption: [] }];
    let finishUpload!: (value: Response) => void;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body));
      if (url.endsWith('/diagnose')) return Response.json({ analysis: service.diagnose({ ...input.snapshot, attachmentIds: [] }) });
      if (url.endsWith('/diagnosis-version')) return Response.json(service.readDiagnosis(input.analysisId));
      if (url.endsWith('/operating-log-attachments')) return new Promise<Response>(resolve => {
        finishUpload = resolve;
      });
      return Response.json({ answer: '请核对停机时段用电。' });
    });
    try {
      vi.stubGlobal('fetch', fetch);
      await render(context);
      await click('开始智能分析');
      const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
      expect(input.accept).toBe('.pdf,.png,.jpg,.jpeg,.xlsx');
      Object.defineProperty(input, 'files', { value: [new File(['trial'], '运行台账.xlsx')] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await vi.waitFor(() => expect(finishUpload).toBeTypeOf('function'));
      });
      await setDraft('请核查停机时段用电。');
      expect(findButton('发送')).toBeDisabled();
      expect(container.querySelector('[aria-label="待发送附件"]')).toHaveTextContent('上传并解析中');
      const upload = fetch.mock.calls.find(([url]) => url.endsWith('/operating-log-attachments'))!;
      const { analysisId } = JSON.parse(String(upload[1].body));
      await act(async () => finishUpload(Response.json({ attachment: { id: 'book', fileName: '运行台账.xlsx', size: 5,
        status: 'received', analysisId, operatingLog: { object: '装配车间', period: '2026-06', rowCount: 1, stoppedPoweredRows: 1, excerpts: [] } } })));
      expect(container.querySelector('[aria-label="待发送附件"]')).toHaveTextContent('解析完成 · 待发送');
      expect(fetch.mock.calls.some(([url]) => url.endsWith('/answer'))).toBe(false);
      await click('发送');
      const answer = fetch.mock.calls.find(([url]) => url.endsWith('/answer'))!;
      expect(JSON.parse(String(answer[1].body))).toMatchObject({
        question: '请核查停机时段用电。', attachmentIds: ['book'],
        supplement: { objectId: 'unit-a', eventPeriod: '2026-06', source: '运行台账.xlsx' },
      });
    } finally {
      service.close();
    }
  });

  it('发送附件回执，并把文件关联到本轮消息', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(diagnosed())
      .mockResolvedValueOnce(Response.json({ attachment: { id: 'file-1', fileName: '现场记录.pdf', size: 3, status: 'received' } }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ answer: '已接收现场记录。' }));
    vi.stubGlobal('fetch', fetch);
    await render(); await click('开始智能分析');
    const fileInput = container.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(fileInput, 'files', { value: [new File(['pdf'], '现场记录.pdf', { type: 'application/pdf' })] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    });
    expect(container.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('已接收');
    await click('发送');
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({ analysisId: 'analysis-1', attachmentIds: ['file-1'] });
    expect(container.querySelector('[role="log"]')?.textContent).toContain('现场记录.pdf');
  });
});
describe('原型对象与材料校验', () => {
  it('设备只取直接关联计量记录，父子对象不累加；缺报与零、年度补录分开', () => {
    const original = records.listV11EnergyRecords();
    const device = records.listV11KeyDevices(2026)[0];
    const record = original.find((item) => item.energyRole === '能源消费')!;
    vi.spyOn(records, 'listV11EnergyRecords').mockReturnValue([
      { ...record, energyRecordId: 'parent', scopeType: 'energyUnit', energyUnitId: device.energyUnitId, monthlyAmounts: Array(12).fill(999) },
      { ...record, energyRecordId: 'device', scopeType: 'device', scopeId: device.deviceId, energyUnitId: device.energyUnitId, monthlyAmounts: Array(12).fill(0), monthlyReportedMonths: Array(12).fill(true) },
    ]);
    const objects = buildBalanceAiObjects(2026, 'month', 6);
    const selected = objects.find((item) => item.id === device.deviceId)!;
    expect(selected.evidence).toHaveLength(1);
    expect(selected.evidence[0].value).toMatch(/^0 /);
    expect(selected.evidence[0].note).toContain('记录 device');
    expect(objects.find((item) => item.id === device.energyUnitId)!.evidence).toHaveLength(1);
    expect(objects.some((item) => item.kind === '二级用能单元')).toBe(true);
    vi.spyOn(records, 'listV11EnergyRecords').mockReturnValue([{ ...record, entryMode: 'annual', annualAmount: 200, scopeType: 'device', scopeId: device.deviceId, monthlyAmounts: [] }]);
    expect(buildBalanceAiObjects(2026, 'month', 6).find((item) => item.id === device.deviceId)!.evidence[0].value).toBe('未填报');
    expect(buildBalanceAiObjects(2026, 'year', 6).find((item) => item.id === device.deviceId)!.evidence[0].note).toContain('年度补录');
  });

  it('拒绝不一致对象或期间材料，不静默更换任务范围', () => {
    expect(validateBalanceSupplement({ finding: '能流', objectId: 'other', period: '2026年6月', relation: 'unavailable', text: '', source: '', provider: '', confirmation: '待核实' }, 'enterprise', '2026年6月')).toContain('不一致');
  });
});

