import { sourceSummary } from '../../modules/energy-efficiency/carbonSourceForecast';
import type { ReactNode } from 'react';
import { budgetAmount, budgetForecastEvidence, budgetPercent, budgetScenarioLabel, budgetSigned, type BudgetDiagnosis, type BudgetScenarioContext } from '../../modules/energy-efficiency/budgetAnalysis';
import { budgetReportNavigation, buildBudgetReportAnalysis, type BudgetReportNarrative } from '../../modules/energy-efficiency/budgetReportAnalysis';
import { ReportBars } from './BalanceDiagnosisReport';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';

export interface BudgetReportProps {
  title: string;
  organization: string;
  generatedAt: string;
  revision?: number;
  diagnosisId?: string;
  snapshotId?: string;
  diagnosis: BudgetDiagnosis;
  scenarioContext?: BudgetScenarioContext;
  idPrefix?: string;
  narrative?: Partial<BudgetReportNarrative>;
  judgmentText?: string;
  judgmentHasAi?: boolean;
  supplementLabel?: string;
  onJump?: (id: string) => void;
}

const numeric = (value: number | null) => value === null ? '—' : budgetAmount(value);
const signed = (value: number | null) => value === null ? '—' : budgetSigned(value);

function Prose({ paragraphs }: { paragraphs: string[] }) {
  return <div className="budget-report-prose">{paragraphs.map((text, index) => <p key={index} data-report-prose="">{text}</p>)}</div>;
}

