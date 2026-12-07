import { useId, useState, type ReactNode } from 'react';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import budgetStyles from './BudgetAssistantResult.module.css';
import styles from './BalanceAiAssistant.module.css';
import type { BudgetJudgmentResult } from '../../modules/energy-efficiency/budgetAnalysis';

export interface AssistantOpeningState {
  status: 'loading' | 'completed' | 'failed';
  answer?: string;
  error?: string;
  mode?: 'local' | 'deepseek';
  judgment?: BudgetJudgmentResult;
  snapshotId?: string;
  revision?: number;
  sources?: { id: string; label: string }[];
}

export function AssistantOpening({ opening, fallback, configured, disabled, onRetry }: {
  opening?: AssistantOpeningState; fallback: string; configured: boolean; disabled: boolean; onRetry: () => void;
}) {
  const answer = opening?.status === 'completed' ? opening.answer : undefined;
  return <>
    <p className={styles.balanceLead}>{answer || fallback}</p>
    <p className={styles.balanceStatus} role="status">{opening?.status === 'loading'
      ? '正在综合分析… 已展示可核对的数据，可先编辑问题。'
      : opening?.status === 'completed' ? (opening.mode === 'local' ? '当前为预算数据摘要' : 'AI 解读完成')
        : configured ? '数据摘要已就绪' : '当前为本地数据摘要，可继续查询已有数据。'}</p>
    {opening?.status === 'failed' && <div className={styles.balanceOpeningError} role="alert">
      <span>AI 解读暂未完成，当前保留数据摘要。{opening.error}</span>
      <button type="button" disabled={disabled} onClick={onRetry}>重试解读</button>
    </div>}
  </>;
}

export function AssistantJudgmentPanel({ description, children, expanded, onToggle, onOpen, busy, openLabel = '展开研判' }: {
  description: string; children: ReactNode; expanded?: boolean; onToggle?: () => void; onOpen?: () => void; busy?: boolean; openLabel?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const visible = expanded ?? open;
  return <section className={`${budgetStyles.result} ${budgetStyles.scenarioPanel}`} aria-label="AI智能研判">
    <button type="button" className={budgetStyles.scenarioToggle} aria-expanded={visible} aria-controls={id}
      onClick={onToggle ?? (() => { setOpen(!visible); if (!visible) onOpen?.(); })}>
      <BalanceDrawerIcon name="assistant" /><strong>AI智能研判</strong>
      <small role={busy && !visible ? 'status' : undefined}>{description}</small><span>{visible ? '收起研判' : openLabel}</span>
    </button>
    <div id={id} hidden={!visible}>{children}</div>
  </section>;
}
