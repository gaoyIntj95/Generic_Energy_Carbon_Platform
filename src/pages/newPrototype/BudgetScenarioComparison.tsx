import { changePercent, budgetAmount, budgetPercent, type BudgetDiagnosis, type BudgetScenario } from '../../modules/energy-efficiency/budgetAnalysis';
import css from './BudgetAssistantResult.module.css';

const signed = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString('zh-CN',{maximumFractionDigits:n !== 0 && Math.abs(n)<0.01 ? 8 : 2});

export function ComparisonPlot({d,s}:{d:BudgetDiagnosis;s:BudgetScenario}) {
  const base = s.reference?.months ?? d.budget.forecastMonths;
  const color = d.kind === 'energy' ? '#00845c' : '#246cb1';
  const unit = d.budget.unit;
  const name = d.kind === 'energy' ? '综合能耗' : '碳排放';
  const single = s.months.length === 1;
  const q = s.quantiles;
  const delta = s.months.map((m,i)=>m.forecast-base[i]);
  const total = delta.reduce((a,b)=>a+b,0);
  const span = Math.max(...delta.map(Math.abs),0.001);
  const max = Math.max(1,...base,...s.months.map(m=>m.forecast),...(q?.original.p90 ?? []),...(q?.adjusted.p90 ?? []))*1.05;
  const change = signed(total)+' '+unit+' · '+changePercent(total,base.reduce((a,b)=>a+b,0));
  return <section className={css.plot} aria-label={name}>
    <header><b style={{color}}>{name}（{unit}）</b><strong style={{color}}>{change}</strong></header>
    {single ? <div className={css.groupedBars} aria-label={name+'原计划与调整后预测'}>
      { [base[0],s.months[0].forecast].map((value,index)=>{
        const band=index?q?.adjusted:q?.original;
        return <div className={css.groupedBar} key={index} title={band ? 'P10—P90 '+budgetAmount(band.p10[0])+' 至 '+budgetAmount(band.p90[0])+' '+unit : undefined}>
          <span>{index?'调整后':'原计划'}</span>
          <div className={css.barAxis}>
            <i aria-hidden="true" style={{width:value/max*100+'%',background:index?color:'#9aa7ae'}}/>
            {band && <em aria-hidden="true" style={{left:band.p10[0]/max*100+'%',width:(band.p90[0]-band.p10[0])/max*100+'%',color:index?color:'#52636d'}}/>}
            <strong style={{left:value/max*100+'%'}}>{budgetAmount(value)}</strong>
          </div>
        </div>;
      })}
    </div> : <svg viewBox="0 0 500 94" role="img" aria-label={name+'分月预测变化量'}>
      <line x1="15" x2="487" y1="38" y2="38" stroke="#889b94"/><text x="1" y="42">0</text>
      {s.months.map((m,i)=>{
        const height=Math.abs(delta[i])/span*31, center=18+(i+0.5)*464/s.months.length;
        return <g key={m.month}><rect x={center-18} y="4" width="36" height="78" fill="transparent"/><title>{m.month+'月 原计划 '+budgetAmount(base[i])+'，调整后 '+budgetAmount(m.forecast)+'，变化 '+signed(delta[i])+' '+unit+'（'+changePercent(delta[i],base[i])+'）'+(q?'；原计划区间 '+q.original.p10[i]+' 至 '+q.original.p90[i]+'，调整后区间 '+q.adjusted.p10[i]+' 至 '+q.adjusted.p90[i]:'')}</title>
          <rect x={center-11} y={delta[i]>0?38-height:38} width="22" height={height} fill={color}/><text x={center} y="86" textAnchor="middle">{m.month}月</text></g>;
      })}</svg>}
  </section>;
}
export function BudgetScenarioComparison({energy,carbon,left,right}:{energy:BudgetDiagnosis;carbon?:BudgetDiagnosis;left:BudgetScenario;right?:BudgetScenario}) {
  const entries = [{d:energy,s:left},...(carbon && right ? [{d:carbon,s:right}] : [])];
  return <>
    <section className={css.comparePanel} aria-label="能碳试算结果"><h5>情景预测对比 · {left.months[0].month}{left.months.length>1?'—'+left.months.at(-1)!.month:''}月</h5>
      <small>{left.months.length>1 ? '各月变化量按调整后预测减去原计划预测计算。' : ''}</small>
      {entries.map(({s,d})=><ComparisonPlot key={d.kind} s={s} d={d}/>)}</section>
    <section className={css.impactPanel}><h5>全年预算影响</h5>{entries.map(({s,d})=>{
      const before=s.reference?.yearEnd ?? d.budget.forecast;
      const target=d.budget.target;
      const name=d.kind==='energy'?'用能':'碳排放';
      const comparable=target!=null && target>0 && before!=null && s.gap!=null && (d.kind==='energy'||d.budget.carbonRate?.kind==='official');
      return <article key={d.kind} data-kind={d.kind}><b>{name}预算</b>
        <strong>{signed(s.delta)} <small>{d.budget.unit}</small></strong>
        {comparable ? <><p>执行率 {budgetPercent(before/target*100)} → {budgetPercent(s.yearEnd/target*100)}</p><p>预计{s.gap!>0?'超额':'余量'} {budgetAmount(Math.abs(target-s.yearEnd))} {d.budget.unit}</p></> : <p>预算范围或目标待核对</p>}</article>;
    })}</section>
    <section className={css.scenarioReading}><h5>情景研判</h5>
      <p>{left.forecastFallback ? '模型降级后采用规则试算。'+left.forecastFallback : left.quantiles ? '使用 Chronos-2 对两组计划分别预测，图表比较 P50。' : left.presentation ? left.presentation.assumption+'。' : left.kind==='production' ? '按可比单位产量用能或同范围排放强度进行规则试算。' : '按分月措施量进行规则试算。'}{right?.gap===null && '碳排放仅比较已覆盖来源。'}{left.gap!=null ? '调整后'+(energy.kind==='energy'?'用能':'碳排放')+(left.gap>0?'预计超预算 ':'预计余量 ')+budgetAmount(Math.abs(left.gap))+' '+energy.budget.unit+'。':''}
      {right?.presentation?.unassessed ? '请复核未评估来源的影响。' : '请结合后续实际消耗核对预测变化。'}</p></section>
  </>;
}
