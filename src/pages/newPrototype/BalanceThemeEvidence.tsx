import type { BalanceTheme } from '../../modules/energy-efficiency/balanceAiContract';
import { comparisonPeriod } from './balanceThemeReading';
import { displayMetric } from './balanceResultFocus';

export function ComparableEvidence({theme:t}:{theme:BalanceTheme}) {
  const pair=t.comparison;
  if(!pair || !t.comparableOutput?.length) return null;
  const quantity=t.metrics[0]?.label.replace(/变化$/, '') || '业务量';
  return <>{t.comparableOutput.map(r=>{
    const e=t.energyChanges?.find(c=>c.name===r.energy);
    if(!e || !pair.current.output) return null;
    const current=e.current/pair.current.output;
    const diff=r.intensity>0 ? (current/r.intensity-1)*100 : null;
    return <p data-report-prose="" key={r.month}>{r.month}月{quantity} {displayMetric(r.output,t.unit.split('/')[1])}，{e.name}单耗 {displayMetric(r.intensity,r.unit)}。本期{quantity} {displayMetric(pair.current.output,t.unit.split('/')[1])}，单耗 {displayMetric(current,r.unit)}{diff!==null && '，较该月变化 '+displayMetric(diff,'%')}。</p>;
  })}<p data-report-prose="">这些月份的业务量最接近本期。再核对班次和运行时长，可以判断工况是否可比，以及用能差异是否集中在低负荷时段。</p></>;
}

export function ContributionFigure({theme:t, compact=false}:{theme:BalanceTheme; compact?:boolean}) {
  const d=t.decomposition!;
  const values=[d.scale,d.intensity,d.net];
  const halfStep=Math.max(...values.map(Math.abs))/2 || 1;
  const order=10**Math.floor(Math.log10(halfStep));
  const step=([1,2,2.5,5,10].find(n=>n*order>=halfStep) ?? 10)*order;
  const limit=step*2;
  const x=(v:number)=>318+v/limit*140;
  const captions=[t.metrics[0]?.label.includes('产量')?'产量变化影响':'业务量变化影响','单位能耗变化影响','综合能耗变化'];
  const labels = ['规模贡献', '强度贡献', '净变化'];
  const barColor = (value: number, index: number) => index === 2 ? '#54788a' : value < 0 ? '#09956c' : '#c47b2b';
  const signedValue = (value: number) => (value > 0 ? '+' : '') + value.toFixed(2);
  const heading = <figcaption>综合能耗变化分解 <span>{comparisonPeriod(t.periodLabel)} · tce</span></figcaption>;
  if (compact) return <figure className="report-trend-figure contribution-figure">
    {heading}
    <div className="opportunity-contribution">
      {values.map((value, index) => <div className="opportunity-contribution-row" key={labels[index]}>
        <span>{labels[index]}<small>{captions[index]}</small></span>
        <svg viewBox="0 0 200 36" preserveAspectRatio="none" aria-hidden="true">
          {[0, 50, 100, 150, 200].map(position => <line key={position} x1={position} x2={position} y1="0" y2="36"
            vectorEffect="non-scaling-stroke" stroke={position === 100 ? '#82998d' : '#dce7e0'}/>)}
          <line x1="100" x2={100 + value / limit * 100} y1="18" y2="18" strokeWidth="14" stroke={barColor(value, index)}/>
        </svg>
        <strong>{signedValue(value)}</strong>
      </div>)}
      <div className="opportunity-contribution-axis" aria-hidden="true">
        <span>{Number((-limit).toPrecision(4))}</span><span>0</span><span>{Number(limit.toPrecision(4))}</span>
      </div>
    </div>
  </figure>;
  return <figure className="report-trend-figure contribution-figure">{heading}
    <svg className="report-trend-svg" viewBox="0 0 530 164" role="img" aria-label="规模、强度及综合能耗变化贡献">
      {[-2,-1,0,1,2].map(n=><g key={n}><line x1={x(n*step)} x2={x(n*step)} y1="5" y2="135" stroke={n?'#dce7e0':'#82998d'}/><text x={x(n*step)} y="155" textAnchor="middle">{Number((n*step).toPrecision(4))}</text></g>)}
      {values.map((v,i)=>{
        const y=24+i*43, label=labels[i];
        return <g key={label}><text x="4" y={y}>{label}</text><text className="contribution-note" x="4" y={y+14}>（{captions[i]}）</text>
          <line x1={x(0)} x2={x(v)} y1={y} y2={y} strokeWidth="20" stroke={barColor(v,i)}/>
          <text x={x(v)+(v<0?-5:5)} y={y+4} textAnchor={v<0?'end':'start'}>{signedValue(v)}</text></g>;
      })}
    </svg><ul className="report-chart-readings">{values.map((v,i)=><li key={i}><span>{['规模贡献','强度贡献','净变化'][i]}（{captions[i]}）</span><strong>{displayMetric(v,'tce')}</strong></li>)}</ul></figure>;
}
