import { useId, type ReactNode } from 'react';
import type { BalanceOptimizationOpportunity, BalanceTheme } from '../../modules/energy-efficiency/balanceAiContract';
import { displayMetric, metricNumber } from './balanceResultFocus';
import { comparisonPeriod } from './balanceThemeReading';
import { ContributionFigure } from './BalanceThemeEvidence';
import { BalanceSummaryMetric } from './BalanceSummaryMetric';
import summaryStyles from './BalanceSummaryMetric.module.css';
import { BalanceDrawerIcon as Icon } from './BalanceDrawerIcon';
import styles from './BalanceOpportunityCard.module.css';

export function OpportunityReferences({ item }: { item: BalanceOptimizationOpportunity }) {
  const presentation = item.presentation;
  const references = presentation?.references;
  const closest = references?.[0];
  if (!presentation || !references || !closest) return null;
  const title = presentation.referenceBasis === 'nearest' ? '历史业务量最接近月份' : '业务量相近月份';
  const content = <>
    <p>本期{closest.metric} {displayMetric(closest.currentIntensity, closest.unit)}。</p>
    {references.map(row => <p data-report-prose="" key={row.month}>
      {row.month}月，业务量 {displayMetric(row.output, row.outputUnit)}，较本期 {displayMetric(row.outputGapPercent, '%')}，
      {row.metric} {displayMetric(row.intensity, row.unit)}
      {row.intensityChangePercent !== null && `，本期较该月单耗变化 ${displayMetric(row.intensityChangePercent, '%')}`}。
    </p>)}
    <p data-report-prose="">班次与设备工况仍需现场核对。</p>
  </>;
  return <div className={styles.reference}>
    <h6>{title}</h6>
    {content}
  </div>;
}

function periodValue(value: number | null, unit: string) {
  return value === null ? '—' : metricNumber(value, unit);
}

function metricChange(metric: BalanceTheme['metrics'][number], qualifier = '') {
  const label = metric.label.replace(/变化$/, '');
  const value = metric.value ?? 0;
  if (!value) return label + '持平';
  return label + qualifier + (value < 0 ? '下降 ' : '上升 ') + metricNumber(Math.abs(value), metric.unit).replace(/^\+/, '') + metric.unit;
}

function PeriodTable({ theme }: { theme: BalanceTheme }) {
  const pair = theme.comparison;
  if (!pair) return null;
  const [energyUnit, outputUnit] = theme.unit.split('/');
  const activity = theme.metrics[0]?.label.replace(/变化$/, '') || '业务量';
  const [current, previous] = theme.periodLabel.split('较');
  const previousEnergy = pair.previous.energy;
  const currentEnergy = pair.current.energy;
  const intensity = (amount: number, output: number) => output > 0 ? amount / output : null;
  const rows = [
    { label: activity, unit: outputUnit, previous: pair.previous.output, current: pair.current.output },
    { label: '综合能耗', unit: energyUnit, previous: previousEnergy, current: currentEnergy },
    { label: theme.metric, unit: theme.unit,
      previous: intensity(previousEnergy, pair.previous.output), current: intensity(currentEnergy, pair.current.output) },
  ];
  return <div className={styles.reference}>
    <h6>本期与比较期实绩</h6>
    <small>{comparisonPeriod(theme.periodLabel)}</small>
    <table><thead><tr><th>指标</th><th>{previous || '比较期'}</th><th>{previous ? current : '本期'}</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}（{row.unit}）</th>
        <td>{periodValue(row.previous, row.unit)}</td>
        <td>{periodValue(row.current, row.unit)}</td></tr>)}</tbody></table>
  </div>;
}

