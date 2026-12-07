import { useState } from 'react';
import type { ComponentProps } from 'react';
import { driver, attribution, pretty, comparisonPeriod, checkWording, contributionReading } from './balanceThemeReading';
import { BalanceOpportunityCard, OpportunityReferences } from './BalanceOpportunityCard';
import { ComparableEvidence, ContributionFigure } from './BalanceThemeEvidence';
import type { BalanceDiagnosis, BalanceTheme } from '../../modules/energy-efficiency/balanceAiContract';
import { balanceOpportunityQuestion } from '../../modules/energy-efficiency/balanceAiContract';
import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';
import { balanceNarrative, balanceReportState, hasBalanceReport } from '../../modules/energy-efficiency/balanceNarrative';
import { displayMetric } from './balanceResultFocus';
import { ReportBars, TrendFigure, type BalanceReportProps } from './BalanceDiagnosisReport';
import { BalanceSummaryMetric } from './BalanceSummaryMetric';
import summaryStyles from './BalanceSummaryMetric.module.css';
import judgmentStyles from './BudgetAssistantResult.module.css';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import './balanceReportPage.css';

// eslint-disable-next-line react-refresh/only-export-components
export const analysisChapters = [
  ['overview','综合分析摘要'],['evidence','分析依据与结果'],['diagnostics','重点专题研判'],
  ['actions','优化措施与实施路径'],
];

function headline(theme: BalanceTheme, concise = false) {
  const d = theme.decomposition;
  if (d && d.scale < 0 && d.intensity > 0 && d.net > 0) {
    const quantity = theme.metrics[0]?.label.replace(/变化$/, '') || '业务量';
    if (concise) return theme.object + ' · ' + quantity + '下降，综合能耗仍上升';
    return theme.object + '单位能耗上升，抵消' + quantity + '下降带来的降耗';
  }
  return pretty(theme.conclusion).replace(/。$/, '');
}

function readings(t: BalanceTheme) {
  const pair = t.comparison;
  if (!pair) return [];
  const {current:c,previous:p} = pair;
  const [energy,output] = t.unit.split('/');
  const formatPair = (a:number,b:number,unit:string) => {
    const options={maximumFractionDigits:unit.includes('/')?5:2};
    return a.toLocaleString('zh-CN',options)+' → '+b.toLocaleString('zh-CN',options)+' '+unit;
  };
  return [formatPair(p.output,c.output,output),formatPair(p.energy,c.energy,energy),formatPair(p.energy/p.output,c.energy/c.output,t.unit)];
}

