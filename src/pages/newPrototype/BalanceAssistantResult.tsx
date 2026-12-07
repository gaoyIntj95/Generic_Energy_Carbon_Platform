import { balanceNarrative } from '../../modules/energy-efficiency/balanceNarrative';
import { ThemeDrawer } from './BalanceThemeContent';
import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';
import { ReportBars, FindingTrend } from './BalanceDiagnosisReport';
import { lazy, Suspense, useState } from 'react';
import type { BalanceDiagnosis, BalanceFacts, BalanceHighlight } from '../../modules/energy-efficiency/balanceAiContract';
import { balanceFindingQuestion, balanceOpportunityQuestion } from '../../modules/energy-efficiency/balanceAiContract';
import { balanceResultFocus, displayMetric } from './balanceResultFocus';
import { AssistantJudgmentPanel, AssistantOpening, type AssistantOpeningState } from './AssistantOpening';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { BalanceAiText } from './BalanceAiText';
import styles from './BalanceAiAssistant.module.css';

const DecompositionChart = lazy(() => import('./BalanceAiDecompositionChart'));

const readingNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function BalanceReview({ review }: { review: NonNullable<BalanceDiagnosis['review']> }) {
  return <section className={styles.efficiencyChart} aria-label="本轮可核对的台账">
    <h4 className={styles.reviewTitle}>本轮可核对的台账</h4>
    {review.readings && <>
      <p className={styles.balanceCaption}>{review.readings.object} · {review.readings.basis
        ?? (review.readings.rows.some((row) => row.basis) ? '年度用量台账' : '已记录的月度用量')}</p>
      <ul className={styles.reviewReadings}>
        {review.readings.rows.map((row) => <li key={`${row.energy}-${row.unit}`}>
          <span>{row.month === undefined ? row.energy : `${row.month} 月${row.energy}`}</span>
          {row.basis && !review.readings?.basis && <small>{row.basis}</small>}
          <strong>{readingNumber.format(row.amount)} {row.unit}</strong>
          {row.previous !== undefined && row.month !== undefined && <small>{row.month - 1} 月记录 {readingNumber.format(row.previous)} {row.unit}</small>}
        </li>)}
      </ul>
    </>}
    {review.checks.length > 0 && <p className={styles.reviewCoverage}>{review.checks.join('，')}。</p>}
    {review.gaps.length > 0 && <div className={styles.reviewGaps}>
      <strong>还可以补充核对</strong>
      <ul>{review.gaps.map((gap) => <li key={gap.label}><b>{gap.label}。</b>{gap.action}</li>)}</ul>
    </div>}
  </section>;
}

function findingTask(item: BalanceHighlight) {
  if (item.reportFindings?.[0]?.category === 'benchmark') return { icon:'target',type:'能效对标',label:'核对对标依据',question:'核对本指标的目标及适用期间。' } as const;
  if (item.objectId === 'enterprise' || item.object === '全企业') {
    return { icon: 'energy', type: '分配核查', label: '核对能源分配记录', question: '请按能源品种核对分配差额、计量边界与外供记录，并列出需要补充核实的原始记录。' } as const;
  }
  if (item.decomposition || item.reportFindings?.some((finding) => finding.decomposition)) {
    return { icon: 'factory', type: '能效核查', label: '对比相近业务量月份', question: '请比较历史相近业务量月份的能耗，并说明可比性限制。' } as const;
  }
  if (item.reportFindings?.some((finding) => finding.kind === 'annual-efficiency')) {
    return { icon: 'factory', type: '能效核查', label: '核对年度能效依据', question: '请核对年度能效偏差的依据，说明需要补充哪些记录。' } as const;
  }
  if (item.reportFindings?.some((finding) => finding.trend)) {
    return { icon: 'chart', type: '消费波动', label: '分析消费波动', question: '请核对本期能源消费与历史可比记录的差异，说明数据能支持的判断以及还需要哪些负荷或计量记录。' } as const;
  }
  return { icon: 'target', type: '待核查', label: '核查异常依据', question: '请核对这项异常的数据和规则依据，并说明哪些原因还需要现场记录验证。' } as const;
}

