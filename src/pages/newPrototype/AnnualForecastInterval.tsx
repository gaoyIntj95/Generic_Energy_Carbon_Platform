import { budgetAmount, type BudgetDiagnosis } from '../../modules/energy-efficiency/budgetAnalysis';
import ui from './BudgetAssistantResult.module.css';

type AnnualInterval = NonNullable<NonNullable<BudgetDiagnosis['modelForecast']>['annualInterval']>;

export function AnnualForecastInterval({ interval, target }: { interval: AnnualInterval; target: number }) {
  const { p10, p50, p90, unit } = interval;
  const maximum = Math.max(target, p90, 1);
  const position = (value: number) => 42 + 236 * value / maximum;
  const marks = [
    { label: 'P10', value: p10 }, { label: 'P50', value: p50 },
    { label: 'P90', value: p90 }, { label: '年度预算', value: target },
  ];
  // Stagger nearby labels while keeping every marker on the same numerical scale.
  const laneEnds: number[] = [];
  const labels = marks.sort((a, b) => a.value - b.value).map(mark => {
    const x = position(mark.value);
    const value = budgetAmount(mark.value);
    const halfWidth = Math.max(24, value.length * 3.7);
    const center = Math.max(halfWidth, Math.min(320 - halfWidth, x));
    let lane = laneEnds.findIndex(end => end + 8 < center - halfWidth);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = center + halfWidth;
    return { ...mark, value, x, center, lane };
  });
  const track = laneEnds.length * 32 + 9;
  return <figure className={ui.interval} aria-label="年度预测区间">
    <figcaption>全年预测区间 <small>{unit}</small></figcaption>
    <svg className={ui.intervalPlot} viewBox={'0 0 320 ' + (track + 24)} role="img"
      aria-label={marks.map(m => m.label + ' ' + budgetAmount(m.value) + ' ' + unit).join('，')}>
      <line x1="42" x2="278" y1={track} y2={track} stroke="#dbe9e3" strokeWidth="8" />
      <line x1={position(p10)} x2={position(p90)} y1={track} y2={track} stroke="#90d3b7" strokeWidth="12" />
      {labels.map(({ label, value, x, center, lane }) => {
        const top = track - 32 * (lane + 1);
        return <g key={label} fill={label === '年度预算' ? '#965323' : '#17674c'}>
          <line x1={center} x2={x} y1={top + 26} y2={track + 5} stroke="currentColor" strokeDasharray={label === '年度预算' ? '3 2' : undefined} />
          <text x={center} y={top + 10} textAnchor="middle">{label}</text>
          <text x={center} y={top + 23} textAnchor="middle">{value}</text>
        </g>;
      })}
      {[0, maximum / 2, maximum].map(v => <text key={v} x={position(v)} y={track + 21} textAnchor="middle">{budgetAmount(v)}</text>)}
    </svg>
    <p>{p90 < target ? '偏高预测仍低于年度预算。' : p90 === target ? '偏高预测达到预算上限。' : p10 > target ? '偏低预测也超过预算。' : p50 > target ? '基准预测超过预算。' : p50 === target ? '基准预测达到预算上限，偏高预测超过预算。' : '基准预测低于预算，偏高预测超过预算。'}</p>
  </figure>;
}
