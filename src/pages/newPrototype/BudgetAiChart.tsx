import { budgetAmount } from '../../modules/energy-efficiency/budgetAnalysis';
import styles from './BudgetAssistantResult.module.css';

export default function BudgetAiChart({ target, baseline, yearEnd, unit, yearEndLabel }: {
  target: number | null; baseline?: number | null; yearEnd: number; unit: string; yearEndLabel: string;
}) {
  const rows = baseline != null ? [...(target === null ? [] : [{ label: '年度预算', value: target }]), { label: '基准预测', value: baseline }, { label: '情景结果', value: yearEnd }] : target === null ? [{ label: yearEndLabel, value: yearEnd }]
    : [{ label: yearEndLabel, value: yearEnd }, { label: '年度预算', value: target }];
  const peak = Math.max(1, ...rows.map(row => row.value));
  const stepBase = 10 ** Math.floor(Math.log10(peak / 5));
  const step = Math.ceil(peak / 5 / stepBase) * stepBase;
  const axis = Array.from({ length: 6 }, (_, index) => index * step);
  return <figure className={styles.figure}
    aria-label={(baseline != null ? yearEndLabel + ' ' + budgetAmount(yearEnd) + ' ' + unit + '，' : '') + rows.map(({ label, value }) => label + ' ' + budgetAmount(value) + ' ' + unit).join('，')}>
    <div className={styles.chart} aria-hidden="true">
      {rows.map(({ label, value }) => <div className={styles.chartRow} key={label}>
        <span>{label}</span><div className={styles.chartTrack}>
          <i style={{ width: value / (step * 5) * 100 + '%' }} data-target={label === '年度预算'} data-scenario={label === '情景结果'} />
        </div><b>{value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
      </div>)}
      <div className={styles.axis}><span>{unit}</span><div>{axis.map((value) => <small key={value}>
        {value >= 10000 ? budgetAmount(value / 10000) + '万' : budgetAmount(value)}
      </small>)}</div></div>
    </div>
  </figure>;
}