export function BalanceQuickQuestions({ diagnosis, facts, period, disabled, onQuestion }: {
  diagnosis: BalanceDiagnosis; facts?: BalanceFacts; period: string; disabled: boolean; onQuestion: (question: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { primary, data } = balanceResultFocus(diagnosis, facts);
  const analysis = diagnosis.analysis;
  const theme = analysis?.themes.find(item => item.id === analysis.primaryThemeId);
  if (analysis && theme) {
    const opportunity = analysis.optimizationOpportunities?.[0];
    const opportunityTheme = analysis.themes.find(item => item.id === opportunity?.themeId);
    const finding = diagnosis.highlights.find(item => item.objectId !== (opportunityTheme ?? theme).objectId && item.objectId !== 'enterprise');
    const allocation = analysis.themes.find(item => item.kind === 'allocation' && item.opportunity);
    const themeQuestion = theme.kind === 'benchmark' ? `${theme.metric}离目标差多少？` : `${theme.metric}为什么变化？`;
    const prompts = [opportunity && opportunityTheme ? {
      label: `${opportunityTheme.object}先查什么？`, question: balanceOpportunityQuestion(opportunity),
    } : { label: themeQuestion, question: `${period}，${theme.object}：${themeQuestion}` }];
    if (finding) {
      const detail = finding.reportFindings?.find(item => item.title === finding.issue);
      prompts.push({ label: `${finding.object}的${finding.issue}怎么查？`,
        question: detail ? balanceFindingQuestion(finding.object, detail) : `${period}，${finding.object}：${finding.issue}，建议先核对哪些记录？` });
    }
    if (allocation) prompts.push({ label: `${allocation.metric}分配差额怎么查？`,
      question: `${period}，全企业${allocation.metric}分配差额是多少，建议先核对哪些记录？` });
    if (prompts.length < 3) prompts.push({ label: '还缺哪些现场记录？',
      question: `${period}，${(opportunityTheme ?? theme).object}：还缺哪些现场记录才能评估优化措施？` });
    return <div className={styles.efficiencyQuickQuestions}>{prompts.map(({ label, question }) => <button key={question} disabled={disabled}
      type="button" onClick={() => onQuestion(question)}>{label}</button>)}</div>;
  }
  const subject = primary?.object ?? diagnosis.review?.readings?.object;
  if (!subject) return null;
  const scenarioQuestion = primary?.reportFindings?.[0]?.category;
  const questions = primary ? [
    ...(scenarioQuestion === 'benchmark' ? [['目标是否适用？','请核对触发指标和目标的适用期间及单位。']]
      : scenarioQuestion === 'consumption' ? [['与均值和上月各差多少？','请分别说明与有效月均值和上月比较的结果及基期。']]
      : scenarioQuestion === 'allocation' ? [['哪些去向还需核对？','请核对企业分配差额方向和外供记录。']] : []),
    ['哪些原因有依据？', '哪些可能原因已有数据支持，哪些仍需验证？'],
    ...(diagnosis.observations ?? []).filter(item => item.finding.category === 'allocation' || item.objectId !== primary?.objectId).slice(0,2)
      .map(item => [item.object + '的' + item.finding.title + '如何核查？', '请分析' + item.object + '的' + item.finding.title + '，说明观察依据和核查方法。']),
    ...(data ? [['哪些能源品种变化最大？', '请分能源品种对比这两个月的用量与折标变化，说明哪些增减能解释综合能耗净变化。']] : []),
    ['需要补充什么资料？', '要验证当前原因假设，还需要补充哪些记录？'],
  ] : [
    ['本轮有哪些可核对的数据？', '请列出当前对象在本轮已记录的能源用量，并说明对应月份和单位。'],
    ['哪些分析还缺数据？', '请说明当前对象有哪些分析依据不足，以及要核对哪些记录。'],
  ];
  return <div className={styles.efficiencyQuickQuestions} aria-label={`${subject}的后续问题`}>
    {(expanded ? questions : questions.slice(0, 3)).map(([label, question]) => <button key={label} type="button" disabled={disabled}
      onClick={() => onQuestion(`${period}，${subject}：${question}`)}>{label}</button>)}
    {questions.length > 3 && <button type="button" aria-label={expanded ? '收起问题' : '更多问题'} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '•••'}</button>}
  </div>;
}

export function BalanceAssistantResult({ diagnosis, facts, period, version, analysisState, cutoff, opening, modelConfigured, disabled, onRetry, onQuestion, onInvestigate }: {
  diagnosis: BalanceDiagnosis; facts?: BalanceFacts; period: string; version?: DiagnosisVersion; analysisState?:string; cutoff?:string; opening?: AssistantOpeningState;
  modelConfigured: boolean; disabled: boolean; onRetry: () => void; onQuestion: (question: string) => void;
  onInvestigate?: (themeId?: string) => Promise<{ status: string; message: string }>;
}) {
  const { primary, data, title, metrics, explanation, productBased, annualPeriod, others } = balanceResultFocus(diagnosis, facts);
  const ai=balanceNarrative(version);
  const annualComparison = diagnosis.findingCount === undefined ? diagnosis.annualComparison : undefined;
  const decomposition = annualComparison?.decomposition ?? data;
  const findings = primary ? [primary, ...others] : others;
  const comparison = data && facts?.period.grain === 'month' ? `${facts.period.year} 年 ${data.baseMonth} 月至 ${data.month} 月` : period;
  const leadFinding = diagnosis.findingCount !== undefined ? primary?.reportFindings?.[0] : primary?.reportFindings?.find((finding) => finding.decomposition) ?? primary?.reportFindings?.[0];
  const openingFallback = leadFinding?.judgement ?? primary?.conclusion ?? diagnosis.summary;
  const question = (item: BalanceHighlight, text: string) => onQuestion(`${period}，${item.object}：${text}`);
  const contributionNote = decomposition && decomposition.scale < 0 && decomposition.intensity > 0 && decomposition.net > 0
    ? '强度变化带来的增耗超过规模下降带来的降耗。具体运行原因待核实。'
    : '两项贡献反映同一对象的用能变化。现场原因需结合运行记录核实。';
  const metricIcons = leadFinding?.category === 'consumption' ? ['energy', 'layers', 'chart'] as const : ['factory', 'layers', 'energy'] as const;
  const pathSteps = [['核查资料','records'],['核查方法','method'],['结果处理','branches']].map(([title,field])=>({
    title,detail:ai('action',leadFinding?.findingId,field)
  })).filter(step=>step.detail);
  const steps = pathSteps.length ? pathSteps : [
    { title: '核对' + (primary?.object ?? '') + '数据', detail: leadFinding?.businessSource || leadFinding?.action },
    { title: '排查异常原因', detail: leadFinding?.hypothesis || leadFinding?.verification },
    { title: '评估优化措施', detail: leadFinding?.opportunity?.measure },
  ].filter(step => step.detail);
  if (diagnosis.analysis) return <ThemeDrawer diagnosis={diagnosis} modelConfigured={modelConfigured} version={version} cutoff={cutoff} disabled={disabled} onQuestion={onQuestion} onInvestigate={onInvestigate}/>;
  return <section className={styles.balanceResult} aria-label="当前分析结果">
    {analysisState && !['AI 研判部分采用', '含 AI 研判'].includes(analysisState) && <p role="status" className={styles.autoStatus}>{analysisState}</p>}
    <div className={styles.efficiencyConclusion}>
      <span className={styles.efficiencyLeadIcon}><BalanceDrawerIcon name="idea" /></span>
      <div>
        <div className={styles.balanceResultCaption}><span>核心结论</span><span>{primary?.object || '全企业'} · {comparison}</span></div>
        <h3 className={styles.balanceHeadline}>{title}</h3>
        {ai('enterprise','enterprise') && <p><BalanceAiText text={ai('enterprise','enterprise')} /></p>}
        {explanation && <p className={styles.balanceLead}>{explanation}</p>}
      </div>
    </div>
    {annualComparison && <p className={styles.balanceCaption}>{annualComparison.object} · {annualPeriod}</p>}
    {metrics.length > 0 && <dl className={styles.efficiencyMetrics} data-category={leadFinding?.category}>{metrics.map((item, index) => <div key={item.label} data-metric={index}>
      <dt><span className={styles.efficiencyMetricIcon}><BalanceDrawerIcon name={metricIcons[index]} /></span>{item.label}</dt>
      <dd data-direction={item.unit === '%' && item.value ? item.value > 0 ? 'up' : 'down' : undefined}>
        {displayMetric(item.value, item.unit)}{item.unit === '%' && !!item.value && <span aria-hidden="true" className={styles.efficiencyDirection} />}
      </dd>

    </div>)}</dl>}
    {decomposition ? <figure className={`${styles.balanceChart} ${styles.efficiencyChart}`}>
      <figcaption><b><BalanceDrawerIcon name="chart" /> 综合能耗变化分解</b><span>{annualComparison ? `${annualComparison.object} · ${annualPeriod}` : `${primary?.object} · ${data?.baseMonth} 月至 ${data?.month} 月`} · tce</span></figcaption>
      <div className={styles.efficiencyChartLayout}>
        <Suspense fallback={<p role="status">正在加载变化分解图…</p>}><DecompositionChart data={decomposition} productBased={productBased} /></Suspense>
        <div className={styles.efficiencyChartNote}>
          <strong><BalanceDrawerIcon name="chat" /> 分析结论</strong>
          <small><BalanceAiText text={ai('chart',leadFinding?.findingId)} fallback={contributionNote} /></small>
        </div>
      </div>
    </figure> : leadFinding?.trend || leadFinding?.bars ? <section className={styles.efficiencyChart}>
      <div className={styles.efficiencyChartLayout}>
        {leadFinding.trend ? <FindingTrend finding={leadFinding} siblings={primary?.reportFindings ?? []} year={facts?.period.year} />
          : <ReportBars {...leadFinding.bars!} />}
        <aside className={styles.efficiencyChartNote}><strong>分析结论</strong>
          <p><BalanceAiText text={ai('chart',leadFinding.findingId)} fallback={leadFinding.analysis?.at(-1) || leadFinding.facts[0] || leadFinding.judgement} /></p><small>{leadFinding.limitation}</small></aside>
      </div></section>
      : diagnosis.findingCount === undefined && facts?.period.grain === 'year' && <section className={styles.efficiencyChart}>
      <h4 className={styles.reviewTitle}>综合能耗变化分解</h4>
      <p className={styles.reviewCoverage}>暂无法比较本年与上年同期。请核对同一用能单元同期的用能、运营数据及折标口径。</p>
    </section>}
    {findings.length > 0 && <section className={styles.efficiencyFindings} aria-label="待核查问题"><h4><BalanceDrawerIcon name="target" /> 重点问题与处理建议 {diagnosis.findingCount !== undefined && <small>{findings.length} 个对象 · {diagnosis.findingCount} 项发现</small>}</h4>
      {findings.map((item) => {
        const task = findingTask(item);
        const finding = item.reportFindings?.[0];
        return <article className={styles.efficiencyFinding} key={item.objectId || `${item.object}-${item.issue}`}>
          <span className={styles.efficiencyFindingIcon} data-kind={task.icon}><BalanceDrawerIcon name={task.icon} /></span>
          <div className={styles.efficiencyFindingContent}>
            <div>
              <h5><span className={styles.efficiencyProblemType} data-kind={task.icon}>{task.type}</span>{item.object} · {item.issue}</h5>
              <p>{finding?.facts[0] || item.ruleEvidence || item.action}</p>
              {ai('object',item.objectId) && <p><BalanceAiText text={ai('object',item.objectId)} /></p>}
              {item.reportFindings?.slice(1).map(f=><p key={f.findingId ?? f.title}>{f.title} · {f.judgement}</p>)}
            </div>
            <p className={styles.efficiencyFindingHint}><b>建议核查</b> {finding?.action || item.action}</p>
            <details className={styles.efficiencyFollowUp}>
              <summary>查看核查要点</summary>
              <dl>
                {item.reportFindings?.filter(f=>f.findingId).map(f=>{
                  const detail=[ai('finding',f.findingId),...['records','method','branches','completion'].map(field=>ai('action',f.findingId,field))].filter(Boolean);
                  return detail.length ? <div key={f.findingId}><dt>{f.title}</dt><dd><BalanceAiText text={detail.join(' ')} /></dd></div> : null;
                })}
                {finding?.hypothesis && <div><dt>可能原因</dt><dd>{finding.hypothesis}</dd></div>}
                {finding?.verification && <div><dt>怎么验证</dt><dd>{finding.verification}</dd></div>}
                {item.ruleEvidence && item.ruleEvidence !== item.summary && <div><dt>判断依据</dt><dd>{item.ruleEvidence}</dd></div>}
              </dl>
            </details>
          </div>
            <button className={styles.efficiencyTask} type="button" disabled={disabled}
              onClick={() => question(item, task.question)}>{task.label}</button>
        </article>;
      })}
    </section>}
    {steps.length > 0 && <section className={styles.efficiencyActions}>
      <h4><BalanceDrawerIcon name="tasks" /> 下一步行动建议</h4>
      <ol>{steps.map((step, index) => <li key={step.title}>
        <span className={styles.efficiencyStepNumber}>{index + 1}</span>
        <div><strong>{step.title}</strong><p>{pathSteps.length ? <BalanceAiText text={step.detail} /> : step.detail}</p></div>
      </li>)}</ol>
    </section>}
    {!analysisState && <AssistantJudgmentPanel description="分析能效提升空间，辅助能源平衡与运行优化" openLabel="深度研判"
      onOpen={!opening && modelConfigured && !disabled ? onRetry : undefined}>
      {opening && <>
        {cutoff && <small>取数时间 {cutoff}</small>}
        <div className={styles.efficiencyOpeningBody}>
          <AssistantOpening opening={opening} configured={modelConfigured} disabled={disabled} onRetry={onRetry} fallback={openingFallback} />
        </div>
      </>}
    </AssistantJudgmentPanel>}
  </section>;
}
