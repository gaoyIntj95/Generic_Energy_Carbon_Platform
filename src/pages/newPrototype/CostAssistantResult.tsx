import { lazy, Suspense } from 'react';
import type { CostDiagnosis } from '../../modules/energy-efficiency/costAiContract';
import { costOpportunities, costOverallJudgement, costPeriodState, costStrategyQuestion } from '../../modules/energy-efficiency/costOptimization';
import type { AssistantOpeningState } from './AssistantOpening';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import styles from './BalanceAiAssistant.module.css';
import judgmentStyles from './BudgetAssistantResult.module.css';

const CostAiCharts = lazy(() => import('./CostAiCharts'));
const amount = (value: number | null, signed = false) => value === null ? '—' : value.toLocaleString('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: signed ? 'exceptZero' : 'auto',
});

export function CostQuickQuestions({ diagnosis, period, disabled, onQuestion }: {
  diagnosis: CostDiagnosis; period: string; disabled: boolean; onQuestion: (question: string) => void;
}) {
  const opportunities = costOpportunities(diagnosis);
  const focus = opportunities[0];
  const driver = diagnosis.rows.find(row => row.change != null && row.change !== 0);
  const questions = [
    driver ? [driver.name + '费用' + (driver.change! < 0 ? '下降' : '上升') + '的主要原因是什么？', '请区分用量和平均综合成本的影响。']
      : ['费用比较还缺什么？', '请核对两期费用和用量的可比条件。'],
    focus ? ['如何核查' + focus.title + '空间？', focus.verification] : ['下一步先核查什么？', '请指出优先补齐的证据。'],
    !diagnosis.reportEvidence?.production?.comparable ? ['还需补充哪些生产数据？', '请说明判断生产关联需要哪些产量、产品和用量证据。']
      : diagnosis.allocationImpact.length ? ['哪些归集关系需核对？', '请定位影响单元成本分摊的记录。'] : ['怎样验证优化收益？', '请说明基线、可调整参数和计费条件。'],
  ];
  return <div className={styles.efficiencyQuickQuestions} aria-label="成本后续问题">{questions.map(([label, question]) => <button key={label} type="button" disabled={disabled} onClick={() => onQuestion(`${period}，${label}${question}`)}>{label}</button>)}</div>;
}

function costJudgmentAnswer(answer: string) {
  const heading = /^(?:\*\*)?(优先判断|先做什么|怎么决定)(?:\*\*)?([：:])(?:\*\*)?[ \t]*/u;
  const paragraphs = answer.trim().split(/\r?\n(?:[ \t]*\r?\n)+|\r?\n(?=\s*(?:\*\*)?(?:优先判断|先做什么|怎么决定))/u);
  return paragraphs.map((part, index) => {
    const text = part.trim();
    const label = heading.exec(text);
    return <p key={index} className={`${styles.balanceLead} ${styles.costJudgmentParagraph}`} data-indent>
      {label ? <><strong>{label[1]}{label[2]}</strong>{text.slice(label[0].length)}</> : text}
    </p>;
  });
}

