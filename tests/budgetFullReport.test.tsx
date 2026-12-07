import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { renderToStaticMarkup } from 'react-dom/server';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { diagnoseBudget, calculateBudgetScenario } from '../server/balance-ai/budgetDiagnosis';
import { generateBudgetReportNarrative } from '../server/balance-ai/budgetReport';
import { budgetInsightContext, validateBudgetInsight } from '../server/balance-ai/budgetInsights';
import type { DeepSeekAgent } from '../server/balance-ai/deepseek';
import { createBalanceDiagnosisDocx } from '../src/modules/energy-efficiency/balanceDiagnosisWord';
import { budgetReportTitle, buildBudgetReportAnalysis } from '../src/modules/energy-efficiency/budgetReportAnalysis';
import { BudgetDiagnosisReport } from '../src/pages/newPrototype/BudgetDiagnosisReport';
import { buildBudgetInput } from '../src/pages/newPrototype/budgetAiSnapshot';
import { exportTree } from '../src/pages/newPrototype/BalanceReportPage';
import { createBudgetReportHtml } from '../src/pages/newPrototype/budgetReportHtml';
import { BudgetAssistantResult, BudgetQuickQuestions } from '../src/pages/newPrototype/BudgetAssistantResult';
import { BalanceChatTurn } from '../src/pages/newPrototype/BalanceChatTurn';

vi.mock('../src/pages/newPrototype/balanceReportPage.css?raw', async () => {
  const { readFile } = await import('node:fs/promises');
  return { default: await readFile('src/pages/newPrototype/balanceReportPage.css', 'utf8') };
});

const date = '2026-11-24T09:00:00+08:00';
const baseline = { kind: 'baseline', pending: false } as const;
const input = (kind: 'energy' | 'carbon') => buildBudgetInput(kind, 2026, '全企业', null, new Date(date), true);

