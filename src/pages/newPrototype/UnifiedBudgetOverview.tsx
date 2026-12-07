import { useState } from 'react';
import { budgetAmount, budgetPercent, type BudgetDiagnosis, type BudgetSnapshot } from '../../modules/energy-efficiency/budgetAnalysis';
import { summarizeUnifiedBudget, type JointJudgmentSide } from './UnifiedBudgetJudgment';
import { BudgetFindingCards } from './BudgetFindingCards';
import { BalanceDrawerIcon } from './BalanceDrawerIcon';
import css from './UnifiedBudgetOverview.module.css';

export interface BudgetSide {
  snapshot: BudgetSnapshot;
  diagnosis?: BudgetDiagnosis;
  error?: string;
}
const label = { energy: '用能', carbon: '碳排放' };
const colors = { energy: '#00895e', carbon: '#2874ae' };
const months = Array.from({ length: 12 }, (_, index) => index);
const amount = (value: number | null) => value === null ? '—' : budgetAmount(value);

function restricted(d: BudgetDiagnosis) {
  return d.kind === 'carbon' && d.budget.gap === null;
}

function BudgetCard({ side, onRetry }: { side: BudgetSide; onRetry: () => void }) {
  const kind = side.snapshot.current.kind;
  const d = side.diagnosis;
  const b = d?.budget;
  const limited = !!d && restricted(d);
  const target = b?.target;
  const yearEnd = b?.yearEnd ?? null;
  const comparable = !!d && !limited && target != null && target > 0;
  const rate = kind === 'carbon' ? b?.carbonRate?.kind === 'official' ? b.carbonRate.rate : null
    : comparable && yearEnd !== null ? yearEnd / target * 100 : null;
  const rateLabel = (b?.complete ? '实际' : '预计') + '预算执行率';
  const actualOver = comparable ? b?.actualOver : null;
  const gap = comparable ? b?.gap ?? null : null;
  // 目标为预算内进度条的满刻度。超额时扩展坐标，保留 100% 目标刻线。
  const maximum = Math.max(target ?? 0, yearEnd ?? 0);
  const head = b?.complete ? '全年实际' : '全年预计';
  const carbonNote = !b || !limited ? null : target == null ? '请到碳排放预算管理中配置年度目标。'
    : target <= 0 ? '请到碳排放预算管理中核对年度目标。'
    : b.carbonScope === 'unknown' ? '请到碳排放预算管理的「调整目标」核对预算范围。'
    : b.missingSourceNames?.length ? '请补齐以下排放来源的数据：' + b.missingSourceNames.join('、') + '。'
    : '请核对预算范围内的活动量及排放因子。';
  return <section className={css.card} data-kind={kind} aria-label={label[kind] + '预算卡'}>
    <header><h4><BalanceDrawerIcon name={kind === 'energy' ? 'energy' : 'leaf'} />{label[kind]}预算</h4></header>
    {!d || !b ? <p role="status">{side.error ?? '正在读取预算分析…'} {side.error && <button onClick={onRetry}>重新读取</button>}</p> : <>
      <small>{kind === 'carbon' ? b.complete ? '全年核算排放' : b.actual.length === 12 ? '全年碳排放估算' : '全年预计碳排放' : head} · {b.unit}</small><strong className={css.number}>{amount(yearEnd)}</strong>
      {rate !== null && b.used !== null && <div className={css.progressGroup}>
        <div>{rateLabel} <b>{budgetPercent(rate)}</b></div>
        <div className={css.track} data-over={rate > 100} role="img" tabIndex={0}
          aria-label={`${rateLabel} ${budgetPercent(rate)}。累计${kind==='carbon'?'排放估算':'实际'} ${amount(b.used)} ${b.unit}。剩余月份预测 ${amount(b.forecastRemaining)} ${b.unit}。`}
          title={`累计${kind==='carbon'?'排放估算':'实际'} ${amount(b.used)} ${b.unit} · 剩余月份预测 ${amount(b.forecastRemaining)} ${b.unit}`}>
          <i title="累计" style={{ width: (b.used / maximum * 100) + '%' }} />
          {kind === 'carbon' ? b.forecastRemaining !== null && b.forecastRemaining > 0 && <i title="剩余预测" style={{ width: (b.forecastRemaining / maximum * 100) + '%' }} />
            : yearEnd !== null && yearEnd > b.used && <i title="剩余预测" style={{ width: ((yearEnd - b.used) / maximum * 100) + '%' }} />}
          {rate > 100 && <em style={{ left: (target! / maximum * 100) + '%' }} title="年度目标 100%" />}
        </div>
      </div>}

      <dl className={css.target}><div><dt>年度目标</dt><dd>{amount(target ?? null)} {b.unit}</dd></div></dl>
      {carbonNote && <p className={css.carbonBasis}>{carbonNote}</p>}
      {gap !== null && <p className={css.note}>{b.conditional && '按当前折标范围，'}{gap === 0 ? '全年与预算持平' : (b.complete ? '实际' : '预计') + (gap > 0 ? kind === 'carbon' ? '超预算量 ' : '超额 ' : kind === 'carbon' ? '预算余量 ' : '余量 ') + budgetAmount(Math.abs(gap)) + ' ' + b.unit}{rate !== null && rate > 100 && ' · 刻线为年度目标'}</p>}
      {gap === null && actualOver != null && actualOver > 0 && <p>已录实绩至少超出 {amount(actualOver)} {b.unit}</p>}
      {!limited && target === 0 && <p>零目标待核实</p>}
      {!limited && target === null && <p>尚未配置本年度目标</p>}
    </>}
  </section>;
}

