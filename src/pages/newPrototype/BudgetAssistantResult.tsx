import { AssistantJudgmentPanel } from './AssistantOpening';
import { BudgetScenarioComparison } from './BudgetScenarioComparison';
import { carbonScenarioLimitation } from '../../modules/energy-efficiency/unifiedBudget';
import unified from './UnifiedBudgetOverview.module.css';
import { useId, useRef, useState, type ClipboardEvent, type FormEvent, type ReactNode } from 'react';
import { changePercent, budgetAmount, budgetConversationScope, budgetForecastEvidence, budgetPercent, budgetSigned, type BudgetDiagnosis, type BudgetInput, type BudgetScenario } from '../../modules/energy-efficiency/budgetAnalysis';
import { budgetQuestionPrefix, budgetPageFindings, reviewAnnualBudget } from '../../modules/energy-efficiency/budgetReview';
import { budgetConversationInput, budgetScenarioSuggestions } from '../../modules/energy-efficiency/budgetConversation';
import { requestAssistant } from '../../modules/energy-efficiency/assistantRequest';
import { type AssistantOpeningState } from './AssistantOpening';
import { BudgetJudgment } from './BudgetJudgment';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import { AnnualForecastInterval } from './AnnualForecastInterval';
import { BudgetMonthlyTrend } from './BudgetMonthlyTrend';
import BudgetAiChart from './BudgetAiChart';
import styles from './BalanceAiAssistant.module.css';
import ui from './BudgetAssistantResult.module.css';

type ScenarioKind = 'baseline' | BudgetScenario['kind'];

export interface BudgetScenarioWorkspace {
  busy: boolean;
  companionScenarioKey?: string;
  selected: ScenarioKind;
  editing?: BudgetScenario['kind'];
  openEditor?: boolean;
  scenarioExpanded?: boolean;
  judgmentExpanded?: boolean;
  dirty: Partial<Record<BudgetScenario['kind'], boolean>>;
  drafts: Partial<Record<BudgetScenario['kind'], Record<string, string>>>;
}

type BudgetResultProps = {
  moduleSelector?: ReactNode;
  companion?: BudgetDiagnosis;
  companionAnalysisId?: string;
  onCompanionScenarios?: (items: BudgetScenario[]) => void;
  unified?: boolean;
  diagnosis: BudgetDiagnosis; units: BudgetInput[]; analysisId: string; onScenarios: (items: BudgetScenario[]) => void;
  workspace: BudgetScenarioWorkspace; onWorkspace: (patch: Partial<BudgetScenarioWorkspace>) => void;
  opening?: AssistantOpeningState; configured: boolean; locked: boolean; onRetry: () => void; onQuestion: (question: string) => void;
};

const displayAmount = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function BudgetQuickQuestions({ diagnosis, disabled, onQuestion }: {
  diagnosis: BudgetDiagnosis; disabled: boolean; onQuestion: (question: string) => void;
}) {
  const { budget } = diagnosis;
  const carbon = diagnosis.kind === 'carbon';
  const review = reviewAnnualBudget(diagnosis, { kind: 'baseline', pending: false });
  const questions = budget.complete ? [['全年实绩复盘', '全年实绩对下一年度编制有什么参考？'], ['数据来自哪里？', '本轮年度数据来自哪里，核对时需要哪些依据？']] : [
    (review.gap === null || review.notice) && ['缺哪些依据？', '当前还缺哪些预算判断依据？'],
    (review.estimatedDifference ?? review.gap ?? 0) > 0 && ['如何管控剩余预算？', '如何倒推剩余月份的管控要求？'],
    review.large && ['余量形成原因？', '为什么预算余量这么大？'],
    budget.forecast !== null && ['预测依据可靠吗？', '本轮基准预测使用哪些历史数据和假设？有哪些限制？'],
    budget.periodVariance !== null && ['哪些月份有偏差？', '同期预算偏差集中在哪些月份？'],
    !carbon && budget.forecast !== null && diagnosis.scenarioUnit && ['增产影响？', '剩余月份增产会怎样影响全年用能？'],
    carbon && ['降碳措施依据？', '评估绿电或降碳措施需要哪些依据？'],
    budget.target !== null && budget.target > 0 && ['是否调整预算？', carbon ? '是否需要调整年度碳排放预算？' : '是否需要调整年度用能预算？'],
    ['目标能否达成？', '年度目标能否达成？'],
  ];
  return <div className={`${styles.efficiencyQuickQuestions} ${ui.quickQuestions}`} aria-label="继续分析的问题">
    {questions.filter((item): item is string[] => Array.isArray(item)).slice(0, 2).map(([label, question]) => <button key={question} type="button"
      title={question} disabled={disabled} onClick={() => onQuestion(budgetQuestionPrefix(diagnosis) + question)}>{label}</button>)}
  </div>;
}

function Metric({ label, value, unit, note, state, tone, icon, children }: {
  label: string; value: number | null; unit: string; note?: string; state?: string; tone?: string; children?: ReactNode;
  icon: Parameters<typeof BalanceDrawerIcon>[0]['name'];
}) {
  return <div className={ui.metric} data-tone={tone}>
    <dt><BalanceDrawerIcon name={icon} />{label}</dt>
    <dd>{value === null ? <span className={ui.metricState}>{state}</span> : <>{displayAmount(value)} <small>{unit}</small></>}</dd>
    {note && <small className={ui.metricNote}>{note}</small>}{children}
  </div>;
}

function SectionTitle({ id, icon, children }: {
  id: string; icon: Parameters<typeof BalanceDrawerIcon>[0]['name']; children: ReactNode;
}) {
  return <h4 id={id}><BalanceDrawerIcon name={icon} />{children}</h4>;
}