const stage31Samples = process.env.BUDGET_STAGE31_SAMPLE_DIR;
const stage32Samples = process.env.BUDGET_STAGE32_SAMPLE_DIR;
const finalSamples = process.env.BUDGET_FINAL_OUTPUT;
const sampleSource = finalSamples ?? stage32Samples ?? stage31Samples ?? process.env.BUDGET_STAGE3_SAMPLE_DIR;
if (sampleSource) {
  const directory = sampleSource;
  it.each(['energy', 'carbon'] as const)('渲染真实模型页面数据样本 %s', async (kind) => {
    const source = !finalSamples && !stage31Samples && !stage32Samples && kind === 'carbon' ? process.env.BUDGET_STAGE3_CARBON_SAMPLE_DIR ?? directory : directory;
    const scene = kind === 'energy' ? 'B02' : 'B07';
    const name = finalSamples || stage32Samples ? scene + '-replay.json' : stage31Samples ? scene + '-1.json' : 'page-' + kind + '-1.json';
    const raw = await readFile(resolve(source, name), 'utf8');
    const result = JSON.parse(raw);
    const { diagnosis, analysisId, snapshotId, revision } = result.final;
    const workspace = { busy: false, selected: result.context.kind, dirty: {}, drafts: {} } as const;
    const title = budgetReportTitle(kind);
    const generatedAt = result.calls.at(-1)?.startedAt ?? new Date().toISOString();
    const drawer = renderToStaticMarkup(<main>
      <h1>AI能碳预算助手</h1>
      <BudgetAssistantResult diagnosis={diagnosis} units={result.snapshot.units} analysisId={analysisId}
        opening={result.opening.answer ? { status: 'completed', ...result.opening } : { status: 'failed', error: result.opening.error }}
        configured locked workspace={workspace} onWorkspace={() => {}} onScenarios={() => {}} onRetry={() => {}} onQuestion={() => {}} />
      <BudgetQuickQuestions diagnosis={diagnosis} workspace={workspace} disabled onQuestion={() => {}} />
      <BalanceChatTurn message={{ text: result.question, answer: result.followup.answer ?? result.followup.fallback, mode: result.followup.mode ?? 'local',
        attachments: [], sources: result.followup.sources }} historical={false} assistantName="AI能碳预算助手" attachmentSize={String} />
    </main>);
    const renderReport = (narrative?: typeof result.report, supplementLabel = stage31Samples ? '候选核查建议' : 'AI 补充分析') => new DOMParser().parseFromString(renderToStaticMarkup(
      <BudgetDiagnosisReport title={title} organization="某制造企业"
        generatedAt={generatedAt} diagnosis={diagnosis} revision={revision} diagnosisId={analysisId} snapshotId={snapshotId}
        scenarioContext={result.context} narrative={narrative} supplementLabel={supplementLabel} />,
    ), 'text/html').querySelector('article')!;
    const report = renderReport(result.report);
    expect(report.querySelectorAll('section')).toHaveLength(7);
    expect(report.textContent).toContain(analysisId);
    for (const paragraphs of Object.values(result.report) as string[][]) {
      for (const paragraph of paragraphs) expect(report.textContent).toContain(paragraph);
    }
    if (stage31Samples || stage32Samples) {
      const word = await JSZip.loadAsync(await bytes(await createBalanceDiagnosisDocx(report)));
      const xml = await word.file('word/document.xml')!.async('string');
      expect(xml).toContain(analysisId);
      for (const paragraphs of Object.values(result.report) as string[][]) {
        for (const paragraph of paragraphs) expect(xml).toContain(paragraph);
      }
      const tree = exportTree(report);
      expect(JSON.stringify(tree)).toContain(analysisId);
      for (const paragraphs of Object.values(result.report) as string[][]) {
        for (const paragraph of paragraphs) expect(JSON.stringify(tree)).toContain(paragraph);
      }
    }
    const drawerText = new DOMParser().parseFromString(drawer, 'text/html').body.textContent;
    expect(drawerText).toContain(result.question);
    expect(drawerText).toContain(result.opening.answer ?? 'AI 解读暂未完成');
    const sampleDir = finalSamples ? resolve(finalSamples) : resolve(directory, stage32Samples ? 'samples' : '../samples');
    await mkdir(sampleDir, { recursive: true });
    await writeFile(resolve(sampleDir, kind + '-report.html'), createBudgetReportHtml(report, title), 'utf8');
    if (finalSamples) {
      await writeFile(resolve(sampleDir, kind + '-report.docx'), Buffer.from(await bytes(await createBalanceDiagnosisDocx(report))));
      await writePdf(report, title, resolve(sampleDir, kind + '-report.pdf'));
    }
    if (stage32Samples) {
      const pure = renderReport();
      const staged = renderReport(result.B, '候选核查建议');
      for (const article of [pure, staged]) expect(article.textContent).toContain(analysisId);
      await writeFile(resolve(sampleDir, kind + '-A-program.html'), createBudgetReportHtml(pure, title), 'utf8');
      await writeFile(resolve(sampleDir, kind + '-B-selection.html'), createBudgetReportHtml(staged, title), 'utf8');
    }
    await writeFile(resolve(sampleDir, kind + '-drawer.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
      + '<title>能碳预算助手抽屉与追问内容样本</title><style>body{font:15px/1.6 system-ui;max-width:850px;margin:24px auto;padding:0 16px}svg{width:24px;height:24px}svg[role=img]{width:100%;height:auto}dd{margin-bottom:10px}</style>'
      + drawer + '</html>', 'utf8');
  }, 55_000);
}

function bytes(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe('完整能碳预算诊断报告', () => {
  it('按当前折标范围说明用能余量，并区分产量及强度的同期影响', () => {
    const report = buildBudgetReportAnalysis(diagnoseBudget(input('energy')), baseline);
    expect(report.gap).toBeCloseTo(-33769.72, 2);
    expect(report.currentRate).toBeCloseTo(59.31, 2);
    expect(report.conditional).toBe(false);
    expect(report.breakEven).toBeCloseTo(220.66, 1);
    expect(report.months.reduce((sum, month) => sum + (month.reference ?? 0), 0)).toBeCloseTo(49073.68, 2);
    expect(report.narrative.execution.join('')).toContain('强度变化对应');
  });

  it('碳预算范围未明时不判超额，固定分摊不参加敏感性变化', () => {
    const report = buildBudgetReportAnalysis(diagnoseBudget(input('carbon')), baseline);
    expect(report.recordedOver).toBeNull();
    expect(report.gap).toBeNull();
    expect(report.currentRate).toBeNull();
    expect(report.sensitivity.every(row => row.gap === null)).toBe(true);
    expect(report.fixedRemaining).toBeCloseTo((175.6 + 183.12) / 6, 4);
    expect(report.sensitivity[2].yearEnd - report.base!).toBeCloseTo((report.review.remaining! - report.fixedRemaining) / 10, 5);
    expect(report.breakEven).toBeNull();
    expect(report.months.every((month) => month.reference === null)).toBe(true);
  });

  it('按实际活动量排序碳源，保留正式差额为空并区分分摊和同比', () => {
    const current = input('carbon');
    const diagnosis = diagnoseBudget(current);
    const context = budgetInsightContext(diagnosis, baseline);
    expect(diagnosis.budget.gap).toBeNull();
    expect(context.facts.CARBON_TREND).toContain('+3.2%');
    expect(context.facts.CARBON_ALLOCATION).toContain('358.72 tCO₂e');
    expect(context.facts.CARBON_SOURCES).toContain('原煤 184,008.33 tCO₂e');
    expect(context.facts.CARBON_TARGET_RATIO).toContain('338.7%');
    const proposal = { evidenceIds: ['CARBON_LIMIT', 'CARBON_DIFF'], analysis: '覆盖估算就是实际排放，目前已发生超排，应按估算差额下达年内减排措施。' };
    expect(() => validateBudgetInsight(proposal, context.tasks.control!, context, diagnosis, baseline)).toThrow();
    if (current.kind !== 'carbon' || !current.monthly?.activitySources?.length) throw new Error('缺少碳源样本');
    current.monthly.activitySources[0].actual[0] = 0;
    expect(diagnoseBudget(current).carbonMonthly?.activities).toBeUndefined();
  });

  it('累计低于目标而全年预计超出时，根据同口径剩余需求分配参考额度', () => {
    const energy = input('energy');
    if (energy.kind !== 'energy') throw new Error('expected energy');
    energy.target = { value: 80000, version: 4 };
    energy.excluded = [];
    const report = buildBudgetReportAnalysis(diagnoseBudget(energy), baseline);
    expect(report.recordedOver).toBeNull();
    expect(report.gap).toBeCloseTo(6830.28, 2);
    expect(report.months.reduce((sum, month) => sum + month.reference!, 0)).toBeCloseTo(80000 - report.used!, 8);
    expect(report.narrative.control[0]).toContain('剩余月份减少');
  });

  it('实绩缺失或零目标时隐藏无法支持的执行比例及比较', () => {
    const energy = input('energy');
    if (energy.kind !== 'energy') throw new Error('expected energy');
    energy.actual[3] = null;
    const missing = buildBudgetReportAnalysis(diagnoseBudget(energy), baseline);
    expect(missing.conditional).toBe(true);
    expect(missing.currentRate).toBeNull();
    expect(missing.gap).toBeNull();
    expect(missing.sensitivity).toEqual([]);
    expect(missing.narrative.control[0]).toContain('暂无法形成分月管控额度');
    energy.target = { value: 0, version: 2 };
    const zero = buildBudgetReportAnalysis(diagnoseBudget(energy), baseline);
    expect(zero.currentRate).toBeNull();
    expect(zero.gap).toBeNull();
  });

  it('使用所选措施结果，基准敏感性保持可复算', () => {
    const diagnosis = diagnoseBudget(input('energy'));
    const scenario = calculateBudgetScenario(diagnosis, 'savings', [100, 200], '分月措施已测算');
    diagnosis.scenarios = [scenario];
    const report = buildBudgetReportAnalysis(diagnosis, { kind: 'savings', pending: false });
    expect(report.yearEnd).toBeCloseTo(86530.28, 2);
    expect(report.sensitivity[1].yearEnd).toBeCloseTo(86830.28, 2);
    expect(report.months.map((month) => month.forecast)).toEqual(scenario.months.map((month) => month.forecast));
    expect(report.narrative.strategy[1]).toContain('300 tce');
  });

  it('AI 正文只采纳可追溯到本轮数据的段落', async () => {
    const writeReport = vi.fn().mockResolvedValue(JSON.stringify({
      execution: 'carbon-sources',
      forecast: '当前增加30%即可满足{{E1.target}}。',
      control: 'demand-check',
      strategy: 'carbon-signoff',
    }));
    const narrative = await generateBudgetReportNarrative(diagnoseBudget(input('carbon')), baseline, { writeReport } as unknown as DeepSeekAgent);
    expect(narrative.execution?.[0]).toContain('逐项对照目标范围');
    expect(narrative.strategy).toHaveLength(1);
    expect(narrative.forecast).toBeUndefined();
    expect(narrative.control).toBeUndefined();
  });

  it.each(['energy', 'carbon'] as const)('从同一份 %s 报告生成 HTML 与 Word', async (kind) => {
    const title = budgetReportTitle(kind);
    const diagnosis = diagnoseBudget(input(kind));
    if (kind === 'energy') diagnosis.scenarios = [calculateBudgetScenario(diagnosis, 'savings', [100, 200], '分月措施已测算')];
    const markup = renderToStaticMarkup(<BudgetDiagnosisReport title={title} organization="某制造企业"
      generatedAt={date} diagnosis={diagnosis} />);
    const element = new DOMParser().parseFromString(markup, 'text/html').querySelector('article')!;
    const html = createBudgetReportHtml(element, title);
    const docx = await bytes(await createBalanceDiagnosisDocx(element));
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const anchors = [...element.querySelectorAll('section')];
    expect(anchors.map((section) => section.id)).toEqual(['overview', 'execution', 'forecast', 'control', 'strategy', 'actions']);
    expect(html).not.toContain('href="#sources"');
    expect(xml).not.toContain('数据与分析依据');
    const execution = element.querySelector('#execution')?.textContent;
    expect(execution).toContain(kind === 'energy' ? '月度能源消费折标台账' : diagnosis.carbonMonthly!.source);
    if (kind === 'carbon') {
      expect(execution).toContain('过程及逸散排放年度量与月度分摊');
      expect([...element.querySelectorAll('a[href="#execution"]')].some((link) => link.textContent?.includes('企业排放源覆盖待确认'))).toBe(true);
    } else {
      expect(element.querySelector('#forecast')?.textContent).toContain('分月措施已测算');
      expect(xml).toContain('分月措施已测算');
    }
    for (const section of anchors) {
      expect(html).toContain('href="#' + section.id + '"');
      expect(xml).toContain(section.querySelector('h2')?.lastChild?.textContent);
    }
    expect(html).toContain('data:image/webp;base64,');
    expect(element.textContent).not.toContain('RDF');
    expect(xml).not.toContain('RDF');
    expect(xml.replaceAll('\u00a0',' ')).toContain(kind === 'energy' ? '86,830.28 tce' : '321,802.14 tCO₂e');
    expect(await zip.file('word/styles.xml')!.async('string')).toContain('Microsoft YaHei');

    const exportPath = process.env.BUDGET_REPORT_QA_OUTPUT;
    if (exportPath) {
      await mkdir(exportPath, { recursive: true });
      await writeFile(resolve(exportPath, title + '.html'), html, 'utf8');
      await writeFile(resolve(exportPath, title + '.docx'), Buffer.from(docx));
      await writePdf(element, title, resolve(exportPath, title + '.pdf'));
    }
  }, 55_000);
});

async function writePdf(element: Element, title: string, outputPath: string) {
  // The PDF service resolves its assets from a native Node file URL.
  const temporary = await mkdtemp(resolve(tmpdir(), 'budget-report-export-'));
  const tree = resolve(temporary, 'report.json');
  try {
    await writeFile(tree, JSON.stringify(exportTree(element)), 'utf8');
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { readFile, writeFile } from 'node:fs/promises';
      import { makeBalanceReportPdf } from './server/balance-ai/reportPdf.ts';
      const [title, input, output] = process.argv.slice(1);
      await writeFile(output, await makeBalanceReportPdf(title, JSON.parse(await readFile(input, 'utf8'))));
    `, title, tree, outputPath], { timeout: 47_000, windowsHide: true });
  } finally {
    await rm(tree, { force: true });
    await rmdir(temporary).catch(() => undefined);
  }
}