function monthly(side: BudgetSide, index: number) {
  const input = side.snapshot.current;
  const d = side.diagnosis;
  if (!d || (input.kind === 'carbon' && (input.annual || d.annual))) return;
  const b = d.budget;
  const cutoff = input.closedMonths ?? 0;
  if (index < b.actual.length) return { value: b.actual[index], predicted: false };
  if (index < cutoff) {
    if (input.kind === 'carbon' && b.targetSources?.length) return;
    const raw = input.kind === 'energy' ? input.actual[index] : input.monthly?.actual[index];
    if (raw == null) return;
    const fixed = input.kind === 'carbon' ? (input.monthly?.annualSupplement ?? []).reduce((sum, s) => sum + s.value / 12, 0) : 0;
    return { value: raw + fixed, predicted: false };
  }
  const value = b.forecastMonths[index - cutoff];
  if (value !== undefined) return { value, predicted: true };
}

function Trend({ sides }: { sides: BudgetSide[] }) {
  const [active, setActive] = useState<number | null>(null);
  const x = (i: number) => 224 + i * 62;
  const rows = sides.map(side => {
    const d = side.diagnosis;
    const cutoff = side.snapshot.current.closedMonths ?? 0;
    const series = months.map(i => monthly(side, i));
    const model = !d?.physical && d?.modelForecast?.runId && d.budget.forecast === d.modelForecast.yearEnd ? d.modelForecast : undefined;
    const q = model?.monthlyQuantiles;
    const horizon = 12 - cutoff;
    const band = q && horizon > 0 && [q.p10,q.p50,q.p90].every(values =>
      Array.isArray(values) && values.length === horizon && values.every(value => Number.isFinite(value) && value >= 0))
      && q.p50.every((value,index) => q.p10[index] <= value && value <= q.p90[index]
        && series[cutoff+index]?.predicted && series[cutoff+index]?.value === value) ? q : undefined;
    return { kind: side.snapshot.current.kind, d, series, cutoff, model, band };
  });
  const pointOnly = rows.filter(({series,band})=>series.some(p=>p?.predicted)&&!band).map(({kind})=>label[kind]);
  const hasIntervals = rows.some(row => row.band);
  const models = rows.filter(row => row.model).map(row => label[row.kind] + ' · ' + row.model!.model);
  return <section className={css.chart} aria-label="能碳趋势与智能预测">
    <header className={css.trendHeader}>
      <h4><BalanceDrawerIcon name="trendUp"/>能碳趋势与智能预测</h4>
      <div className={css.legend}>
        <span><i/>历史数据</span>
        <span><i data-prediction="true"/>{hasIntervals ? 'P50预测' : '点预测'}</span>
        {hasIntervals && <span><i data-interval="true"/>P10—P90预测区间</span>}
      </div>
    </header>
    {!!models.length && <small className={css.trendModel}>{models.join(' / ')}</small>}
    <div className={css.trendPlot} onMouseLeave={() => setActive(null)}>
      {rows.map(({kind},index) => <div key={kind} className={css.trendMetric} data-kind={kind} style={{top:(26+index*154)/330*100+'%'}}>
        <BalanceDrawerIcon name={kind==='energy'?'energy':'leaf'}/>
        <span><b>{kind==='energy'?'综合能耗':'碳排放'}</b><small>({kind==='energy'?'tce':'tCO₂e'})</small></span>
      </div>)}
    <svg viewBox="0 0 960 330" aria-label="分月能耗与排放趋势">
      {rows.map(({ kind, series, cutoff, band }, row) => {
        const color = colors[kind], top = row * 154 + 26;
        const values = series.flatMap(p => p ? [p.value] : []).concat(band?.p10 ?? [],band?.p90 ?? []);
        const low = values.length ? Math.min(...values) : 0;
        const high = values.length ? Math.max(...values) : 0;
        const span = Math.max(high-low,high*0.06,1);
        const rawStep = span / 3;
        const magnitude = 10 ** Math.floor(Math.log10(rawStep));
        const step = [1,2,2.5,5,10].find(value => value*magnitude >= rawStep)! * magnitude;
        const min = Math.max(0,Math.floor((low-span*0.05)/step)*step);
        const max = Math.ceil((high+span*0.05)/step)*step || step;
        const ticks = Array.from({length:Math.round((max-min)/step)+1},(_,i)=>min+i*step);
        const y = (v:number) => top+108-(v-min)/(max-min)*108;
        const boundary = x(cutoff)-31;
        const last = band ? band.p50.length-1 : -1;
        const anchor = series[cutoff-1];
        const points = (values:number[]) => values.map((v,i) => x(cutoff+i)+','+y(v));
        const anchorPoints = anchor ? [x(cutoff-1)+','+y(anchor.value)] : [];
        const upperBoundary = band ? [...anchorPoints,...points(band.p90)].join(' ') : '';
        const lowerBoundary = band ? [...anchorPoints,...points(band.p10)].join(' ') : '';
        return <g key={kind}>
          {cutoff < 12 && <line x1={boundary} x2={boundary} y1={top} y2={top+108} stroke="#8b9c96" strokeDasharray="5 5"/>}
          {ticks.map(v => <g key={v}><line x1="212" x2="936" y1={y(v)} y2={y(v)} stroke="#e4ece9"/>
            <text x="196" y={y(v)+5} textAnchor="end" fill="#52655c">{amount(v)}</text></g>)}
          {band && <g data-forecast-interval={kind}>
            <polygon points={[...anchorPoints,...points(band.p90),...points(band.p10).reverse()].join(' ')} fill={color} opacity=".18"/>
            <polyline points={upperBoundary} fill="none" stroke={color} strokeWidth="1" opacity=".5"/>
            <polyline points={lowerBoundary} fill="none" stroke={color} strokeWidth="1" opacity=".5"/>
            <title>各预测月区间来自 P10—P90 分位数，历史末点至首个预测月为视觉连接。</title>
          </g>}
          {band && <g stroke={color}>
            <line x1={x(11)} x2={x(11)} y1={y(band.p90[last])} y2={y(band.p10[last])}/>
            {[band.p90[last],band.p10[last]].map((v,i)=><line key={i} x1={x(11)-5} x2={x(11)+5} y1={y(v)} y2={y(v)}/>)}
            <g fill={color} stroke="none" fontSize="11">
              <text x={x(11)-9} y={y(band.p50[last])-10} textAnchor="end">P50</text>
            </g></g>}
          {series.map((p,i) => p && <g key={i}>
            {series[i-1] && <line x1={x(i-1)} x2={x(i)} y1={y(series[i-1]!.value)} y2={y(p.value)} stroke={color} strokeWidth="2.6" strokeDasharray={p.predicted?'5 4':undefined}/>}
            {active===i && <circle cx={x(i)} cy={y(p.value)} r="9" fill={color} opacity=".16"/>}
            <circle cx={x(i)} cy={y(p.value)} r={active===i || p.predicted ? 4.8 : 3.2} fill={color}
              stroke={active===i?'white':undefined} strokeWidth="1.4"/></g>)}
          {!values.length && <text x="360" y={top+38}>暂无分月数据</text>}
        </g>;
      })}
      {active !== null && <line x1={x(active)} x2={x(active)} y1="26" y2="288" stroke="#808d89" strokeDasharray="3 5" pointerEvents="none"/>}
      {months.map(i => <g key={i}><text x={x(i)} y="319" textAnchor="middle" fill="#314c40">{i+1}月</text>
        <rect x={x(i)-30} y="20" width="60" height="300" fill="transparent" tabIndex={0} aria-label={(i+1)+'月'} onFocus={()=>setActive(i)} onBlur={()=>setActive(null)} onMouseEnter={()=>setActive(i)}/></g>)}
    </svg>
    {active !== null && <div className={css.readout} role="status" style={{left:active>=8?'18%':undefined}}><b>{active+1}月</b>{rows.map(({kind,series,band,cutoff,d})=>{
      const p=series[active], j=active-cutoff;
      return <div key={kind} className={css.readoutRow} data-kind={kind}>
        <i/>{label[kind]} · {p ? (p.predicted ? band ? 'P50 '+amount(p.value)+' '+d?.budget.unit+'，P10 '+amount(band.p10[j])+' 至 P90 '+amount(band.p90[j]) : '点预测 '+amount(p.value)+' '+d?.budget.unit : (kind==='carbon'?'历史估算 ':'实际 ')+amount(p.value)+' '+d?.budget.unit) : '缺少记录'}
      </div>;
    })}</div>}
    </div>
    <p className={css.chartNote}><BalanceDrawerIcon name="info"/><span>{pointOnly.length
      ? pointOnly.join('、')+'当前仅提供点预测。'+(pointOnly.length===rows.length && rows.every(row=>row.d?.physical)?' 按分品种实物量折算。':'')
      : rows.some(row=>row.band) ? '阴影表示各月 P10—P90 预测区间。' : '当前暂无可用的剩余月份预测。'}
      {pointOnly.length>0 && hasIntervals && ' 点预测曲线未标注为 P50。'}
      {hasIntervals && ' 历史末点至首个预测月仅为视觉连接。'}
      {rows.some(row=>row.d?.forecastNotice) && ' 有预测采用降级方法，原因见完整报告。'}</span></p>

  </section>;
}

