import type { CostDiagnosis } from '../../modules/energy-efficiency/costAiContract';
import styles from './BalanceAiAssistant.module.css';

export function CostFindings({ diagnosis }: { diagnosis: CostDiagnosis }) {
  const increases = diagnosis.rows.filter((row) => row.change !== null && row.change > 0)
    .sort((left, right) => (right.change ?? 0) - (left.change ?? 0)).slice(0, 2);
  return <section className={styles.findingList} aria-label="重点成本问题与策略分析">
    {increases.length > 0 && <div className={styles.costProblemCards}>{increases.map((row) => {
      const intensity = row.productionEffect?.intensity;
      const judgement = intensity != null && intensity > 0.005
        ? `单位产量${row.name}用量上升，值得优先核查燃料或运行效率。当前增支贡献不等于可节费金额。`
        : intensity != null && intensity < -0.005
          ? `单位产量${row.name}用量下降，费用增长需要结合产量规模和计费结构解释，不能直接认定为效率恶化。`
          : '需结合生产负荷、采购价格和计费条件进一步核实，当前增支贡献不等于可节费金额。';
      return <article className={styles.costProblemCard} key={row.name}>
        <div className={styles.costProblemIcon}><span>↗</span></div>
        <div><div className={styles.costProblemTitle}><b>{row.name}成本增加</b><strong>{row.change === null ? '—' : `${row.change > 0 ? '+' : ''}${row.change.toFixed(2)} 万元`}</strong></div>
          <p><b>变化分解：</b>{row.volumeEffect === null ? '用量影响待补充' : `用量影响 ${row.volumeEffect > 0 ? '+' : ''}${row.volumeEffect.toFixed(2)} 万元`}{row.averageEffect === null ? '，平均综合成本影响待补充。' : `，平均综合成本影响 ${row.averageEffect > 0 ? '+' : ''}${row.averageEffect.toFixed(2)} 万元。`}</p>
          <p><b>分析研判：</b>{judgement}</p>
        </div>
      </article>;
    })}</div>}
    <div className={styles.costSectionHeader}><b>03</b><h4>成本优化策略与机会分析</h4></div>
    {diagnosis.strategies.length ? diagnosis.strategies.map((item) => <details className={styles.budgetRisk} key={item.object}>
      <summary>{item.object} · {item.title}</summary>
      <div className={styles.costStrategyRow}><span><b>策略建议</b>{item.measure}</span><span><b>适用条件</b>{item.condition}</span><span><b>效果状态</b>{item.expected || '待验证'}</span></div>
    </details>) : <p>当前尚未识别证据充分的可控降本对象。费用增加或账单核查不等于可节费金额。</p>}
    {diagnosis.allocationImpact.length > 0 && <details className={styles.budgetRisk}><summary>分摊依据不完整 · 部分单元策略与收益暂缓</summary>{diagnosis.allocationImpact.map((text) => <p key={text}>{text}</p>)}</details>}
    {diagnosis.checks.length > 0 && <details className={styles.budgetRisk}><summary>数据核查事项 · {diagnosis.checks.length} 项</summary>{diagnosis.checks.map((item) => <p key={item.object}><b>{item.object}：</b>{item.action}</p>)}</details>}
  </section>;
}