function Heading({icon,title,meta}:{icon:ComponentProps<typeof BalanceDrawerIcon>['name'];title:string;meta?:string}) {
  return <h3 className="theme-heading"><span><BalanceDrawerIcon name={icon}/>{title}</span>{meta && <small>{meta}</small>}</h3>;
}
function ThemeMetrics({theme:t, drawer=false}:{theme:BalanceTheme; drawer?:boolean}) {
  const raw = readings(t);
  if (drawer) {
    const { decomposition } = t;
    const headlineIndex = decomposition
      ? Math.abs(decomposition.scale) > Math.abs(decomposition.intensity) ? 0
        : Math.abs(decomposition.scale) < Math.abs(decomposition.intensity) ? 2 : -1
      : t.kind === 'benchmark' || t.basis === 'valid-month-average' ? 2 : -1;
    const roles = [
      { icon: 'factory', tag: '规模' },
      { icon: 'energy', tag: '总量' },
      { icon: 'layers', tag: '强度' },
    ] as const;
    return <dl className={summaryStyles.grid}>{t.metrics.map((m, index) => {
      const basis = decomposition ? roles[index] : undefined;
      const assessed = index === 2 && (decomposition || t.kind === 'benchmark');
      const unexpectedGrowth = index === 1 && decomposition && decomposition.net > 0 && decomposition.scale <= 0;
      const tone = assessed && m.value ? m.value > 0 ? 'attention' : 'favorable' : unexpectedGrowth ? 'attention' : undefined;
      const value = m.value !== null && m.unit === '%'
        ? m.value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' }) + '%'
        : displayMetric(m.value, m.unit);
      return <BalanceSummaryMetric key={m.label} icon={basis?.icon ?? (t.kind === 'benchmark' ? 'target' : 'chart')}
        label={m.label} tag={basis?.tag} value={value} tone={tone} featured={m.value != null && headlineIndex === index}
        trend={basis ? m.value : undefined} context={raw[index]} />;
    })}</dl>;
  }
  return <div className="energy-metrics">{t.metrics.map((m,i)=>{
    const assessed = (t.kind==='benchmark' && i===2) || (!!t.decomposition && i===2);
    const tone = assessed && m.value ? (m.value>0?'adverse':'improved') : '';
    return <div key={m.label} className={'energy-metric '+tone}><small><BalanceDrawerIcon name={(['factory','layers','energy'] as const)[i%3]}/>{m.label}</small>
      <strong>{m.value!==null && m.unit==='%' ? m.value.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'})+'%' : displayMetric(m.value,m.unit)}</strong>{raw[i] && <small>{raw[i]}</small>}</div>;
  })}</div>;
}

function ThemeChart({theme:t,drawer=false}:{theme:BalanceTheme;drawer?:boolean}) {
  return <div className="energy-chart">
    <div>{t.decomposition ? <ContributionFigure theme={t}/> : t.primaryChart==='bars' && t.bars ? <ReportBars {...t.bars} signed={!!t.decomposition}
      rows={t.bars.rows.map((r,i)=>({...r,tone:t.decomposition && i===1 ? (r.value>0?'positive':'negative') : 'neutral'}))}/>
      : t.primaryChart==='trend' && t.trend ? <TrendFigure {...t.trend} year={t.period.year}/>
      : <p data-report-prose="">{t.conclusion}</p>}</div>
    <aside>
      <b><BalanceDrawerIcon name="chat"/> 分析结论</b>
      <p data-report-prose="">{drawer && t.decomposition ? contributionReading(t) : driver(t)}</p>
      {(!drawer || !t.decomposition) && attribution(t) && <p data-report-prose="">{attribution(t)}</p>}
    </aside>
  </div>;
}


function actionItems(d:BalanceDiagnosis,version?:DiagnosisVersion) {
  const a=d.analysis!;
  const ai=balanceNarrative(version);
  const selected=new Set([a.primaryThemeId,...a.opportunityThemeIds]);
  const findings=d.highlights.flatMap(h=>(h.reportFindings ?? []).map(f=>({object:h.object,id:h.objectId,f})));
  const items=a.themes.filter(t=>selected.has(t.id)).map(t=>{
    const found=findings.find(row=>row.id===t.objectId && row.f.findingId && t.findingIds.includes(row.f.findingId) && t.basis===row.f.triggerBasis);
    const energy=t.energyChanges?.find(e=>e.standardCoalChange>0)?.name;
    const title=t.kind==='allocation'?'能源分配治理':t.kind==='benchmark'?'目标与实绩核对':t.kind==='consumption'?t.metric+'供用核对':energy==='电力'?'生产运行与用电优化':t.metric+'运行核查';
    const path=checkWording(ai('theme',t.id) || '');
    const check=found?.f.action || t.check;
    const direction=t.opportunity ? t.kind==='allocation'?'核实去向后补齐分配记录。'
      : t.kind==='consumption'?'边界一致后评估供能时段与需求匹配。'
      : t.opportunity.measure.includes('待机')?'确认存在可避免的待机用能后，评估启停安排。'
      :'在可比工况下评估负荷安排。' : '';
    const electricity=t.opportunity && t.energyChanges?.some(row=>row.name==='电力' && row.standardCoalChange>0);
    const evaluation=electricity ? '在同产品、相近产量和可比工况下复核单位产品电耗、总电量与运行时长，同时跟踪综合能耗。'
      : t.opportunity?.evaluation || ai('theme',t.id,'evaluation');
    const summary=path || (found ? check : t.kind==='allocation'?'核对总表、分表及外供记录。':t.check);
    // The finding retains its full task. A selected record name adds the specific source to check.
    const record=ai('action',found?.f.findingId);
    const detail=path && path!==check ? path : record && !check.includes(record) ? '优先核对'+record+'。' : '';
    return {object:t.object,title,summary,direction,check,opportunity:t.opportunity,detail,evaluation,
      aiSummary: Boolean(path), aiEvaluation: Boolean(!electricity && !t.opportunity?.evaluation && evaluation), id:found?.f.findingId};
  });
  for(const {object,f} of findings) if(!items.some(i=>i.id===f.findingId))
    items.push({object,title:f.title,summary:f.action,check:f.action,direction:f.opportunity?.measure || '',
      detail:'',opportunity:undefined,evaluation:'',aiSummary:false,aiEvaluation:false,id:f.findingId});
  return items;
}

function Actions({diagnosis,full=false,version}:{diagnosis:BalanceDiagnosis;full?:boolean;version?:DiagnosisVersion}) {
  const items=actionItems(diagnosis,version);
  if(!items.length) return <p>{diagnosis.review?.gaps[0]?.action ?? '本期尚缺少支持实施措施的依据。'}</p>;
  if(full) return <div className="energy-actions">{items.map((i,k)=><section key={k}><small>{i.object}</small><h3>{i.title}</h3>
    <p data-report-prose=""><b>核查现状 </b>{i.check}</p>{i.detail && <p data-report-prose=""><b>AI 核查建议 </b>{i.detail}</p>}{i.opportunity && <><p data-report-prose=""><b>确认条件 </b>{i.opportunity.condition}</p><p data-report-prose=""><b>治理或优化 </b>{i.opportunity.measure}</p></>}{i.evaluation && <p data-report-prose=""><b>{i.aiEvaluation ? 'AI 建议的验证方法' : '效果验证'} </b>{i.evaluation}</p>}</section>)}</div>;
  const objects=[...new Set(items.map(i=>i.object))];
  return <section className="action-panel"><Heading icon="tasks" title="下一步行动建议"/><div className="energy-actions">{objects.map(o=>{
    const group=items.filter(i=>i.object===o).sort((a,b)=>Number(!!b.id)-Number(!!a.id));
    const content=(item:typeof group[number])=><dl className="action-reading"><dt>{item.aiSummary ? 'AI 核查建议' : '核查重点'}</dt><dd>{item.summary}</dd>{item.direction && <><dt>优化方向</dt><dd>{item.direction}</dd></>}</dl>;
    return <section key={o}><header><BalanceDrawerIcon name={group[0].title.includes('分配')?'layers':group[0].title.includes('供用')?'energy':'factory'}/><div><small>{o}</small><h4>{group[0].title}</h4></div></header>{content(group[0])}
      {group.slice(1).map(item=><details key={item.title}><summary>{item.title}</summary>{content(item)}</details>)}</section>;
  })}</div></section>;
}

function opportunityEmptyMessage(diagnosis: BalanceDiagnosis) {
  return diagnosis.analysis?.themes.length
    ? '根据本轮可用数据，暂未找到可进一步评估的能效机会。'
    : '请补齐本期用能和业务量记录，以及适用目标或可比历史数据，再评估能效机会。';
}

const visibleOpportunityLimit = 3;

type Investigate = (themeId?: string) => Promise<{ status: string; message: string }>;

function OptimizationOpportunities({ diagnosis, full, version }: {
  diagnosis: BalanceDiagnosis; full?: boolean; version?: DiagnosisVersion;
}) {
  const [showAll, setShowAll] = useState(false);
  const analysis = diagnosis.analysis!;
  const items = analysis.optimizationOpportunities ?? [];
  const ai = balanceNarrative(version);
  if (!items.length) return <p data-report-prose="">{opportunityEmptyMessage(diagnosis)}</p>;
  const displayed = full || showAll ? items : items.slice(0, visibleOpportunityLimit);
  return <div className={full ? 'energy-opportunities' : 'drawer-energy-opportunities'}>{displayed.map(item => {
    const theme = analysis.themes.find(entry => entry.id === item.themeId);
    if (!theme) return null;
    const evidence = item.evidenceThemeIds.flatMap(id => analysis.themes.filter(entry => entry.id === id && entry !== theme));
    const scenario = item.targetScenario;
    const aiCheck = checkWording(ai('theme', theme.id, 'verification') || ai('theme', theme.id, 'evidenceReading') || ai('theme', theme.id) || '');
    const check = aiCheck || item.check;
    const basis = comparisonPeriod(theme.periodLabel);
    const explanation = driver(theme) + (theme.kind === 'benchmark' ? pretty(theme.conclusion) : '');
    const reference = scenario && <>按{scenario.periodLabel ?? '本期'}业务量 {displayMetric(scenario.output, scenario.outputUnit)} 估算，达到目标强度时，用能量比同期实际用量少 {displayMetric(scenario.amount, scenario.unit)}。措施实施后，在可比工况下实测节能量。</>;
    const trialCondition = ai('theme', theme.id, 'trialCondition');
    const trialMeasure = ai('theme', theme.id, 'trialMeasure');
    const trialEvaluation = ai('theme', theme.id, 'trialEvaluation');
    const trialDecision = ai('theme', theme.id, 'trialDecision');
    const hasTrial = trialCondition && trialMeasure && trialEvaluation;
    if (!full) return <BalanceOpportunityCard key={item.themeId} item={item} theme={theme}
      check={item.check}
      explanation={explanation} reference={reference}/>;
    const sourceLabels = [...new Set([theme, ...evidence].map(entry =>
      entry.kind === 'benchmark' ? '能效对标与适用目标' : '能源消费和运营数据'))];
    return <section className="card" key={item.themeId}>
      <div className="detail-head"><h4>{item.title}</h4><span className="tag">{item.status === '待补现场证据' ? '原因待核实' : item.status}</span></div>
      <p data-report-prose="">{basis} · {explanation}</p>
      {item.presentation?.focus && <p>重点核查方向 · {item.presentation.focus}</p>}
      {item.presentation?.metrics.map(metric => <p key={metric.label}>{metric.label} {displayMetric(metric.value, metric.unit)}</p>)}
      <OpportunityReferences item={item}/>
      {reference && <p data-report-prose="">{reference}</p>}
      <div>
        {evidence.map(entry => <p data-report-prose="" key={entry.id}>{comparisonPeriod(entry.periodLabel)} · {driver(entry)}</p>)}
        <p><b>建议岗位 </b>{item.owner}</p><p data-report-prose=""><b>{aiCheck ? 'AI 核查建议' : '先核查'} </b>{check}</p>
        {hasTrial ? <div className="basis-block">
          <h4>AI 试验方案</h4>
          <p data-report-prose=""><b>试验前确认 </b>{trialCondition}</p>
          <p data-report-prose=""><b>小范围试验 </b>{trialMeasure}</p>
          <p data-report-prose=""><b>与基准对照 </b>{trialEvaluation}</p>
          {trialDecision && <p data-report-prose=""><b>根据结果决定下一步 </b>{trialDecision}</p>}
        </div> : <>
          <h4>基础措施与复测</h4>
          <p data-report-prose=""><b>实施前提 </b>{item.condition}</p><p data-report-prose=""><b>可考虑的措施 </b>{item.measure}</p><p data-report-prose=""><b>复测方法 </b>{item.evaluation}</p>
        </>}
        <p><b>记录来源 </b>{sourceLabels.join('、')}</p>
      </div>
    </section>;
  })}{!full && items.length > visibleOpportunityLimit && <button type="button" className="energy-analysis-button" aria-expanded={showAll}
    onClick={() => setShowAll(!showAll)}>{showAll ? '收起其他机会' : `查看全部机会（${items.length} 项）`}</button>}</div>;
}

function AllocationReview({ diagnosis }: { diagnosis: BalanceDiagnosis }) {
  const analysis = diagnosis.analysis!;
  const reviewIds = new Set(analysis.allocationReviewThemeIds ?? []);
  const rows = analysis.themes.filter(theme => reviewIds.has(theme.id));
  if (!rows.length) return null;
  return <section className="energy-observations">
    <Heading icon="layers" title="能源去向核查"/>
    {rows.map(theme => <div key={theme.id}>
      <p>{comparisonPeriod(theme.periodLabel)} · {driver(theme)}{theme.findingIds.length ? ' · 正式发现' : ''}</p>
      <p data-report-prose="">{theme.check} {theme.limitation}</p></div>)}
  </section>;
}

function Observations({ diagnosis }: { diagnosis: BalanceDiagnosis }) {
  const rows = diagnosis.observations ?? [];
  if (!rows.length) return null;
  return <section className="card energy-observations">
    <Heading icon="leaf" title="本期重要观察" meta={rows.length + ' 项'} />
    {rows.map(({ object, finding }) => {
      const basis = finding.triggerBasis && ({ 'previous-month': '环比', 'prior-year': '同比', 'annual-comparable': '年度同期', target: '对标', 'valid-month-average': '有效月均值', allocation: '分配差额', recorded: '本期记录' }[finding.triggerBasis]);
      return <p data-report-prose="" key={finding.findingId}><b>{[object, finding.title, basis].filter(Boolean).join(' · ')} </b>{pretty(finding.judgement)}</p>;
    })}
  </section>;
}

function ConsumptionComparison({ finding }: { finding: NonNullable<BalanceDiagnosis['highlights'][number]['reportFindings']>[number] }) {
  const comparison = finding.consumptionComparison;
  if (!comparison) return null;
  const prior = comparison.previous;
  return <p data-report-prose="">有效月样本 {comparison.sampleCount} 个月（含{comparison.month}月）。
    {prior && <> {comparison.month}月较{prior.month}月消费量变化 {prior.amountChange > 0 ? '+' : ''}{displayMetric(prior.amountChange, prior.unit)}
      {prior.percentChange === null ? '（基期为零，变化率不可计算）' : `（${displayMetric(prior.percentChange, '%')}）`}。</>}
  </p>;
}

function findingSummary(diagnosis: BalanceDiagnosis) {
  const count = diagnosis.findingCount ?? diagnosis.highlights.reduce((total, item) => total + (item.reportFindings?.length ?? 0), 0);
  return `${diagnosis.highlights.length} 个对象 · ${count} 项正式发现`;
}

export function ThemeDrawer({diagnosis:d,onQuestion,onInvestigate,disabled,version,cutoff,modelConfigured}:{diagnosis:BalanceDiagnosis;modelConfigured?:boolean;cutoff?:string;version?:DiagnosisVersion;disabled:boolean;onQuestion:(q:string)=>void;onInvestigate?:Investigate}) {
  const a=d.analysis!, t=a.themes.find(t=>t.id===a.primaryThemeId);
  const [selectedThemeId, setSelectedThemeId] = useState('');
  const [investigation, setInvestigation] = useState<{ themeId?: string; status: string; message: string }>();
  const opportunities = a.optimizationOpportunities ?? [];
  const selected = opportunities.find(item => item.themeId === selectedThemeId) ?? opportunities[0];
  const activeInvestigation = investigation?.themeId === selected?.themeId ? investigation : undefined;
  const pending = investigation?.status === 'pending';
  const canInvestigate = Boolean(selected || (onInvestigate && modelConfigured && hasBalanceReport(d)));
  async function investigate() {
    if (!canInvestigate || pending || disabled) return;
    const themeId = selected?.themeId;
    if (!onInvestigate) {
      if (selected) onQuestion(balanceOpportunityQuestion(selected));
      return;
    }
    setInvestigation({ themeId, status: 'pending', message: themeId ? '正在深度研判当前机会…' : '正在深度研判本轮结果…' });
    try {
      setInvestigation({ themeId, ...await onInvestigate(themeId) });
    } catch (error) {
      setInvestigation({ themeId, status: 'fallback', message: error instanceof Error ? error.message : '研判未完成，请重试。' });
    }
  }
  const ai = balanceNarrative(version);
  const judgmentThemeIds = selected ? [selected.themeId] : new Set([
    ...(t ? [t.id] : []),
    ...a.themes.map(theme => theme.id),
  ]);
  const themeJudgment = [...judgmentThemeIds].flatMap(id => {
    const theme = a.themes.find(item => item.id === id);
    if (!theme) return [];
    const hypothesis = checkWording(ai('theme', id, 'interpretation') ?? '')
      .replace(/^(?:仍)?待核实的原因假设是[：:]\s*/, '');
    const verification = checkWording(ai('theme', id, 'verification') ?? '');
    const next = verification !== hypothesis ? verification : '';
    const reading = selected && (hypothesis || next) ? ''
      : checkWording(ai('theme', id, 'evidenceReading') || ai('theme', id, 'priorityReason') || ai('theme', id) || '');
    if (!reading && !hypothesis && !next) return [];
    return [{
      subject: theme.object + ' · ' + comparisonPeriod(theme.periodLabel),
      reading,
      hypothesis,
      next,
    }];
  })[0];
  const findingJudgment = d.highlights.flatMap(({ object, reportFindings }) =>
    (reportFindings ?? []).map(finding => ({ object, finding, text: ai('finding', finding.findingId) }))).find(item => item.text);
  const judgment = themeJudgment ?? (!selected && findingJudgment && {
    subject: findingJudgment.object + ' · ' + findingJudgment.finding.title,
    reading: findingJudgment.text,
    hypothesis: undefined,
    next: ai('action', findingJudgment.finding.findingId, 'method'),
  });
  const trialCondition = selected && ai('theme', selected.themeId, 'trialCondition');
  const trialMeasure = selected && ai('theme', selected.themeId, 'trialMeasure');
  const trialEvaluation = selected && ai('theme', selected.themeId, 'trialEvaluation');
  const trialDecision = selected && ai('theme', selected.themeId, 'trialDecision');
  const hasTrial = trialCondition && trialMeasure && trialEvaluation;
  const opportunityAnalysis = a.optimizationOpportunities !== undefined;
  const hasOpportunities = opportunities.length > 0;
  return <section className="energy-theme optimization-result" aria-label="当前分析结果">
    {!hasOpportunities && <div className="energy-lead drawer-energy-lead">
      <header className="drawer-conclusion-meta"><span><BalanceDrawerIcon name="idea"/> 本轮结论</span>
        {t && <small>{comparisonPeriod(t.periodLabel)}</small>}</header>
      <h3>{t ? headline(t, true) : '本期可用数据不足'}</h3>
      {opportunityAnalysis && <p>{opportunityEmptyMessage(d)}</p>}
      {!opportunityAnalysis && t && t.metrics.length > 0 && <section aria-label="关键指标" className="drawer-energy-evidence">
        <span className="drawer-scope-label">{t.object}</span>
        <ThemeMetrics theme={t} drawer/>
      </section>}
    </div>}
    {hasOpportunities && <section><Heading icon="leaf" title="能效优化机会" meta={opportunities.length+' 项'}/>
      <OptimizationOpportunities diagnosis={d} version={version}/>
    </section>}
    {t && !hasOpportunities && t.primaryChart !== 'metrics' && !(t.kind === 'allocation' && a.allocationReviewThemeIds?.includes(t.id)) &&
      <details className="drawer-analysis-detail"><summary>查看{t.metric}分析图</summary><ThemeChart theme={t} drawer/></details>}
    {t && !opportunityAnalysis && <Actions version={version} diagnosis={d}/>}
    {!t && <h4>补充数据后可开展的分析</h4>}{!t && d.review?.gaps.map(g=><p key={g.label}>{g.label} · {g.action}</p>)}
    <section className={`${judgmentStyles.result} ${judgmentStyles.scenarioPanel}`} aria-label="AI智能研判">
      <header className={judgmentStyles.investigationHeader}>
        <BalanceDrawerIcon name="assistant"/><strong>AI智能研判</strong>
        <small>{modelConfigured || judgment || hasTrial ? '分析能效提升空间，辅助能源平衡与运行优化' : 'AI 模型未配置'}</small>
        {canInvestigate && <button type="button" disabled={disabled || pending} onClick={() => void investigate()}>
          {pending ? '研判中…' : '深度研判'}
        </button>}
      </header>
      {opportunities.length > 1 && <label className={judgmentStyles.investigationTarget}>研判对象
        <select value={selected?.themeId} disabled={disabled || pending} onChange={event => setSelectedThemeId(event.target.value)}>
          {opportunities.map(item => <option key={item.themeId} value={item.themeId}>{item.title}</option>)}
        </select>
      </label>}
      {(activeInvestigation || (cutoff && (judgment || hasTrial))) && <div className={judgmentStyles.efficiencyJudgmentMeta}>
        {activeInvestigation && <p role="status">{activeInvestigation.message}</p>}
        {cutoff && <small>取数时间 {cutoff}</small>}
      </div>}
      {judgment || hasTrial ? <div className={`${judgmentStyles.judgmentReading} ${judgmentStyles.efficiencyJudgmentReading}`}>
        {!selected && judgment && <p><b>{judgment.subject}</b></p>}
        {judgment?.reading && <p data-indent>{checkWording(judgment.reading)}</p>}
        {judgment?.hypothesis && judgment.hypothesis !== judgment.reading && <p data-indent><b>优先验证</b> {judgment.hypothesis}</p>}
        {judgment?.next && judgment.next !== judgment.reading && <p data-indent><b>核查与判断</b> {checkWording(judgment.next)}</p>}
        {hasTrial && <>
          <p data-indent><b>试行条件与做法</b> {trialCondition} {trialMeasure}</p>
          <p data-indent><b>复测与后续决定</b> {trialEvaluation}{trialDecision && <> {trialDecision}</>}</p>
        </>}
      </div> : null}
    </section></section>;
}

export function ThemeReport({diagnosis:d,scope,period,version,cutoff,idPrefix='',analysisId}:BalanceReportProps & {idPrefix?:string}) {
  const a=d.analysis!, primary=a.themes.find(t=>t.id===a.primaryThemeId);
  const opportunityAnalysis = a.optimizationOpportunities !== undefined;
  const ai=balanceNarrative(version);
  const opportunities = a.optimizationOpportunities ?? [];
  const topicIds = new Set([...a.topicIds, ...opportunities.filter(item => ai('theme', item.themeId, 'interpretation')).map(item => item.themeId)]);
  const topics=[...topicIds].flatMap(id=>a.themes.filter(t=>t.id===id));
  const linked=new Set([a.primaryThemeId,...a.topicIds,...a.themes.filter(t=>t.basis==='annual-comparable' && ai('theme',t.id,'evidenceReading')).map(t=>t.id),...Object.values(a.topicEvidenceThemeIds ?? {}).flat(),
    ...(a.optimizationOpportunities ?? []).flatMap(item=>item.evidenceThemeIds), ...(a.allocationReviewThemeIds ?? [])]);
  const comparison = primary && a.themes.find(theme => theme.objectId === primary.objectId && theme.metricId === primary.metricId && theme.decomposition);
  if (comparison) linked.add(comparison.id);
  const evidence=a.themes.filter(t=>linked.has(t.id)||t.findingIds.length||t.observationIds.length);
  const evidenceAnchors = new Map(evidence.map((theme, index) => [theme.id, `${idPrefix}evidence-item-${index}`]));

  const findings=d.highlights.flatMap(h=>(h.reportFindings ?? []).map(f=>({object:h.object,id:h.objectId,f})));
  const matches=(t:BalanceTheme)=>findings.filter(({id,f})=>id===t.objectId && f.findingId && t.findingIds.includes(f.findingId) && t.basis===f.triggerBasis);
  const represented=new Set(topics.flatMap(t=>matches(t).map(({f})=>f.findingId)));
  const evidenceObjects=[...new Set(evidence.map(t=>t.object))];
  const sections=[
    <><div className="energy-lead"><small>系统分析 · 本期核心判断</small><h3>{primary ? headline(primary) : '本期可用数据不足'}</h3><p data-report-prose="">{primary ? driver(primary)+' '+attribution(primary) : a.selectionReason}</p></div>
      {opportunityAnalysis && <section className="card report-opportunity-summary" aria-label="能效优化机会">
        <h3>能效优化机会 · {opportunities.length} 项</h3>
        {opportunities.length === 0 && <p data-report-prose="">{opportunityEmptyMessage(d)}</p>}
        {opportunities.map(item => {
          const basis = evidence.find(theme => theme.id === item.themeId);
          const metric = basis?.metrics.at(-1);
          const reason = ai('theme', item.themeId, 'priorityReason');
          const aiCheck = checkWording(ai('theme', item.themeId, 'verification') || ai('theme', item.themeId, 'evidenceReading') || ai('theme', item.themeId) || '');
          return <div className="basis-block" key={item.themeId}>
            <h4>{item.title}</h4>
            <p>{item.status}{basis && ` · ${comparisonPeriod(basis.periodLabel)}`}
              {metric?.value != null && ` · ${metric.label} ${displayMetric(metric.value, metric.unit)}`}</p>
            {reason && <p data-report-prose=""><b>AI 评估理由 </b>{reason}</p>}
            <p data-report-prose=""><b>{aiCheck ? 'AI 核查建议' : '先核查'} </b>{aiCheck || item.check}
              {basis && <>{' '}<a href={`#${evidenceAnchors.get(basis.id)}`} onClick={event => {
                event.preventDefault();
                const target = document.getElementById(event.currentTarget.hash.slice(1));
                target?.focus({ preventScroll: true });
                target?.scrollIntoView?.({ block: 'start' });
              }}>查看依据</a></>}
            </p>
          </div>;
        })}
      </section>}
      {primary && <><p>{primary.object} · {comparisonPeriod(primary.periodLabel)}</p><ThemeMetrics theme={primary}/>{primary.primaryChart!=='metrics' && <ThemeChart theme={primary}/>}</>}
      <p>{findingSummary(d)} · {d.observations?.length ?? 0} 项重要观察。</p>{findings.length>0 && <div className="card"><h3>本期综合研判</h3>{findings.map(({object,f})=><div key={f.findingId}><p data-report-prose="">{object} · {pretty(f.judgement)}</p><ConsumptionComparison finding={f}/></div>)}{evidence.filter(t=>t.kind==='allocation' && t!==primary).map(t=><p data-report-prose="" key={t.id}>{driver(t)}</p>)}</div>}</>,
    <>{d.reportContext?.source && <p data-report-prose="">{d.reportContext.source}</p>}
      {d.reportContext?.coverage && <p data-report-prose="">{d.reportContext.coverage}</p>}
      {!!d.review?.gaps.length && <div className="card"><h3>数据限制与补充记录</h3>{d.review.gaps.map(({ label, action }, index) =>
        <p key={index} data-report-prose=""><b>{label}。 </b>{action}</p>)}</div>}
      {evidenceObjects.map(object=><section className="card energy-evidence" key={object}><h3>{object}</h3>
      {evidence.filter(t=>t.object===object).map(t=><div className="basis-block" key={t.id} id={evidenceAnchors.get(t.id)} tabIndex={-1}><h4>{t.metric} <small>{comparisonPeriod(t.periodLabel)}</small></h4>
        {t.id===primary?.id ? <p data-report-prose="">本项的比较结果见「综合分析摘要」。{attribution(t)}</p> : linked.has(t.id) && (topics.includes(t) || t.decomposition) ? <ThemeChart theme={t}/> : <p data-report-prose="">补充比较 · {pretty(t.conclusion)}</p>}
        {t.kind==='allocation' && t.trend && <><TrendFigure {...t.trend} year={t.period.year}/><p data-report-prose="">{driver(t)}</p></>}
        {!!t.energyChanges?.length && <table className="tasks"><thead><tr>{['能源品种','基期用量','本期用量','折标变化'].map(s=><th key={s}>{s}</th>)}</tr></thead>
          <tbody>{t.energyChanges.map(e=><tr key={e.energyId}><td>{e.name}</td><td>{displayMetric(e.previous,e.unit)}</td><td>{displayMetric(e.current,e.unit)}</td><td>{displayMetric(e.standardCoalChange,'tce')}</td></tr>)}</tbody></table>}
        {ai('theme',t.id,'evidenceReading') && <div className="basis-block">
          <p data-report-prose=""><b>AI 数据解读 </b>{ai('theme',t.id,'evidenceReading')}</p>
          <ComparableEvidence theme={t}/>
        </div>}
      </div>)}</section>)}<Observations diagnosis={d}/>{!evidence.length && <p data-report-prose="">{a.selectionReason}</p>}</>,
    <>{topics.map(t=>{
      const hits=matches(t);
      return <section className="diagnosis-card detail-card" key={t.id}><div className="detail-head"><h3>{t.object} · {hits[0]?.f.title || t.metric}</h3><span className="tag">{hits.length?'正式发现':t.id===primary?.id?'首要分析主题':'重点专题'}</span></div>
        <p data-report-prose="" className="diagnosis-judgment"><strong>核心研判</strong> {driver(t)}</p>
        <div className="fact-strip">{t.metrics.map(m=><span key={m.label}>{m.label} {displayMetric(m.value,m.unit)}</span>)}</div>
        <div className="reason-layout"><div className="reason-main"><h4>专题分析</h4><p data-report-prose="">{comparisonPeriod(t.periodLabel)} · {pretty(t.conclusion)} {attribution(t)}</p>
          {!ai('theme',t.id,'evidenceReading') && <ComparableEvidence theme={t}/>}
          {ai('theme',t.id,'interpretation') ? <div className="basis-block">
            <h4>AI 专题研判</h4>
            <p data-report-prose=""><b>待核实的原因 </b>{ai('theme',t.id,'interpretation')}</p>
            <p data-report-prose=""><b>现场怎么判断 </b>{ai('theme',t.id,'verification')}</p>
          </div> : ai('theme',t.id) && ai('theme',t.id) !== ai('theme',t.id,'evidenceReading') && <p data-report-prose=""><b>AI 解读 </b>{checkWording(ai('theme',t.id) || '')}</p>}
          {hits.map(({f})=><div key={f.findingId}>
            {ai('finding',f.findingId) && <p data-report-prose=""><b>AI 解读 </b>{pretty(ai('finding',f.findingId)!)}</p>}
            {[...(f.analysis ?? []),f.hypothesis].filter(Boolean).map((line,i)=><p data-report-prose="" key={i}>{pretty(line!)}</p>)}
          </div>)}
          {(a.topicEvidenceThemeIds?.[t.id] ?? []).map(id=>{const r=a.themes.find(x=>x.id===id);return r && <p data-report-prose="" key={id}>{comparisonPeriod(r.periodLabel)} · {driver(r)}</p>;})}</div>
          <aside className="evidence-aside"><h4>数据能说明什么</h4><p data-report-prose="">{hits[0]?.f.limitation || t.limitation}</p></aside></div>
        <p data-report-prose="" className="verification-line"><b>{version?.period?.grain === 'year' && ai('action',hits[0]?.f.findingId,'method') ? 'AI 推荐核查方向' : '接下来怎么核查'} </b>{(version?.period?.grain === 'year' ? ai('action',hits[0]?.f.findingId,'method') : undefined) || hits[0]?.f.verification || t.check}</p></section>;
    })}
      {findings.filter(({f})=>!represented.has(f.findingId)).map(({object,id,f})=><section key={f.findingId} className="detail-card"><div className="detail-head"><h3>{object} · {f.title}</h3><span className="tag">正式发现</span></div><p data-report-prose="" className="diagnosis-judgment">{pretty(f.judgement)}</p>
        {[...new Set([ai('object',id),ai('finding',f.findingId)].filter(Boolean))].map(s=><p data-report-prose="" key={s}><b>AI 解读 </b>{pretty(s!)}</p>)}
        {[...new Set([...(f.analysis ?? []),f.hypothesis,f.limitation].filter(Boolean))].map(s=><p data-report-prose="" key={s}>{pretty(s!)}</p>)}
        {version?.period?.grain === 'year' && ai('action',f.findingId,'method')
          ? <p data-report-prose=""><b>AI 推荐核查方向 </b>{ai('action',f.findingId,'method')}</p>
          : f.verification && <p data-report-prose="">{pretty(f.verification)}</p>}</section>)}
      {!topics.length && !d.highlights.length && <p data-report-prose="">{a.selectionReason}</p>}</>,
    opportunityAnalysis ? <><OptimizationOpportunities diagnosis={d} full version={version}/><AllocationReview diagnosis={d}/></>
      : <Actions version={version} diagnosis={d} full/>,

  ];
  return <article data-analysis-id={version?.analysisId ?? analysisId} data-revision={version?.revision ?? 0} className="balance-diagnosis-report report energy-theme energy-report" data-word-page-numbers="" data-word-compact="" data-word-formal="">
    <header className="hero"><span className="hero-icon"><BalanceDrawerIcon name="report"/></span><div className="hero-body"><h1>能效平衡与优化分析报告</h1><p className="meta">{scope} · {period} · 数据审核状态待核实{cutoff && !['未记录', '待数据源提供'].includes(cutoff) && ' · 取数时间 '+cutoff} · {balanceReportState(version)}</p></div></header>
    {analysisChapters.map(([id,label],i)=><section className="report-section" key={id} id={idPrefix+id} tabIndex={-1}><h2 className="sec-title"><span className="no">{String(i+1).padStart(2,'0')}</span>{label}</h2>{sections[i]}</section>)}
    <footer className="report-footer">能效平衡与优化分析报告 · {period}</footer></article>;
}