export function UnifiedBudgetOverview({ sides, judgmentSides, loading, disabled, onRetry }: {
  sides: BudgetSide[]; judgmentSides?: JointJudgmentSide[]; loading?: boolean; disabled?: boolean;
  onRetry: (input: BudgetSnapshot) => void;
}) {
  const judgments = judgmentSides ?? sides.map(side => ({
    kind:side.snapshot.current.kind, input:side.snapshot.current, diagnosis:side.diagnosis, onRetry:()=>onRetry(side.snapshot),
  }));
  const summary = summarizeUnifiedBudget(judgments);
  const accepted = (judgmentSides ?? []).flatMap(side => {
    if (!side.diagnosis) return [];
    return (side.opening?.judgment?.items ?? []).flatMap(item => {
      const text = (item.origin === 'ai' ? item.analysis : item.supplement)?.trim();
      if (!text || text.length > 140) return [];
      return [{ title: label[side.kind]+' · '+item.title, detail: text, refs:item.sources.map(source=>source.id),
        kind:side.kind, sources:item.sources, limitation:item.limitation }];
    });
  });
  const failed = (judgmentSides ?? []).filter(side => side.opening?.status==='failed' || side.opening?.judgment?.aiFailure);
  const cutoffs = [...new Set(sides.flatMap(s => s.diagnosis?.cutoff && s.diagnosis.cutoff !== '未记录' ? [s.diagnosis.cutoff] : []))];
  return <div className={css.overview}>
    <section className={css.annualOverview} aria-label="年度能碳预算综合研判">
      <div className={css.summary}>
        <div className={css.summaryTop}><div className={css.verdictLabel}><BalanceDrawerIcon name="target"/>年度能碳预算综合研判</div>
          {cutoffs.length===1 && <small>{cutoffs[0]}</small>}</div>
        <h4>{sides.every(side=>!side.diagnosis && !side.error) ? '正在读取年度预算' : summary.title}</h4><p>{sides.some(side=>side.diagnosis || side.error) && summary.evidence}{accepted[1] && ' '+accepted[1].detail}</p>
        {!!failed.length && !loading && <button type="button" disabled={disabled} onClick={()=>failed.forEach(side=>side.onRetry())}>重试 AI 研判</button>}
      </div>
      <div className={css.cards}>{sides.map(s => <BudgetCard key={s.snapshot.current.kind} side={s} onRetry={() => onRetry(s.snapshot)}/>)}</div>
      {sides.some(s => s.diagnosis?.budget.forecastRate != null || (s.diagnosis?.budget.complete && s.diagnosis.budget.gap != null)) &&
        <div className={css.progressKey}><span>累计实际或估算</span><span>剩余预测</span><span>预算余量</span></div>}
    </section>
    <Trend sides={sides}/>
    <BudgetFindingCards sides={sides} insights={accepted} judgments={judgments}/>
  </div>;
}
