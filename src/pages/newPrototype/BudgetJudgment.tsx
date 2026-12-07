import { useState } from 'react';
import { budgetForecastEvidence, type BudgetDiagnosis, type BudgetScenario } from '../../modules/energy-efficiency/budgetAnalysis';
import type { AssistantOpeningState } from './AssistantOpening';
import ui from './BudgetAssistantResult.module.css';

function JudgmentParagraph({text}: {text:string}) {
  const parts = text.split(/([+−-]?[\d,]+(?:\.\d+)?\s*(?:tCO₂e|tce|%))/gu);
  return <p className={ui.judgmentProse}>{parts.map((part,index) => index % 2 ? <strong key={index}>{part}</strong> : part)}</p>;
}

export function BudgetJudgment({ diagnosis, opening, configured, disabled, onRetry, onScenario, hideScenario, showActions = true }: {
  hideScenario?: boolean; showActions?: boolean; diagnosis: BudgetDiagnosis; opening?: AssistantOpeningState; configured: boolean; disabled: boolean;
  onRetry: () => void; onScenario: (kind: BudgetScenario['kind']) => void;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  const answer = opening?.mode === 'deepseek' || opening?.judgment ? opening.answer?.trim() : '';
  const sentenceEnd = answer?.indexOf('。') ?? -1;
  const clauseEnd = answer?.search(/[，；]/) ?? -1;
  const firstEnd = sentenceEnd > 40 && clauseEnd >= 10 && clauseEnd < sentenceEnd ? clauseEnd : sentenceEnd;
  const title = firstEnd > 0 ? answer!.slice(0, firstEnd) : answer;
  const detail = firstEnd > 0 ? answer!.slice(firstEnd + 1).trim() : '';
  const evidence = budgetForecastEvidence(diagnosis);
  const sources = opening?.sources ?? [];
  const judgment = opening?.judgment;
  const snapshot = [diagnosis.year + '年度', diagnosis.scope, diagnosis.cutoff, opening?.revision && '修订 ' + opening.revision,
    opening?.snapshotId && '快照 ' + opening.snapshotId].filter(Boolean).join(' · ');
  const { budget } = diagnosis;
  const visibleText = judgment?.items.flatMap(item => [item.analysis, item.limitation]).join(' ') ?? '';
  const remainingLimits = judgment?.limitations.filter(line => !visibleText.includes(line) && !judgment.items.some(item =>
    item.sources.some(source => source.label === line) && item.analysis.includes(line.split('。')[0])));
  const suggestion = judgment ? judgment.items.find(item => item.scenario)?.scenario : answer && !diagnosis.carbonMonthly && !budget.complete && budget.forecast !== null
    ? budget.target !== null && budget.target > 0 && budget.forecast > budget.target ? 'savings'
      : diagnosis.scenarioUnit && /排产|订单|生产计划|计划产量/.test(answer) ? 'production' : null : null;
  const loading = opening?.status === 'loading';
  return <div className={ui.judgmentBody}>
    {!answer && !judgment?.items.length && <article>
      {diagnosis.concerns[0] && <h5>{diagnosis.concerns[0].title}</h5>}
      <JudgmentParagraph text={diagnosis.concerns[0]?.detail || diagnosis.summary} />
    </article>}
    {showActions && diagnosis.carbonMonthly && !judgment?.items.length && <p className={ui.inputHint}>当前估算仅覆盖部分排放源，需先核对目标的核算边界。</p>}
    {judgment?.items.map(item => <article key={item.title} aria-label="AI研判正文"><h5>{item.title}</h5><JudgmentParagraph text={[item.analysis,item.supplement].filter(Boolean).join(' ')} />
      {item.limitation && !item.analysis.includes(item.limitation) && <small>{item.limitation}</small>}</article>)}
    {showActions && judgment?.aiFailure && <small role="status">AI补充分析未完成。</small>}
    {showActions && judgment?.state === 'no-increment' && <p role="status">当前暂无新增需关注的问题</p>}
    {showActions && judgment?.state === 'limited' && !!remainingLimits?.length && <p role="status">{remainingLimits.join(' ')}</p>}
    {judgment?.state === 'insufficient' && <p role="status">依据不足，暂时无法判断。{judgment.limitations.join(' ')}</p>}
    {!!judgment?.rejected && <small>部分研判未通过核查，仅展示已核实的内容。</small>}
    {!judgment && answer && <article aria-label="AI研判正文"><h5>{title}</h5>{detail && <JudgmentParagraph text={detail} />}</article>}
    {showActions && loading && <p role="status">正在核对本轮预算数据…</p>}
    {showActions && opening?.status === 'failed' && <p role="alert">AI研判生成失败，{answer ? '保留上次成功研判。依据为' + snapshot + '。' : '已有预算分析仍可查看。'}</p>}
    {showActions && !answer && !loading && opening?.status !== 'failed' && <p role="status">{configured
      ? '本轮尚未生成AI研判，已有预算分析仍可查看。' : 'AI分析服务尚未启用，暂无法生成研判。'}</p>}
    {suggestion && !hideScenario && <button className={ui.textAction} disabled={disabled} onClick={() => onScenario(suggestion)}>
      {suggestion === 'savings' ? '试算措施能减少多少缺口' : '验证生产计划调整的影响'} →</button>}
    {showActions && <div className={ui.judgmentActions}>
      <details className={ui.judgmentBasis}><summary>查看研判依据</summary>
        <div className={ui.basisPanel}>
          <p>{snapshot}</p>
          {judgment?.items.map(item => <section key={item.title}><h4>{item.title}</h4>
            <p>{item.origin === 'rule' ? (item.supplement ? '依据来自预算计算结果，并补充相关分析。' : '依据来自预算计算结果。') : '依据来自本轮预算数据和分析结果。'}</p>
            <ul>{item.sources.map(s => <li key={s.id}>{s.label}</li>)}</ul></section>)}
          {!judgment && answer && sources.length > 0 && <><h4>本轮研判引用</h4><ul>{sources.map(s => <li key={s.id}>{s.label}</li>)}</ul></>}
          <h4>本轮预算数据</h4>
          <p>{evidence ? [evidence.label, evidence.period, evidence.method].filter(Boolean).join(' · ') : diagnosis.method}</p>
          {diagnosis.limitations.length > 0 && <ul>{diagnosis.limitations.map(item => <li key={item}>{item}</li>)}</ul>}
        </div>
      </details>
      {answer && <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(answer); setCopyStatus('已复制研判'); }
        catch { setCopyStatus('复制失败，可选中正文复制'); }
      }}>复制研判</button>}
      {configured && <button type="button" disabled={disabled || loading} onClick={() => { setCopyStatus(''); onRetry(); }}>
        {showActions && opening?.status === 'failed' ? '重试' : '重新研判'}</button>}
      {copyStatus && <small role="status">{copyStatus}</small>}
    </div>}
  </div>;
}