function BudgetProgress({ diagnosis, review }: { diagnosis: BudgetDiagnosis; review: ReturnType<typeof reviewAnnualBudget> }) {
  const { budget } = diagnosis;
  const { remaining, forecast, rate } = review;
  const target = budget.target;
  const actual = budget.used;
  const canDisplay = !diagnosis.carbonMonthly && rate !== null && forecast !== null && target !== null && target > 0
    && actual !== null && remaining !== null && budget.firstMissingMonth === null;
  const parts = canDisplay ? [
    { title: '累计实际', value: actual, color: 'actual' },
    { title: '剩余月份预测', value: remaining, color: 'forecast' },
    ...(forecast <= target ? [{ title: '预计年末余量', value: target - forecast, color: 'balance' }] : []),
  ] : [];
  const scale = Math.max(target ?? 0, forecast ?? 0, 1);
  if (diagnosis.carbonMonthly) return <section className={ui.progress} aria-label="预算差额研判">
    <p className={ui.inputHint}>受限研判 · 按已覆盖来源估算</p>
    {forecast !== null && <BudgetAiChart target={target} yearEnd={forecast} unit={budget.unit} yearEndLabel="全年覆盖估算" />}
    {review.estimatedDifference !== null && <p className={ui.inputHint}>与年度预算目标差额：{budgetSigned(review.estimatedDifference)} {budget.unit}</p>}
    <p className={ui.inputHint}>估算范围与预算口径尚待核对，差额不作为正式超额认定依据。可继续分析数据差异、核查口径并提出管理建议。</p>
  </section>;
  return <section className={ui.progress} aria-label="预算执行进度">
    {canDisplay && <figure className={ui.progressFigure}>
      <figcaption><strong>{budgetPercent(rate)}</strong><span>{review.scenario ? '当前方案预计执行率' : '预计年度预算执行率'}</span></figcaption>
      <div className={ui.progressTrack} aria-hidden="true">
        {parts.map(part => <span key={part.color} data-part={part.color} style={{ width: part.value / scale * 100 + '%' }} />)}
        {forecast > target && <i style={{ left: target / scale * 100 + '%', right: 0 }} />}
      </div>
      <dl className={ui.progressLegend}>{parts.map(part => <div key={part.color} data-part={part.color}>
        <dt>{part.title}</dt><dd>{displayAmount(part.value)} {budget.unit} · {budgetPercent(part.value / target * 100)}</dd>
      </div>)}</dl>
      {forecast > target && <p className={ui.inputHint}>标线为年度预算，预计超出 {displayAmount(forecast - target)} {budget.unit}。</p>}
      {budget.conditional && <p className={ui.inputHint}>按当前折标统计范围计算，统计口径待核对。</p>}
    </figure>}
    {!canDisplay && <p className={ui.inputHint}>{diagnosis.carbonMonthly ? '当前按已覆盖来源估算，正式执行率待核对。'
      : budget.complete ? '年度已结束，全年实际及预算差额见上方。' : '具备可比累计量、有效预算和全年预测后，可查看预算执行进度。'}</p>}

  </section>;
}

