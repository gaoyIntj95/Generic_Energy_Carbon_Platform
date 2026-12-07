import { useId, type ReactNode } from 'react';
import { BalanceDrawerIcon as Icon } from './BalanceDrawerIcon';
import prototypeStyles from './Prototype.module.css';
import styles from './AnalysisRingCard.module.css';

type RingPart = {
  label: string;
  value: string | number;
  amount: number;
  color: 'actual' | 'forecast' | 'balance' | 'missed' | 'missing';
  tooltip?: string;
};

export function AnalysisRingCard({ title, scope, className, parts, value, label, empty, conclusion, detail, tone, note, rules }: {
  title: string;
  scope?: string;
  className?: string;
  parts: RingPart[];
  value: string;
  label: string;
  empty?: string;
  conclusion: string;
  detail?: string;
  tone: 'good' | 'warning' | 'neutral';
  note: string;
  rules: ReactNode;
}) {
  const basisId = useId();
  const basisAnchor = `--basis-${basisId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  const segments = [];
  let offset = 0;
  for (const part of parts) {
    if (part.amount <= 0) continue;
    const length = part.amount / total * 100;
    segments.push({ ...part, offset, length });
    offset += length;
  }

  return <section className={`${className ?? ''} ${styles.card}`} aria-label={title}>
    <header className={styles.heading}>
      <h2><Icon name="chart" />{title}</h2>
      {scope && <small>{scope}</small>}
    </header>
    {empty ? <p className={styles.empty}>{empty}</p> : <div className={styles.body}>
      <div className={styles.ring}>
        <svg viewBox="0 0 180 180" role="img" aria-label={label + '分布'}>
          {total === 0 && <circle data-color="missing" cx="90" cy="90" r="80" />}
          {segments.map(part => (
            <circle key={part.color} data-color={part.color} cx="90" cy="90" r="80" pathLength="100"
              strokeDasharray={`${part.length} ${100 - part.length}`} strokeDashoffset={-part.offset} transform="rotate(-90 90 90)">
              <title>{part.tooltip ?? `${part.label} ${part.value}`}</title>
            </circle>
          ))}
        </svg>
        <div className={styles.center} data-tone={tone}>
          <strong style={{ fontSize: `min(36px, ${Math.min(18, 102 / value.length)}cqi)` }}>{value}</strong>
          <span>{label}</span>
        </div>
      </div>
      <dl className={styles.legend}>
        {parts.map(part => <div key={part.color} title={part.tooltip}>
          <dt><i data-color={part.color} />{part.label}</dt>
          <dd>{part.value}</dd>
        </div>)}
      </dl>
    </div>}
    <div className={styles.conclusion} data-tone={tone}>
      <Icon name={tone === 'good' ? 'checkCircle' : tone === 'warning' ? 'alert' : 'info'} />
      <div><strong>{conclusion}</strong>{detail && <p>{detail}</p>}</div>
    </div>
    <footer className={styles.footer}>
      <span><Icon name="info" />{note}</span>
      <button type="button" className={`${prototypeStyles.link} ${styles.basisButton}`}
        popoverTarget={basisId} style={{ anchorName: basisAnchor }}>查看口径</button>
      <div id={basisId} popover="auto" className={styles.basis} role="region" aria-label={title + '统计口径'} style={{ positionAnchor: basisAnchor }}>
        <strong>统计口径</strong>
        {rules}
      </div>
    </footer>
  </section>;
}
