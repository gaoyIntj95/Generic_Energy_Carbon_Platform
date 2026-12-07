import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BalanceDiagnosisReport, balanceReportNavigation, type BalanceReportProps } from './BalanceDiagnosisReport';
import { CostStrategyReport, costReportNavigation, type CostStrategyReportProps } from './CostStrategyReport';
import { BudgetDiagnosisReport, type BudgetReportProps } from './BudgetDiagnosisReport';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import type { CostFullReport } from '../../modules/energy-efficiency/costReportAnalysis';
import { budgetReportNavigation, type BudgetReportNarrative } from '../../modules/energy-efficiency/budgetReportAnalysis';
import './balanceReportPage.css';

type ExportFormat = 'pdf' | 'docx';

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const exportAttributes = new Set(['class', 'style', 'viewbox', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'points', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'text-anchor', 'data-unsigned', 'data-report-prose']);

// The export tests use the same PDF serialization as the report page.
// eslint-disable-next-line react-refresh/only-export-components
export function exportTree(node: Node): unknown {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element) || node.hasAttribute('data-cost-screen-only')) return null;
  return {
    tag: node.hasAttribute('data-cost-legend') ? 'span' : node.localName,
    attributes: Object.fromEntries([...node.attributes].filter(({ name }) => exportAttributes.has(name.toLowerCase())).map(({ name, value }) => [name, value])),
    children: [...node.childNodes].map(exportTree).filter((child) => child !== null),
  };
}

type ReportPageProps = (BalanceReportProps & { kind?: 'balance' } | CostStrategyReportProps & { kind: 'cost' }
  | BudgetReportProps & { kind: 'budget'; companion?: BudgetReportProps & { analysisId?: string }; period: string; analysisId?: string; onNarrative?: (value: Partial<BudgetReportNarrative>) => void }) & { onClose: () => void };