export function BudgetAssistantResult({ moduleSelector, companion, companionAnalysisId, onCompanionScenarios, unified: isUnified, diagnosis, units, analysisId, workspace, onWorkspace, onScenarios, opening, configured, locked, onRetry, onQuestion }: BudgetResultProps) {
  const { budget } = diagnosis;
  const carbon = diagnosis.kind === 'carbon';
  const carbonEstimate = diagnosis.carbonMonthly;
  const evidence = budgetForecastEvidence(diagnosis);
  const scenarioId = useId();
  const expanded = workspace.scenarioExpanded ?? Boolean(workspace.openEditor);
  const { selected, busy } = workspace;
  const trial = reviewAnnualBudget(diagnosis, { kind: selected, pending: false });
  const review = reviewAnnualBudget(diagnosis, { kind: 'baseline', pending: false });
  const { title, notice, gap, forecast, large, actualOver } = review;
  const shownGap = review.estimatedDifference ?? gap;
  const gapTone = carbonEstimate ? 'limited' : shownGap === null ? undefined : shownGap > 0 ? 'over' : 'good';
  const ask = (text: string) => onQuestion(budgetQuestionPrefix(diagnosis) + text);
  const hasTarget = budget.target !== null && budget.target > 0;
  const targetState = budget.target === 0 ? '零预算待核实' : budget.target === null ? '预算待配置' : '';
  const forecastState = budget.complete ? '年度已结算' : '预测依据不足';
  const gapLabel = carbonEstimate ? '全年覆盖估算与目标差额'
    : budget.complete ? gap !== null && gap > 0 ? '实际超预算量' : '实际预算余量'
    : gap !== null && gap > 0 ? '预计超预算量' : '预计预算余量';
  const { risks, actions } = budgetPageFindings(diagnosis, units);
  const renderRisk = (risk: typeof risks[number]) => <article key={risk.id ?? risk.title} className={ui.risk} data-type={risk.type}>
    <BalanceDrawerIcon name={risk.type === '重点研判' ? 'target' : risk.type === '分析限制' ? 'search' : 'layers'} />
    <div className={ui.riskHeading}><h5>{risk.title}</h5><span>{risk.type}</span>
      <button type="button" disabled={locked || busy} aria-label={risk.title + '，追问'} onClick={() => ask(risk.prompt ?? '请说明「' + risk.title + '」的依据、影响和核查方法。')}>追问</button>
    </div>
    <p>{risk.detail}</p>
  </article>;
  return <section className={ui.result} aria-label="当前分析结果">
    {!moduleSelector && !isUnified && <><section className={ui.overview} aria-label="综合研判">
      <div className={ui.hero} data-tone={gapTone}>
        <span className={ui.heroIcon}><BalanceDrawerIcon name={shownGap !== null && shownGap > 0 ? "alert" : shownGap === null ? "search" : "shield"} /></span>
        <div><span className={ui.heroCaption}>{budget.complete ? '全年已结算' : '年度预算研判'}</span><h3>{title.split(/(\d+(?:\.\d+)?%)/).map((part, index) => part.endsWith('%') ? <em key={index}>{part}</em> : part)}</h3>
          {actualOver > 0 && <p>{budget.conditional && '按当前折标口径，'}已记录实绩{budget.firstMissingMonth !== null && '至少'}超过年度目标 {budgetAmount(actualOver)} {budget.unit}。</p>}
          {large && !notice && <p>结合剩余月份排产计划，核查预算编制采用的产量和单位能耗。</p>}</div>
      </div>
      {(notice || (budget.monthlyTargetState !== 'missing' && review.periodNotice)) && <aside className={ui.notice} aria-label="数据核验提醒"><BalanceDrawerIcon name="alert" />
        <p>{[notice, budget.monthlyTargetState !== 'missing' && review.periodNotice].filter(Boolean).join(' ')}{budget.conditional && forecast !== null && ' 当前预测及预算差额为有条件测算结果。'}</p></aside>}
      <dl className={ui.metrics}>
        <Metric label="年度预算" value={budget.target} unit={budget.unit} icon="layers" state={targetState}
          note={budget.target === 0 ? targetState : diagnosis.targetVersion !== null ? '目标版本 v' + diagnosis.targetVersion : undefined} />
        <Metric label={carbonEstimate ? '累计排放估算' : budget.complete ? '全年实际' : budget.firstMissingMonth !== null ? '缺口前连续累计' : '累计实际'} value={budget.used} unit={budget.unit} icon="database" state="待补实绩"
          note={budget.used !== null ? diagnosis.cutoff : undefined} />
        <Metric label={carbonEstimate ? '全年覆盖估算' : '全年预计'} value={forecast} unit={budget.unit} icon="chart" state={forecastState} note={forecast !== null ? (carbonEstimate ? '按已覆盖来源估算' : '按本轮基准预测') : undefined} />
        <Metric label={gapLabel} value={carbonEstimate ? shownGap : shownGap === null ? null : Math.abs(shownGap)} unit={budget.unit} icon="shield"
          state={targetState || forecastState} tone={gapTone}
          note={review.estimatedDifference !== null ? review.estimatedDifference === 0 ? '按已覆盖来源持平' : (review.estimatedDifference > 0 ? '高于' : '低于') + '年度预算 · 按已覆盖来源'
            : undefined} />
      </dl>
    </section>

    <div className={ui.analysisGrid}>
      <section className={ui.panel} aria-labelledby="budget-trend-title">
        <SectionTitle id="budget-trend-title" icon="chart">分月{carbon ? '排放' : '用能'}预测</SectionTitle>
        <BudgetMonthlyTrend diagnosis={diagnosis} />
      </section>
      <section className={ui.panel} aria-labelledby="budget-control-title">
        <SectionTitle id="budget-control-title" icon="target">{carbonEstimate ? '预算差额研判' : '预算执行研判'}</SectionTitle>
        <BudgetProgress diagnosis={diagnosis} review={review} />
        {evidence?.interval && hasTarget && !carbonEstimate && !budget.conditional &&
          <AnnualForecastInterval interval={evidence.interval} target={budget.target!} />}
      </section>
    </div>
    <div className={`${ui.analysisGrid} ${ui.findingsGrid}`}>
      <section className={ui.panel} aria-labelledby="budget-risks-title">
          <SectionTitle id="budget-risks-title" icon="alert">关键发现</SectionTitle>
          {risks.length ? <div className={ui.riskGrid}>{risks.map(renderRisk)}</div> : <p className={ui.empty}>本轮可核实范围内未发现需优先处理的风险。</p>}
        </section>
        <section className={ui.panel} aria-labelledby="budget-actions-title">
          <SectionTitle id="budget-actions-title" icon="tasks">下一步行动</SectionTitle>
          {actions.length === 0 && <p className={ui.empty}>本轮未发现需要单独跟进的事项。</p>}
          <ol className={ui.actions}>{actions.map((item, index) => <li key={item.title}>
            <span aria-hidden="true">{index + 1}</span><div><h5>{item.title}</h5><p>{item.detail}</p></div>
          </li>)}</ol>
        </section>
    </div>
    </>}
    {!isUnified && <AssistantJudgmentPanel expanded={Boolean(workspace.judgmentExpanded)} openLabel="深度研判"
      description="分析预算差额及核查方向" onToggle={() => {
        onWorkspace({ judgmentExpanded: !workspace.judgmentExpanded, scenarioExpanded: false });
        if (!workspace.judgmentExpanded && !opening && !isUnified) onRetry();
      }}>
        {moduleSelector}
        <BudgetJudgment diagnosis={diagnosis} opening={opening} configured={configured} disabled={locked || busy} onRetry={onRetry}
          onScenario={kind => {
            onWorkspace({ judgmentExpanded: false, scenarioExpanded: true, editing: kind,
              selected: diagnosis.scenarios.some(scenario => scenario.kind === kind) ? kind : 'baseline' });
            requestAnimationFrame(() => document.getElementById(scenarioId)?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus());
          }} />
    </AssistantJudgmentPanel>}
    <section className={ui.scenarioPanel} aria-labelledby="budget-scenario-title">
      <button id="budget-scenario-title" type="button" className={ui.scenarioToggle} aria-expanded={expanded}
        aria-controls={scenarioId} onClick={() => onWorkspace({ scenarioExpanded: !expanded, judgmentExpanded: false })}>
        <BalanceDrawerIcon name="assistant" /><strong>{isUnified ? '智能情景模拟与影响评估' : '情景分析'}</strong>
        <small>评估经营变化对年度预算的影响</small><span>{expanded ? '收起试算' : '开展试算'}</span>
      </button>
      <div id={scenarioId} hidden={!expanded}>
        {moduleSelector}
        <BudgetScenarios companionAnalysisId={companionAnalysisId} onCompanionScenarios={onCompanionScenarios} companion={companion} unified={isUnified} diagnosis={diagnosis} analysisId={analysisId} workspace={workspace} locked={locked}
          review={trial} onWorkspace={onWorkspace} onScenarios={onScenarios} />
      </div>
    </section>
  </section>;
}

