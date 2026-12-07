import { useState, type ReactNode } from 'react';
import { budgetAmount, type calculateBudget } from '../../modules/energy-efficiency/budgetAnalysis';
import { BalanceDrawerIcon as Icon } from './BalanceDrawerIcon';
import { AnalysisRingCard } from './AnalysisRingCard';
import styles from './EnergyBudgetOverview.module.css';

type Metrics = ReturnType<typeof calculateBudget>;
type IconName = Parameters<typeof Icon>[0]['name'];
const percent = (value: number | null) => value === null ? '—' : value.toFixed(1) + '%';
const signed = (value: number) => (value > 0 ? '+' : '') + budgetAmount(value);
const carbonLimit = (metrics: Metrics) => metrics.target === null ? '请先配置年度碳预算。'
  : metrics.target === 0 ? '请核对零预算目标。'
  : metrics.carbonScope === 'unknown' ? '打开「调整目标」，核对并保存碳预算覆盖范围。'
  : metrics.missingSourceNames.length ? '请补齐这些来源的用量或核算数据后再比较预算：' + metrics.missingSourceNames.join('、') + '。'
  : metrics.sourceIssues.length ? '请核对调整目标中所选来源与对应的能源台账及排放因子。'
  : '具备同范围的全年排放结果后可比较预算。';

function Metric({ label, value, unit, icon, tone, note, action, signedValue = false }: {
  label: string; value: number | null; unit: string; icon: IconName; tone?: string;
  note?: ReactNode; action?: ReactNode; signedValue?: boolean;
}) {
  return <div className={styles.metric} data-tone={tone}>
    <dt><span className={styles.metricIcon}><Icon name={icon}/></span>{label}</dt>
    <dd>{value === null ? '—' : <>{signedValue ? signed(value) : budgetAmount(value)}<small> {unit}</small></>}</dd>
    {(note || action) && <dd className={styles.metricMeta}>{note && <span>{note}</span>}{action}</dd>}
  </div>;
}

function ForecastMetric({ metrics }: { metrics: Metrics }) {
  return <Metric label={metrics.unit === 'tCO₂e' ? metrics.complete ? '全年碳排放' : metrics.actual.length === 12 ? '全年碳排放估算' : '全年预计碳排放' : metrics.complete ? '全年实绩' : '预计全年'} icon="chart" tone="forecast"
    value={metrics.yearEnd} unit={metrics.unit}
    note={metrics.complete ? undefined : metrics.forecastRate !== null ? '预计预算执行率 ' + percent(metrics.forecastRate)
      : metrics.carbonScope === 'partial' && metrics.yearEnd !== null ? '仅含有可用数据的预算来源' : undefined} />;
}

export function EnergyBudgetSummary({ metrics, targetAction }: { metrics: Metrics; targetAction: ReactNode }) {
  const { complete, unit } = metrics;
  const carbon = unit === 'tCO₂e';
  const gap = metrics.gap ?? metrics.carbonRate?.lowerBoundOver ?? null;
  return <>
    <dl className={styles.summary} data-kind={carbon ? 'carbon' : undefined}>
      <Metric label={carbon ? '年度碳排放预算' : '年度预算'} icon="target" tone="target" value={metrics.target} unit={unit}
        note={metrics.target === null ? '未配置' : undefined} action={targetAction} />
      <Metric label={carbon ? complete ? '累计碳排放' : '累计碳排放（估算）' : metrics.firstMissingMonth === null ? '累计实际' : '缺口前连续累计'}
        icon="database" tone="actual" value={metrics.used} unit={unit}
        note={metrics.usedRate === null ? metrics.actual.length ? '截至' + metrics.actual.length + '月' : undefined : (carbon ? '累计占年度预算 ' : '已执行 ') + percent(metrics.usedRate)} />
      <ForecastMetric metrics={metrics} />
      <Metric label={carbon && metrics.carbonRate?.lowerBoundOver != null ? '预计超额下限' : gap === null ? carbon ? '年末预算差额' : '年末偏差' : gap > 0 ? (complete ? '预算超额' : carbon ? '预计超预算量' : '预计预算超额') : (complete ? '预算余量' : '预计预算余量')}
        icon="shield" tone={gap !== null && gap > 0 ? "over" : "variance"} value={gap === null ? null : Math.abs(gap)} unit={unit} note={carbon && gap !== null && gap <= 0 && metrics.target ? '占年度预算 ' + percent(-gap / metrics.target * 100) : gap === null ? undefined : metrics.status} />
    </dl>
    {(metrics.monthlyTargetState !== 'missing' || metrics.firstMissingMonth !== null) && <div className={styles.summaryNotes}>
      {metrics.monthlyTargetState !== 'missing' && <span>同期预算执行率 {metrics.periodExecutionRate === null ? '待核对' : percent(metrics.periodExecutionRate)}
        {metrics.periodVariance !== null && ' · 累计偏差 ' + signed(metrics.periodVariance) + ' ' + unit}</span>}
      {metrics.firstMissingMonth !== null && <span>
        {metrics.recorded !== null && '已记录合计 ' + budgetAmount(metrics.recorded) + ' ' + unit + '。'}完整累计待补齐 {metrics.firstMissingMonth} 月等缺漏记录。
      </span>}
    </div>}
  </>;
}