export function BalanceOpportunityCard({ item, theme, check, explanation, reference }: {
  item: BalanceOptimizationOpportunity; theme: BalanceTheme; check: string;
  explanation: string; reference: ReactNode;
}) {
  const id = useId();
  const contextMetrics = theme.metrics.slice(0, 3);
  const hasComparisonContext = Boolean(theme.decomposition && contextMetrics.length === 3
    && contextMetrics.every(metric => metric.value != null && Number.isFinite(metric.value) && metric.unit === '%'));
  const contextLabels = new Set(hasComparisonContext ? contextMetrics.map(metric => metric.label) : []);
  const oppositeChange = (contextMetrics[0]?.value ?? 0) < 0 && (contextMetrics[1]?.value ?? 0) > 0;
  const focus = item.presentation?.focus;
  const metrics = (item.presentation?.metrics ?? theme.metrics.map(metric => ({ ...metric, assessChange: false })))
    .filter(row => row.value != null && Number.isFinite(row.value) && !contextLabels.has(row.label));
  const needsEvidence = item.status === '待补现场证据';
  const period = comparisonPeriod(theme.periodLabel);
  const supply = item.presentation && !item.presentation.productBased;
  return <section className={`drawer-energy-opportunity ${styles.card}`} aria-labelledby={id+'-title'}>
    <header className={styles.head}>
      <span className={styles.symbol}><Icon name={supply ? 'energy' : theme.kind === 'benchmark' ? 'target' : 'factory'}/></span>
      <div><h4 id={id+'-title'}>{focus ? theme.object + ' · 优先核查' + focus : item.title}</h4><small className="drawer-opportunity-period">{period}</small></div>
      <span className={styles.status} data-pending={needsEvidence}>{needsEvidence ? '原因待核实' : item.status}</span>
    </header>
    {hasComparisonContext && <p className={styles.context}>{contextMetrics.map((metric, index) => metricChange(metric, index === 1 && oppositeChange ? '仍' : '')).join('，')}。</p>}
    {metrics.length > 0 && <dl aria-label="关键指标" className={`${summaryStyles.grid} ${styles.metrics}`}>{metrics.map(row => {
      const isResult = theme.kind === 'benchmark' ? row.assessChange : row.label === theme.metrics[2]?.label;
      const isFocus = Boolean(focus && row.label === focus + '变化');
      const isSupporting = Boolean(focus && row.unit !== '%' && (row.label.endsWith('用量变化') || row.label === '用电量变化'));
      const tone = row.assessChange && row.value ? row.value > 0 ? 'attention' : 'favorable' : undefined;
      const value = (row.unit !== '%' && row.value! > 0 && row.label.endsWith('变化') ? '+' : '') + metricNumber(row.value!, row.unit);
      return <BalanceSummaryMetric key={row.label} label={row.label} value={value} unit={row.unit}
        icon={isFocus ? 'energy' : isSupporting ? (row.label === '用电量变化' ? 'plug' : 'energy') : theme.kind === 'benchmark' ? 'target' : isResult ? 'layers' : 'chart'}
        tag={isFocus ? '重点核查指标' : isResult ? '结果指标' : isSupporting ? '支撑指标' : undefined}
        tone={tone} featured={isFocus} trend={theme.kind !== 'benchmark' && row.label.endsWith('变化') ? row.value : undefined} />;
    })}</dl>}
    <div className={styles.check}><Icon name="search"/><b>先查什么</b><p>{check}</p></div>
    <section aria-labelledby={id+'-evidence'} className={styles.detail}>
      <h5 id={id+'-evidence'}><Icon name="chart"/>分析依据</h5>
      <div className={styles.figures}>
        {theme.decomposition && <div className={styles.figure}><ContributionFigure theme={theme} compact/></div>}
        {theme.comparison && <PeriodTable theme={theme}/>}
        {theme.kind === 'benchmark' && theme.bars && <div className={styles.reference}>
          <h6>{theme.bars.title}</h6><ul>{theme.bars.rows.map(row => <li key={row.label}>{row.label} {displayMetric(row.value, theme.unit)}</li>)}</ul>
        </div>}
      </div>
      {!theme.decomposition && <p>{explanation}</p>}
      {reference && <p>{reference}</p>}
      <h5><Icon name="target"/>优化行动建议</h5>
      <div className={styles.actionBody}><ol className={styles.steps}>
        <li><b>措施评估</b><p data-indent>{item.condition} {item.measure}</p></li>
        <li><b>效果复测</b><p data-indent>{item.evaluation}</p></li>
      </ol><aside><b>建议参与岗位</b><p>{item.owner}</p></aside></div>
    </section>
  </section>;
}
