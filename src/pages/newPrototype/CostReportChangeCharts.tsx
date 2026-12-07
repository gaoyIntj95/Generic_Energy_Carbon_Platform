import { useState } from 'react';
import type { CostDiagnosis } from '../../modules/energy-efficiency/costAiContract';
import { costBreakdown, costDonutSegments } from '../../modules/energy-efficiency/costChartData';
import { costNumber, type CostReportAnalysis } from '../../modules/energy-efficiency/costReportAnalysis';
import { costAmount } from '../../modules/energy-efficiency/costOptimization';
import { ReportBars } from './BalanceDiagnosisReport';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';

export function CostReportChangeCharts({ diagnosis, analysis, period }: {
  diagnosis: CostDiagnosis; analysis: CostReportAnalysis; period: string;
}) {
  const [selected, select] = useState('');
  const { contribution, state, linked } = analysis;
  const partial = diagnosis.attribution.comparable < diagnosis.rows.length;
  const { segments, total } = costDonutSegments(contribution.increases);
  const focus = diagnosis.rows.find((row) => row.name === selected);
  const scope = focus?.name ?? '综合';
  const effect = linked.find(({ row }) => row.name === selected)?.effect;
  const selectedAnalysis = analysis.energy.find(({ row }) => row.name === selected);
  const warning = state.future ? '本期尚未开始，已录入数据用于核对。'
    : state.provisional ? '存在未结算期间，当前仅作记录比对。' : '';
  const overall = diagnosis.attribution.comparable
    ? (partial ? '当前汇总覆盖可比品种。' : '费用增减已按能源品种核对。')
      + (contribution.increase && contribution.decrease ? '正向增支与减支同时存在，分项金额有助于定位相互抵减的来源。'
        : contribution.increase ? '结合各品种增支份额确定核查顺序，再按用量与计费因素判断是否值得专项干预。'
          : '本期可比能源品种均未发生费用增加。')
    : '补齐同一统计范围的两期费用后，可查看增减支和贡献结构。';
  const focusSummary = selectedAnalysis?.narrative ?? (focus?.change == null
    ? '缺少两期可比费用。' : '费用变化 ' + costAmount(focus.change, true) + ' 万元，可结合两期明细和费用驱动核对。');
  const renderBreakdown = (name: string) => {
    const rows = costBreakdown(diagnosis, name).map(({ name, value }) => ({
      label: name, value, tone: name === '费用净变化' ? 'net' as const : value < 0 ? 'negative' as const : 'positive' as const,
    }));
    return rows.length ? <ReportBars title={(name ? name + '成本' : '综合成本') + '变化分解'} unit="万元" rows={rows} signed digits={2} />
      : <p className="cost-measure-line">缺少两期可比费用，当前无法分解。</p>;
  };
  return <div className="card cost-report-change-panel">
    <div className="cost-change-heading"><h4 className="card-title"><BalanceDrawerIcon name="chart" />用能成本变化分析</h4>
      <span>{diagnosis.baseline ? diagnosis.baseline + ' 至 ' + period : period}</span>
    </div>
    <div className="cost-report-tabs" role="group" aria-label="报告能源品种切换" data-cost-screen-only="">
      <button type="button" aria-pressed={!selected} onClick={() => select('')}>综合成本</button>
      {diagnosis.rows.map(({ name }) => <button type="button" key={name} aria-pressed={selected === name} onClick={() => select(name)}>{name}</button>)}
    </div>
    <div className="cost-change-grid">
      <div className="cost-change-breakdown" aria-live="polite">
        <div hidden={Boolean(selected)} data-cost-overall="">{renderBreakdown('')}</div>
        {selected && <div data-cost-screen-only="">{renderBreakdown(selected)}
          {effect && <p className="cost-measure-line">生产规模 {costAmount(effect.scale, true)} 万元，单位产量用量 {costAmount(effect.intensity, true)} 万元。</p>}
        </div>}
        <aside className="cost-chart-insight">
          <div hidden={Boolean(selected)} data-cost-overall=""><h4><BalanceDrawerIcon name="chat" />综合分析结论</h4><p>{overall}</p></div>
          {selected && <div data-cost-screen-only=""><h4><BalanceDrawerIcon name="chat" />{scope}分析结论</h4><p>{focusSummary}</p></div>}
          {warning && <p className="cost-chart-period">{warning}</p>}
        </aside>
      </div>
      <div className="cost-change-contribution">
        {segments.length ? <figure className="cost-contribution-figure">
          <figcaption className="card-title">主要增支贡献占比 <small>可比品种的正向增支</small></figcaption>
          <div className="cost-contribution-layout">
            <svg className="cost-contribution-ring" viewBox="0 0 200 200" role="img" aria-label={'正向增支 ' + costAmount(total) + ' 万元'}>
              {segments.map((row) => <path key={row.name} d={row.path} fill={row.color} stroke="#fff" strokeWidth="1"
                onClick={() => select(row.name)} />)}
              <text x="100" y="95" textAnchor="middle" className="ring-amount">{costAmount(total)}</text>
              <text x="100" y="119" textAnchor="middle">增支 · 万元</text>
            </svg>
            <table className="cost-contribution-legend">
              <thead><tr><th scope="col">能源</th><th scope="col">增支（万元）</th><th scope="col">占比</th></tr></thead>
              <tbody>{segments.map((row) => <tr key={row.name}><th scope="row">
                <button type="button" data-cost-legend="" aria-label={'查看' + row.name + '成本分析'} aria-pressed={selected === row.name} onClick={() => select(row.name)}>
                  <svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill={row.color} /></svg>{row.name}
                </button></th><td>{costAmount(row.value)}</td><td>{costNumber(row.share * 100, 1)}%</td></tr>)}</tbody>
            </table>
          </div>
        </figure> : null}
        {contribution.decrease > 0 && <p className="cost-measure-line">减支合计 {costAmount(contribution.decrease)} 万元。</p>}
        {partial && diagnosis.attribution.comparable > 0 && <p className="cost-measure-line">贡献仅覆盖两期均有费用记录的品种。</p>}
      </div>
    </div>
  </div>;
}
