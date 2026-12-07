import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';
import { BalanceAiText } from './BalanceAiText';
import { analysisChapters, ThemeReport } from './BalanceThemeContent';
import { balanceNarrative } from '../../modules/energy-efficiency/balanceNarrative';
import type { ReactNode } from 'react';
import { balanceAllocationRows, type BalanceDiagnosis, type BalanceFacts, type BalanceHighlight, type BalanceReportFinding } from '../../modules/energy-efficiency/balanceAiContract';
import { balanceResultFocus, displayMetric, metricNumber } from './balanceResultFocus';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';

const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const amountFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function ReportBars({ title, unit, rows, signed = false, digits }: {
  title: string; unit: string; rows: Array<{ label: string; value: number; tone?: 'net' | 'positive' | 'negative' | 'neutral' }>; signed?: boolean; digits?: number;
}) {
  const extent = Math.max(...rows.map((row) => Math.abs(row.value))) || 1;
  const labelFormat = digits === undefined ? undefined : new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: digits, minimumFractionDigits: digits, signDisplay: signed ? 'exceptZero' : 'auto',
  });
  return <figure className="balance-report-chart" data-unsigned={signed ? undefined : ''}>
    <figcaption>{title} <span>单位 {unit}</span></figcaption>
    <ul>
      {rows.map(({ label, value, tone }) => <li key={label}>
        <span>{label}</span>
        <div className="balance-report-axis" aria-hidden="true">
          <span className={`balance-report-bar${value < 0 ? ' is-negative' : ''}${tone ? ` report-bar-${tone}` : ''}`} style={{ width: `${Math.abs(value) / extent * (signed ? 50 : 100)}%` }} />
        </div>
        <strong>{labelFormat?.format(value) ?? (signed ? format.format(value) : metricNumber(value, unit))}</strong>
      </li>)}
    </ul>
  </figure>;
}

export interface BalanceReportProps {
  analysisId?: string;
  version?: DiagnosisVersion;
  title: string;
  scope: string;
  period: string;
  cutoff: string;
  generatedAt: string;
  diagnosis: BalanceDiagnosis;
  facts?: BalanceFacts;
}

const chapters = [
  { id: 'overview', label: '诊断摘要' },
  { id: 'evidence', label: '分析依据与结果' },
  { id: 'diagnostics', label: '重点问题诊断' },
  { id: 'actions', label: '优化措施与实施路径' },
] as const;

function reportFindings(item: BalanceHighlight): BalanceReportFinding[] {
  if (item.reportFindings?.length) return item.reportFindings;
  return [{
    title: item.issue, judgement: item.conclusion, facts: [item.ruleEvidence || item.evidence],
    priority: 'follow-up', owner: '对应业务人员', action: item.action,
    verification: '补齐当前工况或可比期间的数据后，重新核对规则异常。',
    limitation: item.limitation, method: [], sourceIds: [], decomposition: item.decomposition,
  }];
}

function reportEntries(diagnosis: BalanceDiagnosis, facts?: BalanceFacts) {
  const { primary, others } = balanceResultFocus(diagnosis, facts);
  return (primary ? [primary, ...others] : others).flatMap((item, index) => reportFindings(item).map((finding, subindex) => ({
    group: index, objectId: item.objectId, id: `finding-${index}-${subindex}`, object: item.object, finding,
  })));
}

// eslint-disable-next-line react-refresh/only-export-components
export function balanceReportNavigation(diagnosis: BalanceDiagnosis, facts?: BalanceFacts) {
  if (diagnosis.analysis) return analysisChapters.map(([id,label],i)=>({id,label,number:String(i+1),sub:false}));
  const entries = reportEntries(diagnosis, facts);

  return chapters.flatMap((chapter, index) => {
    const links = [{ ...chapter, number: String(index + 1), sub: false }] as Array<{ id: string; label: string; number?: string; sub: boolean }>;
    if (chapter.id === 'evidence') {
      if (diagnosis.observations?.length) links.push({ id: 'observations', label: '本期重要观察', sub: true });
      links.push({ id: 'trends', label: '趋势与覆盖范围', sub: true });
      if (facts?.period.grain === 'year' && (diagnosis.annualComparison || diagnosis.findingCount === undefined)) links.push({ id: 'decomposition', label: '2.2 综合能耗变化分解', sub: true });
    }
    if (chapter.id === 'diagnostics') entries.filter((e,i)=>i===0 || e.group!==entries[i-1].group).forEach(({ id, object }, itemIndex) => {
      links.push({ id, label: `3.${itemIndex + 1} ${object}`, sub: true });
    });
    return links;
  });
}