function DataTable({ caption, headers, rows, numbers = false, tableClass = '' }: {
  caption: string; headers: string[]; rows: string[][]; numbers?: boolean; tableClass?: string;
}) {
  return <div className={'table-wrap budget-table-wrap' + (numbers ? ' budget-table-numbers' : '')}>
    <table className={tableClass ? 'tasks ' + tableClass : 'tasks'}><caption>{caption}</caption>
      <thead><tr>{headers.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(([label, ...cells], index) => <tr key={index}><th scope="row">{label}</th>
        {cells.map((value, column) => <td key={column}>{value}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export function BudgetDiagnosisReport({
  title, organization, generatedAt, revision, diagnosisId, snapshotId, diagnosis, scenarioContext = { kind: 'baseline', pending: false }, idPrefix = '',
  narrative, judgmentText, judgmentHasAi, supplementLabel = 'AI 补充分析', onJump,
}: BudgetReportProps) {
  const { year, budget, targetVersion, production, carbonMonthly, annual } = diagnosis;
  const interval = budgetForecastEvidence(diagnosis)?.interval;
  const analysis = buildBudgetReportAnalysis(diagnosis, scenarioContext);
  const { review, carbon, conditional, used, yearEnd, gap, recordedOver, currentRate, forecastRate, base, baseGap,
    months, sensitivity, compare, priority, options, actions } = analysis;
  const unit = budget.unit;
  const amount = (value: number) => budgetAmount(value) + ' ' + unit;
  const selectedLabel = budget.complete ? '全年实绩' : budget.actual.length === 12 ? '全年估算' : review.label;
  const titleVersion = targetVersion !== null ? '预算版本 v' + targetVersion : '预算未配置';
  const actualLabel = carbonMonthly ? '累计碳排放（估算）' : budget.complete ? '累计实际（全年）'
    : budget.firstMissingMonth !== null ? '缺口前连续累计' : '累计实际';
  const forecastLabel = budget.complete ? (carbon ? '全年核算结果' : '全年实绩') : budget.actual.length === 12 ? '全年排放估算' : carbon ? '全年预计碳排放' : '全年预计';
  const gapLabel = carbonMonthly && budget.carbonScope !== 'complete' ? '覆盖估算与预算差距'
    : gap !== null && gap > 0 ? (budget.complete ? '超预算量' : '预计超预算量') : (budget.complete ? '预算余量' : '预计预算余量');
  const scopeNotice = carbon && review.carbonBasis !== 'complete'
    ? review.carbonBasis === 'partial' ? '当前仅计入已覆盖的预算来源。'
      : (budget.sourceIssues?.length ? '排放来源待核对。' : '年度预算范围待核对。') + '排放估算仅供参考。'
    : carbonMonthly ? '累计和剩余预测均按本预算覆盖来源汇总。'
      : budget.conditional ? '按当前折标范围研判。'
        : budget.firstMissingMonth !== null ? '月度记录缺失，完整累计及真实可用预算待核实。' : '';
  const normalSummary = budget.actual.length === 12 && carbonMonthly
    ? '当前已覆盖来源的全年排放可用于条件性预算比较。' : review.title;
  const summary = recordedOver ? carbonMonthly ? '按覆盖来源估算，累计高于年度预算'
    : budget.firstMissingMonth !== null ? '已记录实绩合计至少达到超额下限'
      : (conditional ? '按当前折标口径，' : '') + '累计已高于年度预算' : normalSummary;
  const cumulativeRateLabel = carbonMonthly && budget.carbonScope !== 'complete' ? '覆盖估算量与年度目标比值' : '累计占年度预算';
  const metrics = [
    { label: '年度预算', value: budget.target, note: budget.target === 0 ? '零目标待核实' : titleVersion, icon: 'target' },
    { label: actualLabel, value: used, note: currentRate === null ? diagnosis.cutoff : diagnosis.cutoff
      + ' · ' + cumulativeRateLabel + ' ' + budgetPercent(currentRate), icon: 'database' },
    { label: forecastLabel, value: yearEnd, note: forecastRate === null ? selectedLabel : selectedLabel
      + ' · 预计预算执行率 ' + budgetPercent(forecastRate), icon: 'chart' },
    { label: gapLabel, value: gap === null ? null : Math.abs(gap), note: recordedOver ? (carbonMonthly ? '累计估算高于预算 '
      : budget.firstMissingMonth !== null ? '已记录实绩至少超出 ' : '累计已超 ') + amount(recordedOver)
      : gap === null ? '待补齐可比依据' : (conditional ? '按当前口径比较' : '与年度预算比较'), icon: 'shield', warning: gap !== null && gap > 0 },
  ] as const;
  const chart = [
    { label: '年度预算', value: budget.target, tone: 'neutral' },
    { label: actualLabel, value: used, tone: 'net' },
    { label: forecastLabel, value: budget.complete || budget.actual.length === 12 ? null : yearEnd, tone: gap !== null && gap > 0 ? 'positive' : 'negative' },
  ] as const;
  const chartRows = chart.flatMap((row) => row.value === null ? [] : [{ ...row, value: row.value }]);
  const concerns = [
    ...(carbonMonthly && recordedOver ? [{ title: '累计估算超过年度预算', detail: '优先核对目标覆盖范围、能源台账及因子版本。', to: 'execution' }] : []),
    ...(carbonMonthly && budget.carbonScope !== 'complete' ? [{ title: '企业排放源覆盖待确认', detail: carbonMonthly.omissions[0]
      ?? '年度排放仍需按适用范围核算。', to: 'execution' }] : []),
    ...diagnosis.concerns.filter(item => item.title !== '预测年度超预算').map((item) => ({ ...item, to: 'execution' })),
    ...(gap !== null && gap > 0 && !recordedOver ? [{ title: carbonMonthly && budget.carbonScope !== 'complete' ? '按覆盖来源估算高于年度预算' : '预测年度超预算',
      detail: carbonMonthly && budget.carbonScope !== 'complete' ? '先核对目标覆盖范围与估算范围。' : '按分月需求核对年内可兑现措施。', to: 'control' }] : []),
  ];
  const executionBasis = annual
    ? ['核算任务 ' + annual.task + '（v' + annual.version + '） · 核算边界 ' + annual.boundary + '。']
    : carbonMonthly ? [...new Set([carbonMonthly.source, carbonMonthly.historySource, ...carbonMonthly.omissions, ...carbonMonthly.issues, ...(budget.sourceIssues ?? [])])]
      : carbon ? [] : ['数据来自月度能源消费折标台账、年度预算及可用生产台账。'];
  const sourceNames = (ids: string[] | undefined) => ids?.map(id =>
    diagnosis.physical?.targetSourceNames?.[id] ?? diagnosis.physical?.rows.find(row => row.id === id)?.name
    ?? budget.sources?.find(row => row.id === id)?.name ?? id).join('、');
  const coveredNames = carbon && diagnosis.physical ? sourceNames(budget.coveredSourceIds) : undefined;
  const missingNames = carbon && diagnosis.physical ? sourceNames(budget.missingSourceIds) : undefined;
  const date = new Date(generatedAt);
  const issued = Number.isNaN(date.valueOf()) ? generatedAt : new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
  const includesAi = Boolean(judgmentHasAi || Object.values(narrative ?? {}).some(paragraphs => paragraphs.length > 0) && supplementLabel === 'AI 补充分析');
  const chapterReading = (key: keyof BudgetReportNarrative) => <>
    <Prose paragraphs={analysis.narrative[key]} />
    {!!narrative?.[key]?.length && <div><h3 className="subhead">{includesAi ? 'AI 研判' : supplementLabel}</h3><Prose paragraphs={narrative[key]} /></div>}
  </>;
  const section = (index: number, children: ReactNode) => {
    const { id, label, number } = budgetReportNavigation[index];
    return <section className="report-section" id={idPrefix + id} tabIndex={-1}>
      <h2 className="sec-title"><span className="no">{number}</span>{label}</h2>{children}
    </section>;
  };
  const scenarioRows = diagnosis.scenarios.map((scenario) => [
    budgetScenarioLabel(scenario.kind, diagnosis.kind) + (review.scenario?.kind === scenario.kind ? '（当前）' : ''),
    numeric(scenario.yearEnd), signed(scenario.delta), signed(compare(scenario.yearEnd)),
  ]);
  const reference = months.some((month) => month.reference !== null);
  const showScenarioTable = scenarioRows.length > 0 && base !== null;
  return <article className="report balance-diagnosis-report budget-diagnosis-report" data-analysis-id={diagnosisId} data-snapshot-id={snapshotId} data-word-page-numbers="" data-word-compact="" data-word-formal="">
    <header className="hero">
      <span className="hero-icon"><BalanceDrawerIcon name={carbon ? 'leaf' : 'energy'} /></span>
      <div className="hero-body"><h1>{title}</h1>
        <p className="meta"><span>{organization}</span>{organization !== diagnosis.scope && <span>{diagnosis.scope}</span>}
          <span>{year}年度</span><span>{diagnosis.cutoff}</span><span>{titleVersion}</span>{revision && <span>报告修订 {revision}</span>}<span>{selectedLabel}</span><span>分析时间 {issued}</span><span>{includesAi ? '含 AI 研判' : '按台账计算'}</span></p>
      </div>
    </header>
    {section(0, <>
      <div className="summary cost-core-summary"><span className="summary-symbol"><BalanceDrawerIcon name="target" /></span>
        <div><div className="eyebrow">年度核心判断</div><h3>{summary}</h3>
          <p>{scopeNotice || review.summary || diagnosis.summary}</p>
        </div>
      </div>
      {budget.carbonRate?.kind === 'official' && budget.carbonRate.rate != null && <p data-report-prose="">
        基准预算执行率 {budgetPercent(budget.carbonRate.rate)}。
        {review.scenario && review.carbonRate?.kind === 'official' && review.carbonRate.rate != null && '情景调整后为 ' + budgetPercent(review.carbonRate.rate) + '。'}
        {review.carbonRate?.lowerBoundOver != null && '本次已覆盖来源预计至少超出目标 ' + amount(review.carbonRate.lowerBoundOver) + '。'}
      </p>}
      {!!budget.sources?.length && <><h3>排放来源及覆盖口径</h3><Prose paragraphs={budget.sources.map(row => sourceSummary([row]) + '。依据：' + row.basis)} /></>}
      {judgmentText && <><h3 className="subhead">本轮预算研判</h3><Prose paragraphs={judgmentText.split('\n\n')} /></>}
      <div className="kpis cost-metric-matrix">{metrics.map(({ label, value, note, icon, ...metric }) => <div key={label} className={'kpi' + ('warning' in metric && metric.warning ? ' warn' : '')}>
        <span className="kicon"><BalanceDrawerIcon name={icon} /></span><dl><dt className="klabel">{label}</dt>
          <dd className="kvalue">{numeric(value)}{value !== null && <> <small className="unit">{unit}</small></>}</dd>
          <dd className="cost-metric-detail">{note}</dd></dl>
      </div>)}</div>
      <div className="two-col budget-overview">
        <div className="card issue-list"><h3 className="card-title"><BalanceDrawerIcon name="target" />重点关注问题</h3>
          {concerns.length ? concerns.map((issue) => <a className="issue-row" key={issue.title} href={'#' + idPrefix + issue.to}
            onClick={onJump ? (event) => { event.preventDefault(); onJump(issue.to); } : undefined}>
            <span className="issue-icon"><BalanceDrawerIcon name="idea" /></span><span className="issue-main"><strong>{issue.title}</strong><small>{issue.detail}</small></span>
            <span className="chev" aria-hidden="true">›</span>
          </a>) : <p>{priority}。</p>}
        </div>
        <div className="card">
          {chartRows.length ? <ReportBars title="年度预算执行与预测对比" unit={unit} rows={chartRows} digits={2} />
            : <p>补齐年度预算及可比的月度记录后展示对照。</p>}
          <p className="conclusion-note"><b>下一步</b>{' '}{carbonMonthly && budget.carbonScope !== 'complete' ? '待碳核算与预算范围对齐，再决定是否调整排放管控措施。' : recordedOver
            ? '复核目标时保留既有累计差额，措施按年内新增量评估。' : gap === null ? '待取得同范围数据后再确定分月管控要求。'
              : gap < 0 ? '将余量与年度经营计划和预算编制口径对照。' : '用分月计划验证可兑现的纠偏量。'}</p>
        </div>
      </div>
    </>)}
    {section(1, <div className="budget-execution">
      {chapterReading('execution')}
      {executionBasis.length > 0 && <Prose paragraphs={executionBasis} />}
      {production && <p data-report-prose="">{production.basis}，上年同期产量 {budgetAmount(production.previous)} {production.unit}，本年同期产量 {budgetAmount(production.actual)} {production.unit}。</p>}
      {!!carbonMonthly?.annualSupplement?.length && <DataTable numbers tableClass="budget-allocation-table" caption={'过程及逸散排放年度量与月度分摊（' + unit + '）'}
        headers={['来源', '年度登记量', '月度分摊', '登记依据']} rows={carbonMonthly.annualSupplement.map((item) =>
          [item.name, numeric(item.value), numeric(item.value / 12), item.reference])} />}
      {currentRate !== null && analysis.elapsedMonths > 0 && <div className="budget-inline-chart">
        <ReportBars title={'时间进度与' + cumulativeRateLabel} unit="%" digits={1} rows={[
          { label: '时间进度', value: analysis.timeRate, tone: 'neutral' }, { label: cumulativeRateLabel, value: currentRate, tone: recordedOver ? 'positive' : 'net' },
        ]} />
      </div>}
    </div>)}
    {section(2, <div className="budget-forecast">
      {chapterReading('forecast')}
      {coveredNames && <p data-report-prose="">纳入预测的排放来源为{coveredNames}。</p>}
      {missingNames && <p data-report-prose="">缺少分月预测的排放来源为{missingNames}。具备年度参考估算的来源仅计入全年汇总。</p>}
      {diagnosis.physical && <DataTable caption="分品种预测参数" headers={['能源品种','实物量单位', carbon ? '排放因子（tCO₂e/实物量单位）' : '折标系数（tce/实物量单位）']}
        rows={diagnosis.physical.rows.map(row => [row.name, row.unit, String((carbon ? row.carbonRate : row.energyRate) ?? '待核对')])} />}
      {diagnosis.forecastNotice && <Prose paragraphs={[diagnosis.forecastNotice]} />}
      {diagnosis.modelForecast && <Prose paragraphs={[diagnosis.modelForecast.model, diagnosis.modelForecast.inputPeriod, diagnosis.modelForecast.method, diagnosis.modelForecast.conditions, diagnosis.modelForecast.version && '模型修订号 ' + diagnosis.modelForecast.version, '预测运行标识 ' + diagnosis.modelForecast.runId].filter((line): line is string => !!line)} />}
      {interval && <DataTable caption={'全年预测区间（' + interval.unit + '）'} headers={['年度','P10','P50','P90']}
        rows={[[String(interval.year), numeric(interval.p10), numeric(interval.p50), numeric(interval.p90)]]} />}
      {diagnosis.modelForecast?.monthlyQuantiles && <DataTable caption={'分月预测区间（' + unit + '）'} headers={['月份','P10','P50','P90']}
        rows={diagnosis.modelForecast.monthlyQuantiles.p50.map((value, index) => [(budget.actual.length + index + 1) + '月', numeric(diagnosis.modelForecast!.monthlyQuantiles!.p10[index]), numeric(value), numeric(diagnosis.modelForecast!.monthlyQuantiles!.p90[index])])} />}
      {(showScenarioTable || sensitivity.length > 0) && <div className="budget-forecast-tables">
        {showScenarioTable && <DataTable numbers caption={'已完成情景与基准对照（' + unit + '）'}
          headers={['情景', '全年预计', diagnosis.scenarios.some(s=>s.reference) ? '较对照方案变化' : '较基准变化', '预算差额（预计－预算）']}
          rows={[[review.scenario ? '基准预测' : '基准预测（当前）', numeric(base), '—', signed(baseGap)], ...scenarioRows]} />}
        {sensitivity.length > 0 && <DataTable numbers caption={(carbon ? '能源活动排放' : '剩余用能') + '需求敏感性（' + unit + '）'}
          headers={['相对基准的需求变化', '全年预计', carbonMonthly ? '覆盖估算差额（估算－预算）' : '预算差额（预计－预算）']}
          rows={sensitivity.map((item) => [item.label, numeric(item.yearEnd), signed(item.gap)])} />}
      </div>}
      {diagnosis.scenarios.map((scenario) => <div className="budget-option" key={scenario.kind}>
        <h3>{budgetScenarioLabel(scenario.kind, diagnosis.kind)}测算依据</h3><Prose paragraphs={[
          scenario.forecastFallback ? '本次用能采用规则试算。' + scenario.forecastFallback : '',
          scenario.presentation ? [scenario.presentation.assumption, scenario.presentation.basis, scenario.presentation.reason].filter(Boolean).join('。') : scenario.source + '。' + (scenario.reference ? (scenario.carbon ? '规则试算原计划全年 ' : 'Chronos-2 原计划预测全年 ')+numeric(scenario.reference.yearEnd)+(scenario.carbon ? '，变化量按两组规则试算计算。' : '，变化量按两组条件预测计算。') : scenario.carbon?.description ?? (scenario.kind === 'production' ? '按可比单位产量用能折算。' : '按分月节能量扣减基准需求。')),
          scenario.quantiles && scenario.reference ? '两组预测的模型修订号为 '+scenario.reference.revision+'。原计划运行 '+scenario.reference.referenceRun+'，调整后运行 '+scenario.reference.adjustedRun+'。' : '',
          '输入参数为' + scenario.months.map((month) => month.month + '月 ' + budgetAmount(month.input) + ' '
            + (scenario.physicalUnit ?? scenario.carbon?.inputUnit ?? (scenario.kind === 'production' ? diagnosis.scenarioUnit ?? '产量单位' : unit))).join('、') + '。',
        ]} />
      </div>)}
    </div>)}
    {section(3, <>
      {chapterReading('control')}
      {months.length > 0 && <DataTable numbers caption={'剩余各月预计' + (carbon ? '排放' : '用能') + (reference ? '与参考管控额度' : '') + '（' + unit + '）'}
        headers={['月份', '基准预测', ...(review.scenario ? [review.label] : []), ...(reference ? ['参考额度'] : []), ...(analysis.pressure ? ['需求差距'] : [])]}
        rows={months.map((month) => [month.month + '月', numeric(month.baseline),
          ...(review.scenario ? [numeric(month.forecast)] : []), ...(reference ? [numeric(month.reference)] : []),
          ...(analysis.pressure ? [signed(month.reference === null ? null : month.forecast - month.reference)] : [])])} />}
    </>)}
    {section(4, <>
      {chapterReading('strategy')}
      <div className="budget-strategy-options">{options.map((option) => <div className="budget-option" key={option.name}>
        <h3>{option.name} <span className="tag">{option.priority}</span></h3><p data-report-prose="">{option.detail}</p>
      </div>)}</div>
    </>)}
    {section(5, <DataTable tableClass="budget-action-table" caption="建议执行安排" headers={['时点', '建议责任角色', '执行事项', '预期交付']} rows={actions} />)}
  </article>;
}