export function BalanceReportPage({ onClose, ...report }: ReportPageProps) {
  const scroll = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const task = useRef<AbortController | null>(null);
  const prefix = `balance-report-${useId().replace(/[^\w-]/g, '')}-`;
  const [active, setActive] = useState('overview');
  const [pending, setPending] = useState<ExportFormat>();
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const analysisId = report.kind === 'cost' ? report.analysisId : undefined;
  const [costResult, setCostResult] = useState<{ report?: CostFullReport; error?: string }>();
  const [budgetResult, setBudgetResult] = useState<{ narrative: Partial<BudgetReportNarrative>; companion?: Partial<BudgetReportNarrative>; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const budgetId = report.kind === 'budget' ? report.analysisId : undefined;
  const rememberNarrative = useEffectEvent((value: Partial<BudgetReportNarrative>) => { if (report.kind === 'budget') report.onNarrative?.(value); });
  const scenario = report.kind === 'budget' ? report.scenarioContext?.kind ?? 'baseline' : undefined;
  const completedScenarios = report.kind === 'budget' ? report.diagnosis.scenarios.map((item) => item.kind).join(',') : '';
  const companion = report.kind === 'budget' ? report.companion : undefined;
  const companionId = companion?.analysisId;
  const companionKind = companion?.scenarioContext?.kind ?? 'baseline';
  const companionScenarios = companion?.diagnosis.scenarios.map(item => item.kind).join(',') ?? '';
  const loading = Boolean((analysisId && !costResult) || ((budgetId || companionId) && !budgetResult));
  const links = report.kind === 'budget' ? companion ? [...budgetReportNavigation.map(link => ({ ...link, label: '用能 · ' + link.label })), ...budgetReportNavigation.map(link => ({ ...link, id: 'carbon-' + link.id, label: '碳排放 · ' + link.label }))] : budgetReportNavigation
    : report.kind === 'cost' ? costReportNavigation : balanceReportNavigation(report.diagnosis, report.facts);

  useEffect(() => {
    if (!budgetId && !companionId) return;
    let active = true;
    function read(id: string | undefined, kind: string | undefined, completed: string) {
      return id ? requestAssistant<{ narrative: Partial<BudgetReportNarrative> }>('budget-report', {
        analysisId: id, kind, completed: completed ? completed.split(',') : [],
      }).then(response => response.narrative ?? {}) : Promise.resolve(undefined);
    }
    void Promise.all([read(budgetId, scenario, completedScenarios), read(companionId, companionKind, companionScenarios)])
      .then(([main, other]) => {
        if (!active) return;
        setBudgetResult({ narrative: main ?? {}, companion: other });
        if (main) rememberNarrative(main);
      })
      .catch(() => { if (active) setBudgetResult({ narrative: {}, error: '预算报告定稿读取失败，请重试。' }); });
    return () => { active = false; };
  }, [budgetId, scenario, completedScenarios, companionId, companionKind, companionScenarios, attempt]);

  useEffect(() => {
    if (!analysisId) return;
    let active = true;
    void requestAssistant<{ report?: CostFullReport }>('cost-report', { analysisId }, 50_000).then((response) => {
      if (!response.report?.analysis || !response.report.narrative) throw new Error('服务未返回完整报告。');
      if (active) setCostResult(response);
    }).catch((error: unknown) => {
      if (active) setCostResult({ error: error instanceof Error ? error.message : '报告生成失败。' });
    });
    return () => { active = false; };
  }, [analysisId, attempt]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    returnButton.current?.focus();
    return () => {
      task.current?.abort();
      previousFocus?.focus();
    };
  }, []);

  function openSection(id: string, chapterId = id) {
    const target = document.getElementById(prefix + id);
    if (!target || !scroll.current) return;
    setActive(chapterId);
    if ((report.kind === 'cost' || report.kind === 'budget') && id === 'overview') scroll.current.scrollTop = 0;
    else scroll.current.scrollTop += target.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top - 14;
    target.focus({ preventScroll: true });
  }

  function followScroll() {
    const viewport = scroll.current;
    if (!viewport) return;
    if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2) {
      setActive(links.at(-1)?.id ?? 'actions');
      return;
    }
    const top = viewport.getBoundingClientRect().top + 28;
    let visible = 'overview';
    let nearest = -Infinity;
    for (const link of links) {
      const section = document.getElementById(prefix + link.id);
      const position = section?.getBoundingClientRect().top;
      if (position !== undefined && position <= top && position >= nearest) {
        visible = link.id;
        nearest = position;
      }
    }
    setActive(visible);
  }

  async function exportReport(format: ExportFormat) {
    const article = paper.current?.querySelector('article.balance-diagnosis-report');
    if (!article || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setPending(format);
    setNotice(undefined);
    try {
      let blob: Blob;
      if (format === 'docx') {
        const { createBalanceDiagnosisDocx } = await import('../../modules/energy-efficiency/balanceDiagnosisWord');
        blob = await createBalanceDiagnosisDocx(article);
      } else {
        const response = await fetch('/api/balance-ai/report-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: report.title, report: exportTree(article) }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { message?: string };
          throw new Error(body.message || 'PDF 生成失败，请重试。');
        }
        if (!response.headers.get('content-type')?.startsWith('application/pdf')) throw new Error('当前服务未提供 PDF 导出。');
        blob = await response.blob();
      }
      if (controller.signal.aborted) return;
      saveFile(blob, `${report.period.replace(/[\\/:*?"<>|]/g, '-')}_${report.title}.${format}`);
      setNotice({ error: false, text: '报告已下载。' });
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ error: true, text: error instanceof Error ? error.message : '报告生成失败，请重试。' });
    } finally {
      task.current = null;
      if (!controller.signal.aborted) setPending(undefined);
    }
  }

  return createPortal(<div className={'balance-report-page' + (report.kind === 'cost' ? ' cost-report-page'
    : report.kind === 'budget' ? ' budget-report-page' : '')} role="dialog" aria-modal="true" aria-label={report.title} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key !== 'Tab') return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')].filter((node) => !node.hidden);
    if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
  }}>
    <header className="topbar">
      <div className="top-left">
        <button ref={returnButton} type="button" className="btn" aria-label={report.kind === 'budget' ? '关闭分析报告' : undefined}
          onClick={onClose}><span aria-hidden="true">‹</span><span>返回</span></button>
        <span className="top-title">{report.kind === 'budget' ? 'AI能碳预算助手 / 完整诊断报告' : report.kind === 'cost' ? 'AI 用能成本优化助手 / 完整诊断报告' : 'AI能效优化助手 / 综合能效分析'}</span>
      </div>
      <div className="toolbar">
        <button type="button" className="btn" disabled={!!pending || loading || !!costResult?.error || !!budgetResult?.error} onClick={() => void exportReport('pdf')}><BalanceDrawerIcon name="report" />{pending === 'pdf' ? '生成 PDF 中…' : '导出 PDF'}</button>
        <button type="button" className="btn" disabled={!!pending || loading || !!costResult?.error || !!budgetResult?.error} onClick={() => void exportReport('docx')}><BalanceDrawerIcon name="report" />{pending === 'docx' ? '生成 Word 中…' : '导出 Word'}</button>
      </div>
    </header>
    <div className="workspace">
      <aside className="sidebar" aria-label="报告目录">
        <h3><BalanceDrawerIcon name="tasks" />报告目录</h3>
        <nav className="side-nav" aria-label="报告章节">
          {links.map((link) => <a key={link.id} href={`#${prefix + link.id}`} aria-current={active === link.id ? 'location' : undefined}
            className={`nav-link${link.sub ? ' sub' : ''}`} onClick={(event) => { event.preventDefault(); openSection(link.id); }}>
            {link.number && <span className="num">{link.number}</span>}{link.label}
          </a>)}
        </nav>
        {report.kind !== 'budget' && <div className="sidebar-foot">报告类型 · {report.period.includes('年度') ? '年度' : '月度'}{report.kind === 'cost' ? '成本分析' : '综合能效分析'}<br />业务审核 · 待核实</div>}
      </aside>
      <div className="main" ref={scroll} onScroll={followScroll}>
        {loading && <p role="status" className="cost-report-loading">正在生成完整报告…</p>}
        {costResult?.error && <p role="status" className="cost-report-loading">当前展示本轮基础诊断。重新获取定稿后可导出。{costResult.error}
          <button type="button" className="btn" onClick={() => { setCostResult(undefined); setAttempt((value) => value + 1); }}>重新获取</button></p>}
        {budgetResult?.error && <p role="alert" className="cost-report-loading">{budgetResult.error}
          <button type="button" className="btn" onClick={() => { setBudgetResult(undefined); setAttempt(value => value + 1); }}>重试读取</button></p>}
        {!loading && <div ref={paper}>
          {report.kind === 'budget' && companion ? <article className="balance-diagnosis-report budget-diagnosis-report" data-word-page-numbers="" data-word-compact="" data-word-formal="">
            <BudgetDiagnosisReport {...report} title="用能预算分析" narrative={budgetResult?.narrative ?? report.narrative} idPrefix={prefix} onJump={openSection} />
            <BudgetDiagnosisReport {...companion} narrative={budgetResult?.companion} idPrefix={prefix + 'carbon-'} onJump={id => openSection('carbon-' + id)} />
          </article> : report.kind === 'budget' ? <BudgetDiagnosisReport {...report} narrative={budgetResult?.narrative ?? report.narrative} idPrefix={prefix} onJump={openSection} />
            : report.kind === 'cost' ? <CostStrategyReport {...report} fullReport={costResult?.report ?? report.fullReport} idPrefix={prefix} onJump={(id) => openSection(id, id.startsWith('strategy-') ? 'actions' : id)} />
            : <BalanceDiagnosisReport {...report} idPrefix={prefix} onJump={openSection} />}
        </div>}
      </div>
    </div>
    {notice && <p role={notice.error ? 'alert' : 'status'} className="report-notice">{notice.text}</p>}
  </div>, document.body);
}
