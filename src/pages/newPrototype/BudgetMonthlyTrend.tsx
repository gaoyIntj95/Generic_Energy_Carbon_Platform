import { budgetAmount, type BudgetDiagnosis } from '../../modules/energy-efficiency/budgetAnalysis';
import ui from './BudgetAssistantResult.module.css';

export function BudgetMonthlyTrend({ diagnosis }: { diagnosis: BudgetDiagnosis }) {
  const { budget } = diagnosis;
  const actual = budget.actual;
  const forecast = budget.forecastMonths;
  const values = [...actual, ...forecast];
  const resource = diagnosis.kind === 'carbon' ? '排放' : '用能';
  const recorded = diagnosis.carbonMonthly ? '已覆盖来源估算' : '实际' + resource;
  if (!values.length) return <p className={ui.empty}>{budget.complete ? '仅有年度核算结果，暂无分月数据。' : '暂缺可展示的分月数据。'}</p>;
  const q = diagnosis.modelForecast?.monthlyQuantiles;
  const peak = Math.max(...values, ...(q?.p90 ?? []), 1);
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4));
  const tickStep = Math.ceil(peak / (4 * magnitude)) * magnitude;
  const max = tickStep * 4;
  const x = (i: number) => 62 + i * 31;
  const y = (value: number) => 150 - value / max * 114;
  const path = (series: number[], start: number) => series.map((v, i) => x(start + i) + ',' + y(v)).join(' ');
  return <>
    <figure className={ui.monthlyTrend} aria-label={'分月' + resource + '趋势（' + budget.unit + '）'}>
      <figcaption>{diagnosis.year} 年 · {budget.unit} {diagnosis.modelForecast?.model} {q && '偏低预测（P10）至偏高预测（P90），基准预测（P50）'}</figcaption>
      <svg viewBox="0 0 423 178" role="img" aria-label={recorded + '用实线表示，基准预测用虚线表示。分月数值可在明细中查看。'}>
        {[0, 0.25, 0.5, 0.75, 1].map(ratio => <g key={ratio}>
          <line x1="62" x2="403" y1={y(ratio * max)} y2={y(ratio * max)} stroke="#dce8e3" strokeDasharray="3 4" />
          <text x="55" y={y(ratio * max) + 4} textAnchor="end">{budgetAmount(ratio * max)}</text>
        </g>)}
        {Array.from({ length: 12 }, (_, i) => <text key={i} x={x(i)} y="171" textAnchor="middle">{i + 1}月</text>)}
        <polyline points={path(actual, 0)} fill="none" stroke="currentColor" strokeWidth="2.5" />
        {forecast.length > 0 && <polyline points={path([...actual.slice(-1), ...forecast], Math.max(0, actual.length - 1))}
          fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="4 4" />}
        {q && q.p50.map((v,i)=><line key={i} x1={x(actual.length+i)} x2={x(actual.length+i)} y1={y(q.p10[i])} y2={y(q.p90[i])} stroke="#009b68" strokeWidth="5" opacity=".45"><title>{actual.length+i+1}月 偏低预测 {budgetAmount(q.p10[i])}，基准预测 {budgetAmount(v)}，偏高预测 {budgetAmount(q.p90[i])} {budget.unit}</title></line>)}
        {values.map((value, i) => <circle key={i} cx={x(i)} cy={y(value)} r="3" stroke="currentColor"
          fill={i < actual.length ? 'white' : 'currentColor'}><title>{i + 1}月 · {i < actual.length ? recorded : '基准预测'} {budgetAmount(value)} {budget.unit}</title></circle>)}
      </svg>
      <div className={ui.trendLegend}><span>{recorded}</span>{forecast.length > 0 && <span>基准预测</span>}</div>
      {diagnosis.forecastNotice && <p>{diagnosis.forecastNotice}</p>}
      {diagnosis.modelForecast && <p>{diagnosis.modelForecast.method}</p>}
    </figure>
  </>;
}