const left = 59;
const right = 756;
const top = 35;
const bottom = 261;
const columnWidth = (right - left) / 12;
const x = (index: number) => left + columnWidth * (index + .5);

function EnergyBudgetChart({ metrics, scope, year }: { metrics: Metrics; scope: string; year: number }) {
  const [activeCallout, setActiveCallout] = useState<'actual' | 'forecast' | null>(null);
  if (!metrics.actual.length) return <p className={styles.empty}>暂无{year}年度数据可用于累计趋势。</p>;
  const carbon = metrics.unit === 'tCO₂e';
  const target = !carbon || metrics.carbonScope === 'complete' ? metrics.target : null;
  const cumulativeLabel = carbon ? '累计碳排放（估算）' : '实际累计';
  const series = (rows: number[], start = 0) => rows.map(value => { start += value; return start; });
  const actual = series(metrics.actual);
  const last = actual.length - 1;
  const forecast = metrics.forecastMonths.length ? series(metrics.forecastMonths, metrics.used ?? actual[last]) : [];
  const showForecast = forecast.length > 0;
  const max = Math.max(1, target ?? 0, ...actual, ...forecast, ...metrics.actual, ...metrics.forecastMonths);
  const roughStep = max * 1.12 / 5;
  const base = 10 ** Math.floor(Math.log10(roughStep));
  const step = base * ([1, 2, 3, 5, 10].find(value => value >= roughStep / base) ?? 10);
  const y = (value: number) => bottom - (bottom - top) * value / (step * 5);
  const monthlyMax = Math.max(1, ...metrics.actual, ...metrics.forecastMonths);
  const monthlyRough = monthlyMax / 5;
  const monthlyBase = 10 ** Math.floor(Math.log10(monthlyRough));
  const monthlyStep = monthlyBase * ([1, 2, 3, 5, 10].find(value => value >= monthlyRough / monthlyBase) ?? 10);
  const monthlyY = (value: number) => bottom - (bottom - top) * value / (monthlyStep * 5);
  const ticks = Array.from({ length: 6 }, (_, index) => index * step);
  const tick = (value: number) => value >= 10000 ? formatAxis(value / 10000) + '万' : formatAxis(value);
  const linePoints = (values: number[], start = 0) => values.map((value, index) => x(start + index) + ',' + y(value)).join(' ');
  const actualLabelX = Math.max(left, x(last) - 160);
  const forecastLabelX = right - 133;
  const annual = forecast.at(-1);
  const forecastLabelY = annual === undefined ? 0 : Math.max(4, y(annual) - 65);
  const actualLabelY = Math.min(y(actual[last]) - 34, showForecast && actualLabelX + 142 > forecastLabelX ? forecastLabelY + 40 : Infinity);
  const monthly = [...metrics.actual, ...metrics.forecastMonths];
  return <figure className={styles.figure}>
    <svg className={styles.chart} viewBox="0 0 822 299" role="img" aria-label={(scope === '全企业' ? '' : scope) + (carbon ? '碳排放' : '') + '年度预算累计趋势图'}>
      <title>{`月度量、${cumulativeLabel}及预计累计`}</title><text x={left} y="16">累计量（{metrics.unit}）</text><text x={right} y="16" textAnchor="end">月度量（{metrics.unit}）</text>
      {showForecast && <rect className={styles.forecastBand} x={left + actual.length * columnWidth} y={top}
        width={forecast.length * columnWidth} height={bottom - top} />}
      {ticks.map(value => <g key={value}><line className={styles.gridLine} x1={left} x2={right} y1={y(value)} y2={y(value)} />
        <text className={styles.axis} x={left - 9} y={y(value) + 4} textAnchor="end">{tick(value)}</text><text className={styles.axis} x={right + 8} y={y(value) + 4}>{formatAxis(value / step * monthlyStep)}</text></g>)}
      {monthly.map((value, index) => <g key={index} className={styles.monthlyBar} data-forecast={index > last || undefined}>
        <rect x={x(index) - 15} y={monthlyY(value)} width="30" height={bottom - monthlyY(value)} rx="2" />
        <title>{`${index + 1}月${index > last ? '预计' : carbon ? '估算' : '实际'}月度量 ${budgetAmount(value)} ${metrics.unit}，累计 ${budgetAmount(index <= last ? actual[index] : forecast[index - actual.length])} ${metrics.unit}`}</title>
      </g>)}
      {target !== null && <g><line className={styles.targetLine} x1={left} x2={right} y1={y(target)} y2={y(target)} />
        <text className={styles.targetLabel} x={left + 9} y={y(target) - 7}>目标 {budgetAmount(target)}</text></g>}
      <polyline points={linePoints(actual)} className={styles.actualLine} />
      {showForecast && <polyline points={linePoints([actual[last], ...forecast], last)} className={styles.forecastLine} />}
      {actual.map((value, index) => <circle key={index} cx={x(index)} cy={y(value)} r="4" className={styles.actualDot}>
        <title>{`${index + 1}月${carbon ? cumulativeLabel : '累计'} ${budgetAmount(value)} ${metrics.unit}`}</title>
      </circle>)}
      {forecast.map((value, index) => <circle key={index} cx={x(last + index + 1)} cy={y(value)} r="4" className={styles.forecastDot}>
        <title>{`${index === forecast.length - 1 && (!carbon || metrics.referenceTotal === 0) ? '全年预计' : (last + index + 2) + '月预计累计'} ${budgetAmount(value)} ${metrics.unit}`}</title>
      </circle>)}
      <circle className={styles.endpointHitArea} data-kind="actual" cx={x(last)} cy={y(actual[last])} r="14" tabIndex={0}
        aria-label={`${cumulativeLabel} ${budgetAmount(metrics.used ?? actual[last])} ${metrics.unit}`}
        onMouseEnter={() => setActiveCallout('actual')} onMouseLeave={() => setActiveCallout(null)}
        onFocus={() => setActiveCallout('actual')} onBlur={() => setActiveCallout(null)} />
      {annual !== undefined && <circle className={styles.endpointHitArea} data-kind="forecast" cx={x(last + forecast.length)} cy={y(annual)} r="14" tabIndex={0}
        aria-label={`${carbon && metrics.referenceTotal > 0 ? '月度预测累计' : '预计全年'} ${budgetAmount(carbon ? annual : metrics.yearEnd ?? annual)} ${metrics.unit}`}
        onMouseEnter={() => setActiveCallout('forecast')} onMouseLeave={() => setActiveCallout(null)}
        onFocus={() => setActiveCallout('forecast')} onBlur={() => setActiveCallout(null)} />}
      {activeCallout === 'actual' && <g className={styles.actualCallout}>
        <path d={`M${actualLabelX + 140} ${actualLabelY + 22} L${x(last)} ${y(actual[last]) - 5}`} />
        <rect x={actualLabelX} y={actualLabelY} width="142" height="25" rx="5" />
        <text x={actualLabelX + 8} y={actualLabelY + 16}>{cumulativeLabel} {budgetAmount(metrics.used ?? actual[last])}</text>
      </g>}
      {activeCallout === 'forecast' && annual !== undefined && <g className={styles.forecastCallout}>
        <path d={`M${x(last + forecast.length)} ${forecastLabelY + 37} V${y(annual) - 6}`} />
        <rect x={forecastLabelX} y={forecastLabelY} width="133" height="37" rx="5" />
        <text x={forecastLabelX + 10} y={forecastLabelY + 14}>{carbon && metrics.referenceTotal > 0 ? '月度预测累计' : '预计全年'}</text>
        <text x={forecastLabelX + 10} y={forecastLabelY + 29} className={styles.calloutNumber}>{budgetAmount(carbon ? annual : metrics.yearEnd ?? annual)}</text>
      </g>}
      {Array.from({ length: 12 }, (_, index) => <text key={index} className={styles.axis}
        x={x(index)} y="284" textAnchor="middle">{index + 1}月</text>)}
    </svg>
    <figcaption className={styles.legend}>
      <span><i data-key="monthly" />{carbon ? '月度排放估算' : '月度实际'}</span>{showForecast && <span><i data-key="prediction" />月度预测</span>}{target !== null && <span><i data-key="target" />年度目标</span>}<span><i data-key="actual" />{cumulativeLabel}</span>
      {showForecast && <><span><i data-key="forecast" />预测累计</span><span><i data-key="months" />预测月份</span></>}
      {carbon && metrics.referenceTotal > 0 && <span>年度参考估算仅计入全年汇总。</span>}
    </figcaption>
  </figure>;
}

