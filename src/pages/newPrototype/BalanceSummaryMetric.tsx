import type { ComponentProps, ReactNode } from 'react';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import styles from './BalanceSummaryMetric.module.css';

export function BalanceSummaryMetric({ icon, label, value, unit, tag, tone, featured, pending, trend, context, indicator }: {
  icon: ComponentProps<typeof BalanceDrawerIcon>['name'];
  label: string;
  value: ReactNode;
  unit?: string;
  tag?: string;
  tone?: 'attention' | 'favorable' | 'brand';
  featured?: boolean;
  pending?: boolean;
  trend?: number | null;
  context?: ReactNode;
  indicator?: ReactNode;
}) {
  const direction = trend && Number.isFinite(trend) ? trend > 0 ? 'up' : 'down' : undefined;
  return <div className={styles.card} data-tone={tone} data-featured={featured || undefined} data-pending={pending || undefined}>
    <dt className={styles.title}>
      <span className={styles.symbol}><BalanceDrawerIcon name={icon}/></span>
      <span className={styles.label}>{label}</span>
      {tag && <span className={styles.tag}>{tag}</span>}
    </dt>
    <dd className={styles.body}>
      <div className={styles.valueLine}>
        <strong>{value}{unit && <span className={styles.unit} data-percent={unit === '%' || undefined}>{unit}</span>}</strong>
        {direction && <span className={styles.trend} data-direction={direction} aria-hidden="true">
          <BalanceDrawerIcon name={direction === 'up' ? 'trendUp' : 'trendDown'}/>
        </span>}
      </div>
      {context && <div className={styles.context}>{context}</div>}
    </dd>
    {indicator && <dd className={styles.indicator}>{indicator}</dd>}
  </div>;
}