function BudgetMonthlyInputs({ months, label, values, disabled, onEdit }: {
  months: number[]; label: string; values: Record<string, string>; disabled: boolean;
  onEdit: (values: Record<string, string>) => void;
}) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const hintId = useId();
  const monthlyValues = months.map(month => values['month-' + month] ?? '');
  const sharedValue = monthlyValues.every(value => value === monthlyValues[0]) ? monthlyValues[0] : undefined;
  function validValue(value: string) {
    return /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)
      && Number.isFinite(Number(value));
  }
  function fillRemainingMonths(value: string) {
    onEdit(Object.fromEntries(months.map(month => ['month-' + month, value])));
    setError('');
    setNotice('');
  }
  function paste(event: ClipboardEvent<HTMLInputElement>, index: number) {
    if (disabled) return;
    event.preventDefault();
    setNotice('');
    const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const rows = text.split('\n').map(row => row.trim());
    if (text.includes('\t') || rows.some(row => !validValue(row))) {
      setError('请只粘贴一列大于或等于 0 的数字，不含空行、表头、月份或单位。');
      return;
    }
    if (rows.length > months.length - index) {
      setError(`从 ${months[index]} 月起只剩 ${months.length - index} 个月，请减少粘贴行数。`);
      return;
    }
    onEdit(Object.fromEntries(rows.map((value, offset) => ['month-' + months[index + offset], value])));
    setError('');
    setNotice(`已从 ${months[index]} 月起填入 ${rows.length} 个月，可逐月修改。`);
  }
  const table = <div className={ui.monthlyTableWrap}><table className={ui.monthlyTable}>
      <thead><tr><th scope="col">月份</th><th scope="col">{label}</th></tr></thead>
      <tbody>{months.map((month, index) => <tr key={month}>
        <th scope="row">{month}月</th>
        <td><input name={'month-' + month} aria-label={`${month}月${label}`} type="number" min="0" step="any" required disabled={disabled}
          value={monthlyValues[index]} onPaste={event => paste(event, index)}
          onInvalid={event => { const details = event.currentTarget.closest('details'); if (details) details.open = true; }}
          onChange={event => { onEdit({ ['month-' + month]: event.target.value }); setError(''); setNotice(''); }} /></td>
      </tr>)}</tbody>
    </table></div>;
  return <div className={ui.monthlyInputs}>
    {months.length === 1 ? <label>{label}<input name={'month-' + months[0]} aria-label={months[0] + '月' + label} type="number" min="0" step="any" required disabled={disabled}
      value={monthlyValues[0]} onPaste={event => paste(event, 0)} onChange={event => { onEdit({ ['month-' + months[0]]: event.target.value }); setError(''); setNotice(''); }} /></label> : <>
      <label>剩余月份每月{label}
        <input name="monthly-value" type="number" min="0" step="any" disabled={disabled} value={sharedValue ?? ''}
          placeholder={sharedValue === undefined ? '已有分月数值' : undefined}
          aria-describedby={hintId}
          onChange={event => fillRemainingMonths(event.target.value)} />
      </label>
      <p id={hintId} className={ui.inputHint}>
        填写后，{months[0]}—{months.at(-1)} 月每月都采用这个数值。
        {sharedValue === undefined && ' 输入新值会替换已有分月数值。'}
      </p>
      <div>
        <p className={ui.inputHint}>可从 Excel 复制一列数值，粘贴到起始月份。</p>
        {table}
      </div>
    </>}
    {error && <p role="alert" className={ui.formError}>{error}</p>}
    {notice && <p role="status" className={ui.inputHint}>{notice}</p>}
  </div>;
}