export function CostAssistantResult({ diagnosis, period, scope, opening, configured, disabled, onJudge, onQuestion }: {
  diagnosis: CostDiagnosis; period: string; scope: string; opening?: AssistantOpeningState; configured: boolean;
  disabled: boolean; onJudge: () => void; onQuestion: (question: string) => void;
}) {
  const { future, open } = costPeriodState(diagnosis);
  const opportunities = costOpportunities(diagnosis);
  const hasUnverifiedDirections = opportunities.some((item) => item.status === '待验证方向');
  const overall = costOverallJudgement(diagnosis, opportunities);
  const answer = opening?.mode === 'deepseek' ? opening.answer : undefined;
  const scopeName = diagnosis.analysisContext?.scope ?? scope;
  return <section className={styles.balanceResult} aria-label="当前分析结果">
    <section className={styles.costOverview} aria-label="费用概览">
      <h3 className={styles.balanceHeadline}>{overall.title}</h3>
      {overall.summary && <p>{overall.summary}</p>}
      {overall.warning && <p className={styles.costImportantNote}>{overall.warning}</p>}
      <dl className={`${styles.efficiencyMetrics} ${styles.costResultMetrics}`}>
        <div><span className={styles.efficiencyMetricIcon}><BalanceDrawerIcon name="cost" /></span><dt>{future || open ? '已录入费用' : diagnosis.rows.some((row) => row.current.cost === null) ? '已填报成本' : '本期用能成本'}</dt><dd>{amount(diagnosis.currentTotal)}<small> 万元</small></dd></div>
        <div><span className={styles.efficiencyMetricIcon}><BalanceDrawerIcon name="chart" /></span><dt>{diagnosis.baseline && /月/.test(diagnosis.baseline) ? '费用环比变化' : '费用较基期变化'}</dt><dd data-direction={diagnosis.change !== null && diagnosis.change > 0 ? 'up' : diagnosis.change !== null && diagnosis.change < 0 ? 'down' : undefined}>{diagnosis.rate === null ? '—' : amount(diagnosis.rate, true) + '%'}{diagnosis.rate !== null && diagnosis.rate !== 0 && <span className={styles.efficiencyDirection} aria-hidden="true" />}</dd><small>{diagnosis.change === null ? '暂无可比整体费用' : `${diagnosis.change < 0 ? '减少' : '增加'} ${amount(Math.abs(diagnosis.change))} 万元`}</small></div>
        <div><span className={styles.efficiencyMetricIcon}><BalanceDrawerIcon name="target" /></span><dt>{hasUnverifiedDirections ? '待验证优化方向' : '重点优化方向'}</dt><dd className={styles.costFocusValue}>{opportunities.length ? [...new Set(opportunities.map((item) => item.energy))].join(' · ') : '待核实'}</dd><small>{opportunities.length ? [...new Set(opportunities.map((item) => item.direction))].join(' / ') : '补齐分析条件后研判'}</small></div>
      </dl>
    </section>
    <section className={styles.costAnalysisContainer} aria-label="用能成本变化分析"><div className={styles.costSectionHeader}><h4><BalanceDrawerIcon name="chart" /> 用能成本变化分析</h4><span>{diagnosis.baseline ? `${diagnosis.baseline} 至 ${period}` : period}</span></div>
    <Suspense fallback={<p role="status">正在加载成本分解图…</p>}><CostAiCharts diagnosis={diagnosis} /></Suspense></section>
    <div className={styles.costSectionHeader}><h4><BalanceDrawerIcon name="target" /> 降本机会与优化策略</h4></div>
    <section className={styles.costOpportunityList} aria-label="降本机会与优化策略">
      {opportunities.length ? opportunities.map((item) => <article className={styles.costOpportunity} key={`${item.energy}-${item.title}`}>
        <div className={styles.costOpportunityMain}>
          <div className={styles.costOpportunityTitle}>
            <span className={styles.costOpportunityIcon}><BalanceDrawerIcon name={item.energy === '电力' ? 'energy' : 'fuel'} /></span>
            <span><b data-priority={item.status === '待验证方向' ? undefined : item.priority}>{item.status === '待验证方向' ? '待验证' : item.priority}</b><strong>{item.title}</strong></span>
          </div>
          <p><b>本期{item.energy}费用变化：</b>{amount(item.change, true)} 万元</p>
          <p><b>机会识别：</b>{item.evidence}</p>
          <p><b>推荐策略：</b>{item.measure}</p>
        </div>
        <div className={styles.costOpportunityBenefit}><span>潜在降本收益</span><strong>待评估</strong><small>需补充{item.requirements}</small></div>
        <button type="button" className={styles.efficiencyTask} disabled={disabled}
          onClick={() => onQuestion(costStrategyQuestion(item, diagnosis, period, scopeName))}>{item.action}</button>
      </article>) : <p className={styles.costChartNote}>本轮暂无可验证的优化方向。可先核对两期费用、用量和产量记录。</p>}
    </section>
    <section className={`${judgmentStyles.result} ${judgmentStyles.scenarioPanel}`} aria-label="AI智能研判">
      <header className={judgmentStyles.investigationHeader}>
        <BalanceDrawerIcon name="assistant" /><strong>AI智能研判</strong>
        <small>{configured ? '分析用能成本变化，识别降本机会与优化策略' : 'AI 研判暂不可用'}</small>
        <button type="button" disabled={disabled || !configured} onClick={onJudge}>深度研判</button>
      </header>
      {opening && <div className={styles.efficiencyOpeningBody}>
        {answer && costJudgmentAnswer(answer)}
        {opening?.status === 'loading' && <p role="status">正在生成 AI 研判…</p>}
        {opening?.status === 'failed' && <p role="alert">本次 AI 研判未完成，可再次点击「深度研判」。</p>}
      </div>}
    </section>
  </section>;
}