type Trend = NonNullable<BalanceReportFinding['trend']>;
export function FindingTrend({ finding, siblings, year }: { finding: BalanceReportFinding; siblings: BalanceReportFinding[]; year?: number }) {
  if (!finding.trend) return null;
  const consumption = finding.category === 'consumption';
  const related = consumption ? siblings.filter(item => sameSeries(finding, item)) : [finding];
  return <TrendFigure {...finding.trend} year={year} average={consumption ? finding.metrics?.[1]?.value ?? undefined : undefined}
    markedMonths={related.flatMap(item => item.affectedMonths ?? [])} />;
}

function sameSeries(a: BalanceReportFinding, b: BalanceReportFinding) {
  return a.category === b.category && a.trend?.title === b.trend?.title && a.trend?.unit === b.trend?.unit
    && JSON.stringify(a.trend?.points) === JSON.stringify(b.trend?.points)
    && JSON.stringify(a.sourceIds) === JSON.stringify(b.sourceIds);
}

export function TrendFigure({ title, unit, points, focusMonth, average, year, markedMonths = [] }: Trend & {
  average?: number; year?: number; markedMonths?: number[];
}) {
  if (!points.length) return null;
  const marked = new Set([...markedMonths, ...(focusMonth ? [focusMonth] : [])]);
  const minimum = Math.min(...points.map((point) => point.value));
  const maximum = Math.max(...points.map((point) => point.value));
  const range = maximum - minimum;
  const scale = range || Math.max(Math.abs(maximum) * .12, 1);
  const bottom = minimum - scale * .16;
  const top = maximum + scale * .16;
  const monthSpan = points.at(-1)!.month - points[0].month;
  const coordinates = points.map(({ month, value }) => ({
    month, value, x: 58 + (monthSpan ? 345 * (month - points[0].month) / monthSpan : 172),
    y: 136 - (value - bottom) / (top - bottom || 1) * 113,
  }));
  const highlighted = points.filter(point => marked.has(point.month));
  return <figure className="report-trend-figure" aria-label={title} data-unsigned="">
    <figcaption>{title} <span>{year ? year + '年' : ''}{points[0].month}—{points.at(-1)!.month}月 · {unit}</span></figcaption>
    {average !== undefined && <p className="trend-legend"><span className="trend-actual-key" />实际消费 <span className="trend-average-key" />有效月均值 {displayMetric(average, unit)}</p>}
    <svg className="report-trend-svg" viewBox="0 0 430 164" aria-hidden="true">
      {[0, .5, 1].map((ratio) => <g key={ratio}>
        <line x1="55" x2="405" y1={136 - 113 * ratio} y2={136 - 113 * ratio} stroke="#e1ebe7" />
        <text x="49" y={140 - 113 * ratio} textAnchor="end">{(bottom + (top - bottom) * ratio).toLocaleString('zh-CN', { maximumFractionDigits: 3 })}</text>
      </g>)}
      {average !== undefined && <line x1="55" x2="405" y1={136 - (average-bottom)/(top-bottom)*113}
        y2={136 - (average-bottom)/(top-bottom)*113} stroke="#78978c" strokeDasharray="5 4" />}
      {coordinates.slice(1).map((point, index) => {
        const previous = coordinates[index];
        return point.month === previous.month + 1 && <line key={point.month} x1={previous.x} y1={previous.y} x2={point.x} y2={point.y} stroke="#0b9b70" strokeWidth="2.5" />;
      })}
      {coordinates.map(({ month, value, x, y }, index) => <g key={month}>
        <circle cx={x} cy={y} r={marked.has(month) ? 5 : 3} fill={marked.has(month) ? '#fbe1b8' : '#fff'} stroke={marked.has(month) ? '#ad681e' : '#0b9b70'} strokeWidth="2" />
        {(marked.has(month) || points.length <= 6 || index === 0 || index === points.length - 1 || index % 2 === 0)
          && <text x={x} y="157" textAnchor="middle">{month}月</text>}
        {(marked.has(month) || points.length <= 3 || index === points.length - 1) && <text x={x} y={y - 9} textAnchor="middle" className="trend-value">{value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</text>}
      </g>)}
    </svg>
    {highlighted.length > 0 && <p className="trend-markers">{average !== undefined && '异常月份 · '}{highlighted.map(point => point.month + '月 ' + displayMetric(point.value, unit)
      + (average ? '（' + displayMetric((point.value / average - 1) * 100, '%') + '）' : '')).join('　·　')}</p>}
    <ul className="report-chart-readings" aria-label={`各月数值，单位 ${unit}`}>
      {points.map(({ month, value }) => <li key={month}><span>{month} 月</span><span className="balance-report-bar" style={{ width: `${Math.min(100, Math.abs(value) / (Math.max(...points.map(({ value: point }) => Math.abs(point))) || 1) * 100)}%` }} /><strong>{value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</strong></li>)}
    </ul>
  </figure>;
}

export function BalanceObservations({ diagnosis, compact, year, version }: { version?:DiagnosisVersion; diagnosis: BalanceDiagnosis; compact?: boolean; year?: number }) {
  const ai=balanceNarrative(version);
  if (!diagnosis.observations?.length) return null;
  const annual=diagnosis.annualComparison;
  function repeatedAnnualBars(object:string,finding:BalanceReportFinding) {
    const bars=finding.bars;
    if (!annual || object!==annual.object || bars?.title!=='年度同期规模与强度贡献' || bars.unit!=='tce') return false;
    const values=[annual.decomposition.scale,annual.decomposition.intensity,annual.decomposition.net];
    return bars.rows.length===values.length && bars.rows.every((row,i)=>Math.abs(row.value-values[i])<1e-8);
  }
  return <section className="balance-observations"><h3>本期重要观察 <small>{diagnosis.observations.length} 项 · 不计入异常数量</small></h3>
    <div className={'trend-grid balance-card-grid'+(!compact && diagnosis.observations.some(({finding})=>(finding.facts.join('').length+(finding.analysis??[]).join('').length)>160)?' observation-long':'')}>{diagnosis.observations.map(({object, finding}) =>
      <article className="card observation-card" key={finding.findingId}><h4>{object} · {finding.title}</h4>
        <p data-report-prose="">{finding.judgement.replace(/-?\d+\.\d{3,}%/g, value => Number.parseFloat(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%')}</p>
        {ai('observation',finding.findingId) && <p data-report-prose=""><BalanceAiText text={ai('observation',finding.findingId)} /></p>}
        {!compact && <p data-report-prose=""><BalanceAiText text={ai('observation',finding.findingId,'followUp')} fallback={finding.action} /></p>}
        {compact && finding.category === 'allocation' && finding.metrics?.[2] && <strong>{finding.metrics[2].label} {displayMetric(finding.metrics[2].value, finding.metrics[2].unit)}</strong>}
        {!compact && <>{finding.trend && <TrendFigure {...finding.trend} year={year} />}
          {finding.bars && !repeatedAnnualBars(object,finding) && <ReportBars {...finding.bars} signed={finding.bars.rows.some(r=>r.value<0)} />}
          {[...new Set([...finding.facts,...(finding.analysis ?? [])])].filter(line=>line!==finding.judgement).map(line=><p key={line} data-report-prose="">{line}</p>)}</>}
      </article>)}</div></section>;
}

export function BalanceDiagnosisReport({ title, scope, period, cutoff, generatedAt, diagnosis, facts, version, analysisId, idPrefix = '', onJump }: BalanceReportProps & {
  idPrefix?: string;
  onJump?: (id: string) => void;
}) {
  if (diagnosis.analysis) return <ThemeReport {...{title,scope,period,cutoff,generatedAt,diagnosis,facts,version,analysisId,idPrefix}}/>;
  const ai=balanceNarrative(version);
  const { title: headline, primary, data, metrics, explanation, annualPeriod } = balanceResultFocus(diagnosis, facts);
  const annualComparison = diagnosis.annualComparison;
  const annual = facts?.period.grain === 'year';
  const entries = reportEntries(diagnosis, facts);
  const groups = diagnosis.highlights.map((_,index)=>entries.filter(e=>e.group===index));
  const tasks = new Map<string, { entry: typeof entries[number]; titles: string[] }>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.group,entry.finding.action,entry.finding.verification]);
    const task = tasks.get(key);
    if (task) task.titles.push(entry.finding.title);
    else tasks.set(key,{entry,titles:[entry.finding.title]});
  }
  const lead = primary?.reportFindings?.[0];
  const opportunities = entries.filter(({finding})=>finding.opportunity || ai('action',finding.findingId,'measure'));
  const evaluations = opportunities.map(({group,object,finding})=>({group,object, aiEvaluation: ai('action',finding.findingId,'evaluation'), text:ai('action',finding.findingId,'evaluation')??finding.opportunity?.potential}))
    .filter((e,i,all)=>e.text && all.findIndex(x=>x.group===e.group && x.text===e.text)===i);
  const focusFinding = diagnosis.findingCount !== undefined ? primary?.reportFindings?.[0] : entries.find((entry) => entry.object === primary?.object && entry.finding.decomposition)?.finding;
  const primaryFacts = facts?.objects.find((item) => item.id === primary?.objectId);
  const intensity = primaryFacts?.intensity;
  const intensityPoints = data && intensity ? intensity.months.filter((row) =>
    (row.month === data.baseMonth || row.month === data.month) && row.output > 0)
    .map((row) => ({ month: row.month, value: row.energy / row.output })) : [];
  const allocation = entries.find(({ object }) => object === '全企业');
  const allocationTrend = allocation?.finding.trend;
  const energyTrends = entries.flatMap(({ id, group, object, finding }, index) => {
    if (!finding.trend || (lead?.trend && group === 0 && sameSeries(lead, finding)) || entries.slice(0,index).some(entry => entry.group === group && sameSeries(entry.finding, finding))) return [];
    const siblings = groups[group].map(entry => entry.finding);
    const related = siblings.filter(item => sameSeries(finding, item));
    const caption = related.length > 1 ? related.map(item => item.affectedMonths?.join('、') + '月' + item.title).join('，') + '。' + finding.action : finding.judgement;
    return [{ id, object, figure: finding.trend, caption, finding: finding as BalanceReportFinding | undefined, siblings }];
  });
  if (intensityPoints.length >= 2 && intensity) energyTrends.splice(allocationTrend ? 1 : 0, 0, {
    id: 'focus-intensity', finding: undefined, siblings: [], object: primary?.object ?? '', figure: { title: intensity.name, unit: intensity.unit, points: intensityPoints },
    caption: focusFinding?.judgement ?? '',
  });
  const trends = energyTrends.length || entries.length ? energyTrends : diagnosis.reportContext?.referenceTrends?.map(({ object, trend }, index) =>
    ({ id: `reference-${index}`, finding: undefined, siblings: [], object, figure: trend, caption: '' })) ?? [];
  const allocationRow = (facts ? balanceAllocationRows(facts) : [])
    .reduce<(NonNullable<BalanceFacts['allocations'][number]>['rows'][number]) | undefined>((largest, row) =>
      (row.unallocated > 0 || row.overAllocated > 0) && (!largest || Math.max(row.unallocatedTce, row.overAllocatedTce) > Math.max(largest.unallocatedTce, largest.overAllocatedTce)) ? row : largest, undefined);
  const gapAmount = allocationRow && (allocationRow.unallocated > 0 ? allocationRow.unallocated : allocationRow.overAllocated);
  const gapKpi = allocationRow && !!gapAmount && <div className="kpi"><span className="kicon"><BalanceDrawerIcon name="energy" /></span><dl>
    <dt className="klabel">{annual ? '年度' : '企业'}{allocationRow.name}{allocationRow.unallocated > 0 ? '待分配量' : '超分配量'}</dt>
    <dd className="kvalue">{amountFormat.format(gapAmount)} <small>{allocationRow.unit}</small></dd>
  </dl></div>;
  const readings = diagnosis.review?.readings;
  const periodState = diagnosis.reportContext?.dataState?.includes('尚未') ? diagnosis.reportContext.dataState.replace(/^模拟数据分析\s*·\s*/, '') : undefined;
  const chapter = (index: number, children: ReactNode, note?: string) => <section className="report-section" id={idPrefix + chapters[index].id} tabIndex={-1}>
    <h2 className="sec-title"><span className="no">{String(index + 1).padStart(2, '0')}</span>{chapters[index].label}</h2>
    {note && <p className="section-intro" data-report-prose="">{note}</p>}
    {children}
  </section>;

  return <article className="balance-diagnosis-report report" data-word-page-numbers data-word-compact data-word-formal>
    <header className="hero">
      <span className="hero-icon"><BalanceDrawerIcon name="report" /></span>
      <div className="hero-body"><h1>{title}</h1><p className="meta"><span>{scope}</span><span>{period}</span><span>{version?.status==='complete'?'智能综合研判':version?.status==='partial'?'部分智能研判':'基础规则诊断'}</span></p></div>
    </header>
    {chapter(0, <>
      <div className={annual && gapKpi ? 'summary balance-report-overview balance-annual-overview' : 'summary balance-report-overview'}>
        <span className="summary-symbol"><BalanceDrawerIcon name="idea" /></span>
        <div><div className="eyebrow">系统分析 · 本期核心判断</div><h3>{headline}</h3>{ai('enterprise','enterprise') && <p data-report-prose=""><BalanceAiText text={ai('enterprise','enterprise')} /></p>}
          <p className="balance-report-judgement" data-report-prose="">{explanation}</p>
          {periodState && <p data-report-prose="" className="section-intro">{periodState}。结论仅覆盖目前可核对的记录。</p>}
        </div>
        {annual && diagnosis.findingCount === undefined && gapKpi && <div className="balance-annual-kpi">{gapKpi}</div>}
      </div>
      {annualComparison && diagnosis.findingCount === undefined && <p className="section-intro">{annualComparison.object} · {annualPeriod}</p>}
      {(metrics.length > 0 || (diagnosis.findingCount === undefined && !annual && !!gapAmount)) && <div className={annualComparison ? 'kpis balance-annual-metrics' : 'kpis'}>
        {metrics.map(({ label, value, unit }, index) => <div key={label} className={`kpi${index === 2 && lead?.category !== 'consumption' && unit === '%' && (value ?? 0) > 0 ? ' warn' : ''}`}>
          <span className="kicon"><BalanceDrawerIcon name={index === 0 ? 'factory' : index === 1 ? 'layers' : 'energy'} /></span>
          <dl><dt className="klabel">{annualComparison && diagnosis.findingCount === undefined ? label : `${primary?.object} · ${label}`}</dt><dd className="kvalue">{displayMetric(value, unit)}</dd></dl>
        </div>)}
        {!annual && diagnosis.findingCount === undefined && gapKpi}
      </div>}
      <div className="two-col">
        <div className="card issue-list"><h3 className="card-title"><BalanceDrawerIcon name="target" />重点关注问题 <small>{groups.length} 个对象 · {entries.length} 项发现</small></h3>
          {entries.length ? entries.map(({ id, object, finding }) => <a className="issue-row" key={id}
            href={`#${idPrefix + id}`} onClick={onJump ? (event) => { event.preventDefault(); onJump(id); } : undefined}>
            <span className={`issue-icon${finding.priority === 'first' ? ' urgent' : ''}`}><BalanceDrawerIcon name={finding.decomposition ? 'factory' : object === '全企业' ? 'energy' : 'chart'} /></span>
            <span className="issue-main"><span className="tag">{finding.priority === 'first' ? '优先核查' : '进一步核查'}</span><strong>{object} · {finding.title}</strong>
              <small>{finding.judgement}</small></span><span aria-hidden="true" className="chev">›</span>
          </a>) : <p data-report-prose="">{diagnosis.review?.status === 'insufficient' ? '现有台账不足以形成重点问题诊断。' : '本轮没有已识别的重点问题。'}</p>}
        </div>
        {data ? <div className="card" tabIndex={-1}>
          <h3 className="card-title"><BalanceDrawerIcon name="chart" /> {primary?.object}综合能耗变化分解</h3>
          <ReportBars title={`${data.baseMonth} 月至 ${data.month} 月综合能耗变化`} unit="tce" signed rows={[
            { label: '规模贡献', value: data.scale }, { label: '强度贡献', value: data.intensity }, { label: '净变化', value: data.net },
          ]} />
          <p className="conclusion-note" data-report-prose="">{focusFinding?.judgement || '图中分解反映本轮两期用能变化。'} 现场运行原因和可实现节能量仍待验证。</p>
          {ai('chart',focusFinding?.findingId) && <p className="conclusion-note" data-report-prose=""><BalanceAiText text={ai('chart',focusFinding?.findingId)} /></p>}
        </div> : lead?.trend || lead?.bars ? <div className="card">{lead.trend ? <><FindingTrend finding={lead} siblings={primary?.reportFindings ?? []} year={facts?.period.year} />
          <p data-report-prose="" className="conclusion-note">{lead.analysis?.at(-1) || lead.facts[0]}</p>
          {ai('chart',lead.findingId) && <p data-report-prose="" className="conclusion-note"><BalanceAiText text={ai('chart',lead.findingId)} /></p>}</> : <><ReportBars {...lead.bars!} />{ai('chart',lead.findingId) && <p data-report-prose=""><BalanceAiText text={ai('chart',lead.findingId)} /></p>}</>}</div> : <div className="card"><h3 className="card-title">本轮可核对的数据</h3>
          {readings && <p>{readings.object}{readings.basis && ` · ${readings.basis}`}</p>}
          {!!readings?.rows.length && <table className="tasks balance-reading-table"><thead><tr>{!readings.basis && <th>数据期间</th>}<th>能源</th><th>已记录用量</th></tr></thead><tbody>
            {readings.rows.map((row) => <tr key={row.energy}>{!readings.basis && <td>{row.basis ?? `${row.month} 月`}</td>}<td>{row.energy}</td><td>{amountFormat.format(row.amount)} {row.unit}</td></tr>)}
          </tbody></table>}
          <p data-report-prose="">{diagnosis.review?.checks.join('，') || '本轮缺少可用于能耗变化分解的同口径数据。'}</p>
        </div>}
      </div>
    </>)}
    {chapter(1, <>{!!diagnosis.observations?.length && <div id={idPrefix + 'observations'}><BalanceObservations version={version} diagnosis={diagnosis} year={facts?.period.year} /></div>}<div id={idPrefix + 'trends'} tabIndex={-1}>
      {trends.length ? <div className="trend-grid balance-card-grid">{trends.map(({ id, object, figure, caption, finding, siblings }) => <div className="card trend" key={id}>
        <h3 className="card-title"><BalanceDrawerIcon name="chart" />{object} · {figure.title}</h3>
        {finding ? <FindingTrend finding={finding} siblings={siblings} year={facts?.period.year} /> : <TrendFigure {...figure} year={facts?.period.year} />}{caption && <p className="chart-foot" data-report-prose="">{caption}</p>}
      </div>)}</div> : <p className="section-intro" data-report-prose="">{lead?.trend ? '首要发现的趋势及核查月份见诊断摘要。' : '现有分析结果没有可用于绘制趋势的同口径数据。'}</p>}
      {diagnosis.reportContext?.coverage && <p className="section-intro" data-report-prose="">{diagnosis.reportContext.coverage}</p>}
    </div>{annual && (annualComparison || diagnosis.findingCount === undefined) && <div className="card balance-annual-decomposition" id={idPrefix + 'decomposition'} tabIndex={-1}>
      <h3 className="card-title"><BalanceDrawerIcon name="chart" />综合能耗变化分解</h3>
      {annualComparison ? <>
        <ReportBars title={`${annualComparison.object} · ${annualPeriod}`} unit="tce" signed rows={[
          { label: '规模贡献', value: annualComparison.decomposition.scale },
          { label: '强度贡献', value: annualComparison.decomposition.intensity },
          { label: '净变化', value: annualComparison.decomposition.net },
        ]} />
        <p className="conclusion-note" data-report-prose="">规模贡献按上年同期强度计算，强度贡献按本年同期业务量计算。现场原因需结合运行记录核实。</p>
      </> : <p data-report-prose="">暂无法比较本年与上年同期。请核对同一用能单元同期的用能、运营数据及折标口径。</p>}
    </div>}</>)}
    {chapter(2, <div className="details">
      {!entries.length && <p className="section-intro" data-report-prose="">{diagnosis.summary}</p>}
      {groups.map((items,index) => <section key={items[0].id} className="detail-card diagnosis-card balance-report-finding" id={idPrefix + items[0].id} tabIndex={-1}>
        <h3>3.{index+1} {items[0].object}</h3>
        {['text','hypothesis','missing','distinguish'].map(field=>ai('object',diagnosis.highlights[index].objectId,field)).filter(Boolean).map(line=><p key={line} data-report-prose=""><BalanceAiText text={line} /></p>)}
        {items.map(({id,finding},subindex)=>{
        const analysisLines = [...finding.facts.filter(line => line !== finding.judgement), ...(finding.analysis ?? []), finding.hypothesis].filter(Boolean);
        return <div key={id} id={subindex ? idPrefix+id : undefined}>
        <div className="detail-head"><h4>{finding.title}</h4><span className="tag">{finding.priority === 'first' ? '优先核查' : '进一步核查'}</span></div>
        <p data-report-prose="" className="diagnosis-judgment"><strong>核心研判</strong> {finding.judgement}</p>
        {ai('finding',finding.findingId) && <p data-report-prose=""><BalanceAiText text={ai('finding',finding.findingId)} /></p>}
        <div className={analysisLines.length ? "reason-layout" : undefined}>
          {!!analysisLines.length && <div className="reason-main">
            <h4>诊断分析</h4>
            {analysisLines.map((line,index) => <p key={index} data-report-prose="">{line}</p>)}
          </div>}
          <aside className="evidence-aside"><h4>证据边界</h4>
            {finding.limitation && <p data-report-prose="">{finding.limitation}</p>}
            {finding.businessSource && <p data-report-prose=""><b>业务来源</b> {finding.businessSource}</p>}
          </aside>
        </div>
        {finding.verification && <div className="verification-line"><b>下一步验证</b><ul>{finding.verification.split(/(?<=。)(?=若|如|当|否则)/).map((step,index) => <li key={index}>{step}</li>)}</ul></div>}</div>})}
      </section>)}
    </div>, '本章说明台账中可核实的变化、现场原因的判断边界，以及下一步核查用到的记录。')}
    {chapter(3, <>
      {!!opportunities.length && <div className="decision-grid balance-card-grid">{opportunities.map(({ id, object, finding }, index) => <section key={id} className="decision-card">
        <span className="decision-index">{String(index + 1).padStart(2, '0')} · {object}</span><h3>{finding.title}</h3>
        <p data-report-prose=""><b>先核查</b> {finding.action}</p>
        <p data-report-prose=""><b>再评估</b> <BalanceAiText text={ai('action',finding.findingId,'measure')} fallback={finding.opportunity?.measure} /> <BalanceAiText text={ai('action',finding.findingId,'prerequisite')} fallback={finding.opportunity?.condition} /></p>
      </section>)}</div>}
      {entries.length ? <div className="table-wrap">
        <table className="tasks balance-task-table"><caption>建议核查任务</caption>
          <thead><tr><th>核查对象</th><th>处置建议</th><th>责任岗位</th><th>核查内容</th><th>完成标准</th></tr></thead>
          <tbody>{[...tasks.values()].map(({entry:{ id, object, finding },titles}) => <tr key={id}>
            <td>{object} · {titles.join("、")}</td><td>{finding.priority === 'first' ? '优先核查' : '进一步核查'}</td><td><BalanceAiText text={ai('action',finding.findingId,'role')} fallback={finding.owner} /></td><td><BalanceAiText text={ai('action',finding.findingId,'records')} /> <BalanceAiText text={ai('action',finding.findingId,'method')} fallback={finding.action} /></td><td><BalanceAiText text={ai('action',finding.findingId,'completion')} fallback={finding.verification} /></td>
          </tr>)}</tbody>
        </table>
      </div> : <p data-report-prose="">请先核对数据覆盖和分析条件。具备充分依据后，可评估适用措施。</p>}
      {!!evaluations.length && <div className="impact-block">
        <h3>预期效果如何评价？</h3>
        <div className="impact-grid balance-card-grid">{evaluations.map(({group,object,text,aiEvaluation})=><div key={group+String(text)}>
          <h4>{object}</h4>
          <p data-report-prose=""><BalanceAiText text={aiEvaluation} fallback={text} /></p>
        </div>)}</div>
      </div>}
    </>, '先完成核查，再结合业务约束评估措施和验证方案。')}
    <footer className="report-footer"><span>{title}</span><span>数据审核状态 · 待核实</span></footer>
  </article>;
}