function BudgetScenarios({ companion, companionAnalysisId, onCompanionScenarios, unified: isUnified, diagnosis, analysisId, workspace, locked, review, onWorkspace, onScenarios }: Pick<BudgetResultProps, 'companion' | 'companionAnalysisId' | 'onCompanionScenarios' | 'unified' | 'diagnosis' | 'analysisId' | 'workspace' | 'locked' | 'onWorkspace' | 'onScenarios'> & {
  review: ReturnType<typeof reviewAnnualBudget>;
}) {
  const { budget } = diagnosis;
  const { drafts, dirty, busy } = workspace;
  const selected = workspace.editing ?? (workspace.selected === 'baseline' ? 'production' : workspace.selected);
  const [error, setError] = useState('');
  const carbon = diagnosis.kind === 'carbon';
  const canForecast = budget.forecast !== null && budget.forecastMonths.length > 0;
  const previous = diagnosis.scenarios.find((item) => item.kind === selected);
  const months = budget.forecastMonths.map((_, index) => budget.actual.length + index + 1);
  const canSelectMonth = months.length > 1 && (!carbon || selected === 'savings');
  const period = drafts[selected]?.period ?? 'all';
  const activeMonths = period === 'all' ? months : months.filter(month => String(month) === period);
  const singleMonth = activeMonths.length === 1 ? activeMonths[0] : null;
  const resource = carbon ? '排放' : '用能';
  const savingsMode = drafts.savings?.inputMode ?? 'amount';
  type CarbonOutcome = { kind: BudgetScenario['kind']; scenario?: BudgetScenario; error?: string; dirty?: boolean };
  const [carbonOutcomes, setCarbonOutcomes] = useState<Partial<Record<BudgetScenario['kind'], CarbonOutcome>>>({});
  const carbonOutcome = carbonOutcomes[selected];
  function setCarbonOutcome(next: CarbonOutcome | undefined | ((current: CarbonOutcome | undefined) => CarbonOutcome | undefined)) {
    setCarbonOutcomes(current => ({ ...current, [selected]: typeof next === 'function' ? next(current[selected]) : next }));
  }
  const productionUnit = diagnosis.physical?.productionUnit ?? drafts.production?.productionUnit ?? previous?.carbon?.inputUnit ?? '';
  const editable = canForecast && (selected !== 'production' || carbon || Boolean(diagnosis.scenarioUnit));
  const availableOptions: { kind: BudgetScenario['kind']; name: string }[] = [
    { kind: 'production', name: '生产计划情景' },
    { kind: 'savings', name: carbon ? '降碳措施情景' : '节能措施情景' },
  ];
  function edit(kind: BudgetScenario['kind'], name: string, value: string) {
    editValues(kind, { [name]: value });
  }
  function editValues(kind: BudgetScenario['kind'], values: Record<string, string>) {
    const basis = drafts[kind]?.source ?? previous?.source ?? '';
    const resetBasis = !('source' in values) && (basis.startsWith('推荐试算的示例假设。') || basis.startsWith('本轮对话假设：'));
    onWorkspace({ drafts: { ...drafts, [kind]: { ...drafts[kind], ...(resetBasis && { source: '' }), ...values } },
      dirty: { ...dirty, [kind]: true } });
    setError('');
    setCarbonOutcome(current => current ? { ...current, dirty: true } : current);
  }
  const submitting = useRef(false);
  const physical = diagnosis.physical;
  const materials = physical?.rows.filter(row => row.forecast && row.energyRate !== null) ?? [];
  const material = materials.find(row => row.id === drafts.savings?.material) ?? materials[0];
  const suggestions = physical ? [] : budgetScenarioSuggestions(diagnosis);
  async function calculate(kind: BudgetScenario['kind'], values: (number | null | undefined)[], source: string, carbonParameters?: unknown) {
    if (submitting.current || busy || locked) return;
    const reusable = !isUnified && diagnosis.scenarios.find(item => item.kind === kind && item.source === source.trim()
      && item.months.length === values.length && item.months.every((month, index) => month.input === values[index])
      && (kind !== 'production' || !carbon));
    if (reusable) { onWorkspace({ selected: kind, editing: kind, dirty: { ...dirty, [kind]: false } }); return; }
    submitting.current = true;
    setError('');
    onWorkspace({ busy: true, ...(isUnified ? { companionScenarioKey: undefined } : {}) });
    try {
      const originalPlan = kind === 'production' ? months.map(m=>Number(drafts.production?.['original-'+m] || NaN)) : undefined;
      const carbonInput = drafts[kind] ?? {};
      const samePeriod = companion && companion.year === diagnosis.year && companion.scope === diagnosis.scope
        && companion.budget.actual.length === budget.actual.length && companion.budget.forecastMonths.length === months.length;
      const carbonValues = kind === 'production' ? values : months.map(month => activeMonths.includes(month) ? Number(carbonInput['carbon-'+month] || NaN) : 0);
      const carbonReady = samePeriod && companionAnalysisId && (physical || carbonInput.carbonBasis?.trim()
        && (kind === 'production' ? Number(carbonInput.carbonIntensity) > 0 && !!diagnosis.scenarioUnit : carbonValues.every(value => Number.isFinite(value))));
      const requests = [async () => {
        const { scenarios } = await requestAssistant<{ scenarios?: BudgetScenario[] }>('budget-scenario', {
          analysisId, kind, values, source, carbonParameters:physical ? material?.id : carbonParameters, originalPlan: !carbon || isUnified ? originalPlan : undefined,
        });
        const scenario = scenarios?.find(item => item.kind === kind);
        if (!scenarios || !scenario) throw new Error('情景试算未完成，请重试。');
        onScenarios(scenarios);
        onWorkspace({ selected: kind, editing: kind, dirty: { ...dirty, [kind]: false } });
      }];
      if (isUnified && !carbon) requests.push(async () => {
        if (!carbonReady) { setCarbonOutcome({ kind, error: !samePeriod ? '碳侧基准不可用，或两侧预测月份和范围不一致。' : carbonScenarioLimitation(kind) }); return; }
        try {
          const { scenarios } = await requestAssistant<{ scenarios?: BudgetScenario[] }>('budget-scenario', {
            analysisId: companionAnalysisId, kind, ...(physical ? {values, originalPlan, carbonParameters:material?.id, source} : {values: carbonValues, source: source + ' · 碳侧依据：' + carbonInput.carbonBasis,
            ...(kind === 'production' && { originalPlan, carbonParameters: { productionUnit: diagnosis.scenarioUnit, intensity: Number(carbonInput.carbonIntensity) } })}),
          });
          const scenario = scenarios?.find(item => item.kind === kind);
          if (!scenarios || !scenario) throw new Error('碳侧未返回有效情景。');
          onCompanionScenarios?.(scenarios);
          onWorkspace({ companionScenarioKey: budgetConversationScope({ ...companion!, scenarios }, { kind, pending: false }) });
          setCarbonOutcome({ kind, scenario });
        } catch (reason) { setCarbonOutcome(current => ({ ...(current?.kind === kind ? current : {}), kind, dirty: true, error: reason instanceof Error ? reason.message : '碳侧试算失败，可重试。' })); }
      });
      const settled = await Promise.allSettled(requests.map(run => run()));
      if (settled[0].status === 'rejected') throw settled[0].reason;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '情景试算未完成，请重试。');
    } finally {
      submitting.current = false;
      onWorkspace({ busy: false });
    }
  }
  function recommend(item: typeof suggestions[number]) {
    try {
      const input = budgetConversationInput(diagnosis, item.question, [], 'baseline');
      if (input) onWorkspace({ editing: input.kind, drafts: { ...drafts, [input.kind]: {
        ...drafts[input.kind], period: 'all', inputMode: 'amount', ...Object.fromEntries(input.values.map((value, index) => ['month-' + months[index], String(value ?? '')])),
        source: '推荐试算的示例假设。' + item.label + '。' + item.detail,
      } }, dirty: { ...dirty, [input.kind]: true } });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请核对推荐情景的计算依据。');
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    const values = months.map(month => {
      if (!activeMonths.includes(month)) {
        return selected === 'savings' ? 0 : Number(drafts.production?.['original-'+month] || NaN);
      }
      const value = String(fields.get('month-' + month) ?? '').trim();
      return value ? selected === 'savings' && savingsMode === 'percent' ? budget.forecastMonths[months.indexOf(month)] * Number(value) / 100 : Number(value) : null;
    });
    if (selected === 'savings' && savingsMode === 'percent' && months.some(month => Number(fields.get('month-' + month)) > 100)) { setError('节能或减排比例不得超过100%。'); return; }
    const note = String(fields.get('source') ?? '').trim();
    const original = singleMonth && selected === 'production' ? drafts.production?.['original-' + singleMonth]?.trim() : '';
    const source = physical ? note : [note || (selected === 'production' ? '用户填写的排产假设' : '用户填写的预计净削减量'), original && (singleMonth + '月原计划产量 ' + original + ' ' + (carbon ? productionUnit : diagnosis.scenarioUnit))].filter(Boolean).join(' · ');
    void calculate(selected, values, source, carbon && selected === 'production'
      ? { productionUnit: fields.get('productionUnit'), intensity: Number(fields.get('intensity')) } : undefined);
  }
  const shownTotal = budget.complete ? budget.used : review.forecast;
  const inputLabel = physical && selected === 'savings' ? '节约实物量（' + (material?.unit ?? '待核对') + '）' : selected === 'production' ? '调整后计划产量' + (carbon ? productionUnit && '（' + productionUnit + '）' : '（' + diagnosis.scenarioUnit + '）')
    : savingsMode === 'percent' ? '预计' + (carbon ? '减排' : '节能') + '比例（%）' : carbon ? '预计净减排量（tCO₂e）' : '净节能量（tce）';
  const detail = budget.complete ? '本年度已结算，按全年实绩比较。'
    : carbon ? selected === 'production' ? '请先补齐碳基准预测的依据，再填写计划产量和同口径排放强度。'
      : selected === 'savings' ? '请先补齐碳基准预测的依据，再填写措施预计净减排量。'
        : diagnosis.carbonMonthly?.issues.join(' ') || '同边界月度排放实绩及可比历史依据待补齐。'
      : !canForecast ? '补齐连续实绩及同口径历史数据后可进行情景试算。' : '缺少同口径的产量和用能强度。';
  const applied = review.scenario?.kind === selected ? review.scenario : undefined;
  const beforeTotal = applied?.reference?.yearEnd ?? budget.forecast;
  const baseline = reviewAnnualBudget(diagnosis, { kind: 'baseline', pending: false });
  const beforeNear = beforeTotal !== null && budget.target !== null && budget.target > 0 && beforeTotal >= budget.target*(diagnosis.warningThreshold ?? 0.95);
  const beforeGap = applied?.reference && budget.target !== null && budget.target > 0
    ? diagnosis.kind === 'carbon' ? baseline.compareCarbon(applied.reference.yearEnd)?.gap ?? null : applied.reference.yearEnd - budget.target
    : baseline.gap;
  const afterGap = review.gap;
  const comparison = applied ? [
    ...applied.months
      .map(item => ({ label: item.month + '月预计' + resource, before: applied.reference?.months[item.month-months[0]] ?? budget.forecastMonths[item.month - months[0]], after: item.forecast })),
    { label: '全年' + (diagnosis.carbonMonthly ? '覆盖估算' : '预计' + resource), before: beforeTotal, after: shownTotal },
    { label: diagnosis.carbonMonthly ? '覆盖估算减年度目标' : '预算结余（负值为超额）',
      before: beforeGap === null || diagnosis.carbonMonthly ? beforeGap : -beforeGap,
      after: afterGap === null || diagnosis.carbonMonthly ? afterGap : -afterGap },
  ] : [];
  function outcome(gap: number, nearLimit: boolean) {
    return gap > 0 ? '超额' : gap === 0 ? '达到预算上限' : nearLimit ? '接近预算上限' : '低于预算';
  }
  const recommendation = suggestions.find(item => applied?.source === '推荐试算的示例假设。' + item.label + '。' + item.detail);
  const appliedUnit = applied?.physicalUnit ?? (applied?.kind === 'production' ? applied.carbon?.inputUnit ?? diagnosis.scenarioUnit : budget.unit);
  const changeBase = applied?.reference?.yearEnd ?? budget.forecast;
  const carbonChangeBase = carbonOutcome?.scenario?.reference?.yearEnd ?? companion?.budget.forecast;
  const condition = applied && (recommendation?.label ?? (applied.months.length === 1
    ? applied.months[0].month + '月' + (applied.kind === 'production' ? '计划产量' : physical ? '节约实物量' : carbon ? '净减排' : '净节能') + budgetAmount(applied.months[0].input) + ' ' + appliedUnit
    : applied.months[0].month + '—' + applied.months.at(-1)!.month + '月' + (applied.kind === 'production' ? '分月生产计划' : carbon ? '分月降碳措施' : '分月节能措施')));
  const joint = !!(isUnified && !carbon && applied && companion && carbonOutcome?.scenario
    && carbonOutcome.kind === selected && !carbonOutcome.error && !carbonOutcome.dirty && !dirty[selected]);
  return <div className={isUnified ? ui.simulation : ui.scenario} aria-label="情景类型">
    {!budget.complete && <section aria-label="情景设置">
      
      <div className={ui.scenarioTabs} role="group" aria-label="选择情景">
        {availableOptions.map(({ kind, name }) => <button key={kind} type="button" aria-pressed={selected === kind} disabled={busy || locked} onClick={() => {
          onWorkspace({ editing: kind, selected: diagnosis.scenarios.some(item => item.kind === kind) ? kind : 'baseline',
            ...(isUnified ? { companionScenarioKey: companion && carbonOutcomes[kind]?.scenario && !carbonOutcomes[kind]?.dirty
              ? budgetConversationScope(companion, { kind, pending: false }) : undefined } : {}) });
          setError('');
        }}>{name}</button>)}
      </div>
      {!editable && <p className={ui.inputHint}>{detail}</p>}
      {editable &&
        <form key={selected} onSubmit={(event) => void submit(event)} className={ui.parameters}>
          {(!isUnified || canSelectMonth) && <div className={ui.periodLine}>
            <label>{selected === 'production' ? '分析月份' : '实施月份'}
              {canSelectMonth ? <select aria-label="选择分析月份" value={period} disabled={locked || busy} onChange={event => edit(selected, 'period', event.target.value)}>
                <option value="all">{months[0]}—{months.at(-1)}月（分月填写）</option>
                {months.map(month => <option key={month} value={month}>{month}月</option>)}
              </select> : <strong>{months.length === 1 ? months[0] : months[0] + '—' + months.at(-1)}月</strong>}
            </label>
            {singleMonth && !isUnified && <span>当月基准{resource} {displayAmount(budget.forecastMonths[singleMonth - months[0]])} {budget.unit}</span>}
          </div>}
          {period !== 'all' && months.length > 1 && <small>{selected === 'production' ? '其他月份采用原计划产量。' : '其他月份沿用基准'+resource+'。'}</small>}
          {physical && selected === 'savings' && <label>节约能源品种<select name="material" value={material?.id ?? ''} disabled={busy || locked} onChange={e => editValues('savings',{material:e.target.value, ...Object.fromEntries(months.map(m => ['month-'+m,'']))})}>{materials.map(row => <option key={row.id} value={row.id}>{row.name}（{row.unit}）</option>)}</select></label>}
          {!physical && selected === 'savings' && <label>措施输入方式<select name="measure-mode" value={savingsMode} disabled={busy || locked} onChange={event => edit('savings', 'inputMode', event.target.value)}>
            <option value="amount">预计净{carbon ? '减排' : '节能'}量</option><option value="percent">预计{carbon ? '减排' : '节能'}比例</option>
          </select></label>}
          {(!isUnified || selected !== 'production') && <small>{physical ? selected === 'production' ? '按排产比例调整相关来源，再按适用排放因子折算。' : '按所选能源的实物量、折标系数及适用排放因子计算。' : selected === 'production' ? carbon
            ? '按同范围能源排放强度试算，过程及逸散排放沿用基准分摊。'
            : '请确认各月原计划和调整后计划。两组预测采用同一段历史数据。'
            : carbon ? '填写各月可兑现且未计入基准的预计净减排量。' : '填写各月可兑现且未计入基准的净节能量。'}</small>}
          {!physical && carbon && selected === 'production' && <div className={ui.parametersGrid}>
            <label>产量单位<input name="productionUnit" required maxLength={30} disabled={busy || locked} value={productionUnit}
              onChange={(event) => edit(selected, 'productionUnit', event.target.value)} /></label>
            <label>能源排放强度（tCO₂e/{productionUnit || '产量单位'}）<input name="intensity" type="number" min="0" step="any" required disabled={busy || locked}
              value={drafts.production?.intensity ?? previous?.carbon?.intensity ?? ''} onChange={(event) => edit(selected, 'intensity', event.target.value)} /></label>
          </div>}
          <div className={singleMonth ? ui.planInputs : undefined}>
          {selected === 'production' && (!carbon || singleMonth || isUnified) && (carbon && !isUnified ? activeMonths : months).map(month => <label key={month}>{months.length>1 && month+'月'}原计划产量（{(carbon ? productionUnit : diagnosis.scenarioUnit) || '产量单位'}）
            <input name={'original-'+month} required={isUnified} type="number" min="0" step="any" placeholder="暂无已确认计划，可补充" disabled={busy || locked}
              value={drafts.production?.['original-' + month] ?? ''} onChange={event => edit('production', 'original-' + month, event.target.value)} />
          </label>)}
          <BudgetMonthlyInputs key={selected + activeMonths.join('-')} months={activeMonths} label={inputLabel} disabled={busy || locked}
            values={Object.fromEntries(months.map(month => ['month-' + month,
              savingsMode === 'percent' && selected === 'savings' ? drafts.savings?.['percent-' + month] ?? '' : drafts[selected]?.['month-' + month] ?? String(previous?.months.find(item => item.month === month)?.input ?? '')]))}
            onEdit={values => editValues(selected, selected === 'savings' && savingsMode === 'percent' ? Object.fromEntries(Object.entries(values).map(([key, value]) => [key.replace('month-', 'percent-'), value])) : values)} />
          </div>
          {isUnified && selected === 'production' && activeMonths.map(month => {
            const original=Number(drafts.production?.['original-'+month]);
            const adjusted=drafts.production?.['month-'+month];
            return original>0 && adjusted && <small key={month}>{month}月产量调整幅度 {changePercent(Number(adjusted)-original,original)}</small>;
          })}
          {selected === 'production' && diagnosis.productionRange && months.some(month => {
            const range = diagnosis.productionRange!;
            return ['original-', 'month-'].some(key => {
              const raw = drafts.production?.[key+month];
              return raw && (Number(raw)<range.low || Number(raw)>range.high);
            });
          }) && <small>输入超出历史月产量范围（{budgetAmount(diagnosis.productionRange.low)}—{budgetAmount(diagnosis.productionRange.high)} {diagnosis.productionRange.unit}），请核对月度产量单位和数量级。{physical ? '本情景按调整前后产量之比试算。' : '模型对该输入存在外推风险，结果仅供参考。'}</small>}
          {!physical && isUnified && companion && <div className={ui.parametersGrid} aria-label="碳侧可选计算依据">
            <small>碳侧依据（选填）：缺少可核对依据时，仅完成用能试算。</small>
            {selected === 'production' ? <label>同口径能源排放强度（tCO₂e/{diagnosis.scenarioUnit || '产量单位'}）<input name="joint-carbon-intensity" type="number" min="0" step="any" value={drafts.production?.carbonIntensity ?? ''} disabled={busy || locked} onChange={e => edit(selected,'carbonIntensity',e.target.value)}/></label>
              : activeMonths.map(month => <label key={month}>{month}月已核定净减排量（tCO₂e）<input name={'joint-carbon-'+month} type="number" min="0" step="any" value={drafts.savings?.['carbon-'+month] ?? ''} disabled={busy || locked} onChange={e => edit(selected,'carbon-'+month,e.target.value)}/></label>)}
            <label>排放范围、因子及测算依据<input name="joint-carbon-basis" maxLength={120} value={drafts[selected]?.carbonBasis ?? ''} disabled={busy || locked} onChange={e => edit(selected,'carbonBasis',e.target.value)}/></label>
          </div>}
          <div className={ui.parametersAction}>
            <label>{selected === 'production' ? '调整原因' : '措施说明'}（选填）<input name="source" maxLength={isUnified ? 120 : 240} disabled={busy || locked}
              value={drafts[selected]?.source ?? previous?.presentation?.reason ?? (physical ? '' : previous?.source) ?? ''} onChange={(event) => edit(selected, 'source', event.target.value)} /></label>
            <button type="submit" disabled={busy || locked}>{busy ? '正在试算…' : isUnified ? '开始模拟' : selected === 'production' && !carbon && (physical || diagnosis.modelForecast) ? '开始预测' : '开始试算'}</button>
          </div>
          {suggestions.filter(item => item.kind === selected).map(item => <button key={item.kind} type="button" className={ui.exampleAction}
            disabled={busy || locked} aria-label={'填入' + item.title} onClick={() => recommend(item)}>使用示例假设 · {item.label}</button>)}
        </form>}
    </section>}
    {busy && <p role="status" className={ui.inputHint}>正在试算…</p>}
    {error && <p role="alert" className={ui.formError}>{error}</p>}
    {isUnified && applied && <div className={ui.simulation} aria-live="polite">
      {dirty[applied.kind] && <p className={ui.draftNotice}>参数尚未应用，以下为上次成功结果。</p>}
      <BudgetScenarioComparison energy={diagnosis} carbon={joint ? companion : undefined} left={applied} right={joint ? carbonOutcome?.scenario : undefined}/>
    </div>}
    {!isUnified && applied && shownTotal !== null && <div className={ui.scenarioResult} aria-label="情景预测结果" aria-live="polite">
      {dirty[applied.kind] && <p className={ui.draftNotice}>参数尚未应用，以下为上次成功结果。</p>}
      <h5>{applied.reference ? (applied.carbon ? '原计划与调整后计划规则试算' : 'Chronos-2 原计划与调整后计划预测') : selected === 'production' ? '生产计划规则试算' : carbon ? '减排措施试算' : '节能措施试算'}<small>{budget.unit}</small></h5>
      {applied.reference && !applied.carbon && <p className={ui.inputHint}>分月取模型的 P50（中位数）。全年预计量为累计实绩加上剩余各月的 P50。</p>}
      {applied.forecastFallback && <p className={ui.inputHint} role="status">本次采用规则试算。{applied.forecastFallback}</p>}
      {condition && <p className={ui.inputHint}>{condition}</p>}
      <table className={ui.comparison}><thead><tr><th scope="col">指标</th><th scope="col">调整前</th><th scope="col">调整后</th><th scope="col">变化量</th></tr></thead>
        <tbody>{comparison.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.before === null ? '待核对' : displayAmount(row.before)}</td>
          <td>{row.after === null ? '待核对' : displayAmount(row.after)}</td><td>{row.before === null || row.after === null ? '—' : budgetSigned(row.after - row.before)}</td></tr>)}</tbody></table>
      {isUnified && applied && changeBase !== null && changeBase > 0 && <p className={ui.inputHint}>较{applied.reference ? '原计划' : '基准'}变化 {changePercent(applied.delta,changeBase)}{review.rate !== null && ` · 预计预算执行率 ${review.rate.toFixed(1)}%`}</p>}
      <h6 className={ui.resultSubhead}>试算结论</h6>
      <p className={ui.impact}>按本次假设，全年{resource}{applied.delta === 0 ? (applied.reference ? '与原计划持平' : '与基准持平') : (applied.delta > 0 ? '增加 ' : '减少 ') + displayAmount(Math.abs(applied.delta)) + ' ' + budget.unit}。
        {diagnosis.carbonMonthly ? '仅反映已覆盖排放源的变化，正式预算差额待核对。'
          : beforeGap === null || afterGap === null ? '年度预算待核实。'
            : outcome(beforeGap, beforeNear) === outcome(afterGap, review.near) ? '全年预计仍' + outcome(afterGap, review.near) + '。'
              : '年度研判从“' + outcome(beforeGap, beforeNear) + '”变为“' + outcome(afterGap, review.near) + '”。'}</p>
    </div>}
    {!joint && isUnified && !carbon && carbonOutcome?.kind === selected && <section className={unified.jointSection} data-kind="carbon" aria-label="碳侧试算结果">
      <h4>碳排放规则试算 · {carbonOutcome.scenario ? '覆盖估算' : '受限'}</h4>
      {carbonOutcome.dirty && <p>参数尚未应用，以下为上次试算状态。</p>}
      {carbonOutcome.error && carbonOutcome.scenario && <p role="alert">{carbonOutcome.error} 保留上次成功结果。</p>}
      {carbonOutcome.scenario ? <>
        <p>全年覆盖估算 {displayAmount(carbonOutcome.scenario.yearEnd)} tCO₂e；较{carbonOutcome.scenario.reference ? '原计划' : '基准'}变化 {carbonOutcome.scenario.delta > 0 ? '+' : ''}{displayAmount(carbonOutcome.scenario.delta)} tCO₂e。</p>
        {carbonChangeBase != null && carbonChangeBase > 0 && <p className={ui.inputHint}>较{carbonOutcome.scenario.reference ? '原计划' : '基准'}变化 {changePercent(carbonOutcome.scenario.delta,carbonChangeBase)}</p>}
        <p>{carbonOutcome.scenario.carbon?.description} 依据：{carbonOutcome.scenario.source}</p>
      </> : <p>{carbonOutcome.error}</p>}
      <p className={ui.inputHint}>两侧分别计算。覆盖估算不用于正式碳预算执行率和超额认定。</p>
    </section>}
    {isUnified && carbon && <p className={ui.inputHint}>用能侧基准暂不可用；本次仅保留碳侧独立试算，不推算用能结果。</p>}
    {isUnified && <p className={ui.inputHint}>情景试算仅用于辅助决策，不影响正式预算及基准预测。</p>}
    {(applied || carbonOutcome) && <div className={ui.resultActions}>
      <button type="button" className={ui.textAction} disabled={busy || locked} onClick={() => {
        onWorkspace({ selected: 'baseline', drafts: {}, dirty: {}, editing: undefined, openEditor: false, companionScenarioKey: undefined });
        setError(''); setCarbonOutcomes({});
      }}>清除试算</button>
    </div>}
    {budget.complete && <p className={ui.inputHint}>本年度已结算，没有可试算的剩余月份。</p>}
  </div>;
}