const formatAxis = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export function EnergyBudgetTrend({ metrics, scope, year, selector }: {
  metrics: Metrics; scope: string; year: number; selector?: ReactNode;
}) {
  const { unit } = metrics;
  return <section className={styles.panel} aria-label="年度预算累计趋势">
    <header className={styles.panelHead}>
      <span className={styles.trendIcon}><Icon name="chart"/></span>
      <div><h2>年度预算执行与预测趋势</h2><small>单位：{unit}</small></div>
      {selector}
    </header>
    <EnergyBudgetChart metrics={metrics} scope={scope} year={year} />
  </section>;
}

export function EnergyBudgetProgress({ metrics, conditionalNote, scope = '全企业' }: { metrics: Metrics; conditionalNote?: string; scope?: string }) {
  const { target, used, yearEnd, forecastRemaining, complete, status } = metrics;
  const carbonEstimate = metrics.unit === 'tCO₂e' && metrics.carbonScope !== 'complete';
  if (metrics.unit === 'tCO₂e' && (carbonEstimate || (metrics.carbonRate?.rate ?? 0) > 100)) {
    const comparable = !carbonEstimate && target !== null && target > 0 && yearEnd !== null;
    const span = Math.max(yearEnd ?? 0, target ?? 0, 1);
    const usedWidth = Math.max(0, Math.min((used ?? 0) / span, 1)) * 100;
    return <section className={`${styles.panel} ${styles.progressPanel}`} aria-label="预算执行进度">
      <header className={styles.panelHead}><span className={styles.trendIcon}><Icon name="target" /></span><div><h2>预算执行进度</h2><small>{scope}</small></div></header>
      {comparable ? <div className={styles.carbonProgress}>
        <strong>{percent(metrics.carbonRate?.rate ?? null)} {complete ? '实际预算执行率' : '预计预算执行率'}</strong>
        <div className={styles.carbonTrack} role="img" aria-label="累计排放、剩余预测和年度预算目标">
          <span style={{width:usedWidth + '%'}} />
          {!complete && <span style={{width:(forecastRemaining ?? 0) / span * 100 + '%'}} />}
          <i style={{left:target / span * 100 + '%'}} title="年度目标 100%" />
        </div>
        <p>年度目标 100%（{budgetAmount(target)} tCO₂e）</p>
        <p>{complete ? '全年碳排放' : '累计碳排放（估算）'} {used === null ? '—' : budgetAmount(used) + ' tCO₂e'}</p>
        {!complete && forecastRemaining !== null && <p>剩余月份预测 {budgetAmount(forecastRemaining)} tCO₂e</p>}
        <p><strong>{complete ? '预算超额' : '预计超预算量'} {budgetAmount(yearEnd - target)} tCO₂e</strong></p>
      </div> : <div className={styles.carbonProgress}>
        <strong>{yearEnd !== null ? '全年预计碳排放 ' + budgetAmount(yearEnd) + ' tCO₂e' : '暂无全年排放预测'}</strong>
        <p>{metrics.carbonRate?.lowerBoundOver != null ? '已纳入预测的来源预计至少超出目标 ' + budgetAmount(metrics.carbonRate.lowerBoundOver) + ' tCO₂e。' : carbonLimit(metrics)}</p>
      </div>}
    </section>;
  }
  const rate = metrics.unit === 'tCO₂e' ? metrics.carbonRate?.rate ?? null : target !== null && target > 0 ? (yearEnd ?? used) === null ? null : (yearEnd ?? used)! / target * 100 : null;
  const showForecast = !complete && yearEnd !== null && (forecastRemaining !== null || metrics.unit === 'tCO₂e' && metrics.actual.length === 12);
  const parts = rate !== null && target !== null && target > 0 && used !== null ? [
    { color: 'actual' as const, label: metrics.unit === 'tCO₂e' && !complete ? '累计碳排放（估算）' : '累计实际', amount: used },
    ...(showForecast ? [{ color: 'forecast' as const, label: '剩余月份预测', amount: forecastRemaining ?? 0 }] : []),
    { color: 'balance' as const, label: showForecast ? '预计预算余量' : '预算余量', amount: Math.max(0, target - (showForecast ? yearEnd ?? used : used)) },
  ] : [];
  const good = status === '预计余量较大' || status === '预计未超预算' || status === '全年实际达标';
  const warning = status === '已超预算' || status === '预计超预算' || status === '预计接近预算' || status === '估算高于预算';
  const conclusion = status === '预计余量较大' ? '预计全年预算余量较大'
    : status === '预计未超预算' ? '预计全年预算仍有余量' : status;
  const detail = carbonEstimate ? metrics.carbonScope === 'partial' ? '仅计入已覆盖的预算来源。' : '预算范围待核对。' : conditionalNote;
  const empty = parts.some(part => part.amount > 0) ? undefined
    : target === null ? '配置年度预算目标后可查看执行进度。' : '具备有效年度目标和连续实绩后，可查看预算执行进度。';

  return <AnalysisRingCard
    className={`${styles.panel} ${styles.progressPanel}`}
    title="预算执行进度"
    scope={scope}
    value={percent(rate)}
    label={metrics.carbonRate?.kind === 'reference' ? '参考比例' : metrics.carbonRate?.kind === 'partial' ? '已覆盖来源比例' : showForecast ? (metrics.unit === 'tCO₂e' ? '预计预算执行率' : '预计执行率') : '年度目标已用比例'}
    empty={empty}
    parts={target === null ? [] : parts.map(part => {
      const value = percent(part.amount / target * 100);
      return { ...part, value, tooltip: `${part.label} ${budgetAmount(part.amount)} ${metrics.unit}（${value}）` };
    })}
    conclusion={conclusion}
    detail={detail}
    tone={good ? 'good' : warning ? 'warning' : 'neutral'}
    note={carbonEstimate ? '按已覆盖排放来源估算。' : showForecast ? (metrics.unit === 'tCO₂e' ? '按累计排放估算与剩余月份预测测算。' : '基于累计实际与剩余月份预测测算。')
      : complete ? '按实际完成量与年度预算比较。' : '预测不可用时，按累计实际展示已用比例。'}
    rules={<ul>
      <li>预计执行率 =（累计实际 + 剩余月份预测）÷ 年度预算。预测不可用时，按累计实际 ÷ 年度预算展示已用比例。</li>
      <li>累计实际占比 = 累计实际 ÷ 年度预算。剩余月份预测占比 = 剩余月份预测 ÷ 年度预算。</li>
      <li>预计预算余量占比 =（年度预算 − 预计全年）÷ 年度预算，超出预算时余量显示为 0%。超预算时，环图按预计总量或累计实际展示构成，图例仍按年度预算计算占比。</li>
      {metrics.unit === 'tCO₂e' && <li>碳排放按现有核算口径展示。使用月度估算时，结果仅覆盖已纳入估算的来源。</li>}
    </ul>}
  />;
}
