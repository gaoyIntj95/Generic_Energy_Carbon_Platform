import type { EnergyQueryDataset } from '../../mocks/energyAnalysisV4Mock';
import { buildEnergyQueryDataset, getEnergyQueryConsumptionProfile, ENERGY_QUERY_CURRENT_YEAR, ENERGY_QUERY_REPORTED_MONTH } from '../../mocks/energyQuerySelector';
import { listEnergyUnits } from '../../mocks/energyUnitMockStore';
import s from './QueryOverview.module.css';
const number = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export function exportQueryCsv(data: EnergyQueryDataset, period: string, scope: string) {
  const cells = [['统计期间', '统计对象', '用能单元', '能源类别', '能源品种', '实物量', '单位', '折标量（tce）', '占比（%）', '同比（%）', '环比（%）'], ...data.rows.map(r => [period, scope, r.energyUnitName, r.analysisCategory, r.energyTypeName, r.physicalAmount, r.measurementUnit, r.standardCoalAmount, r.share, r.yearOnYear, r.monthOnMonth ?? '—']), [period, scope, '合计', '', '', '', '', data.total, data.total ? 100 : '—', data.yearOnYear, data.monthOnMonth ?? '—']];
  const csv = '\ufeff' + cells.map(row => row.map(v => '"' + String(v).replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"').join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `能源消费明细-${period}-${scope}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function QueryOverview({data, year, month, period, unitId, scope}: {data: EnergyQueryDataset; year: number; month: number; period: 'month'|'year'; unitId?: string; scope: string}) {
  const monthly = period === 'month';
  const limit = monthly ? month : year === ENERGY_QUERY_CURRENT_YEAR ? ENERGY_QUERY_REPORTED_MONTH : 12;
  const query = (y: number, m: number, p = period, id = unitId) => buildEnergyQueryDataset({year:y, month:m, period:p, energyUnitId:id});
  const previous = query(year - 1, limit);
  const baseline = monthly ? (month > 1 ? query(year, month - 1) : null) : previous;
  const available = (d: EnergyQueryDataset, m: number) => d.rows.length > 0 && d.rows.every(r => getEnergyQueryConsumptionProfile(r, m).months.find(x => x.month === m)?.standardCoalAmount != null);
  const comparable = (d: EnergyQueryDataset | null, m: number) => d && d.rows.length > 0 && (!monthly || available(d,m));
  const validCurrent = !monthly || available(data,month);
  const changes = data.rows.flatMap(r => {
    const before = baseline?.rows.find(b => b.energyQueryRowId.split(':').at(-1) === r.energyQueryRowId.split(':').at(-1));
    if (!before || !validCurrent || !comparable(baseline, month - 1)) return [];
    return [{name:r.energyTypeName, delta:r.standardCoalAmount - before.standardCoalAmount, rate:before.standardCoalAmount > 0 ? (r.standardCoalAmount / before.standardCoalAmount - 1)*100 : null}];
  });
  const top = changes.filter(r=>r.delta>0).sort((a,b)=>b.delta-a.delta).slice(0,3);
  const focus = changes.filter(r=>r.rate !== null && r.rate>0).sort((a,b)=>b.rate!-a.rate!).slice(0,3);
  const points = Array.from({length:limit},(_,i)=> {const d=query(year,i+1,'month'); const old=query(year-1,i+1,'month');return {value:available(d,i+1)?d.total:null, old:available(old,i+1)?old.total:null};});
  const max = Math.max(1,...points.flatMap(p=>[p.value??0,p.old??0]))*1.18;
  const children = listEnergyUnits(year).filter(u=>u.parentEnergyUnitId === (unitId??null)).map(u=>({name:u.energyUnitName, data:query(year,month,period,u.energyUnitId)})).sort((a,b)=>b.data.total-a.data.total);
  const largest = Math.max(1,...children.map(u=>u.data.total));
  let offset=0; const gradient=data.structure.map(r=>{const start=offset;offset+=r.share;return `${r.color} ${start}% ${offset}%`;}).join(',');
  const change = (n: number|null) => <strong className={n === null || n===0 ? s.neutral : n>0?s.up:s.down}>{n===null?'—':`${n>0?'+':''}${n.toFixed(1)}% ${n>0?'↑':n<0?'↓':''}`}</strong>;
  const comparison=monthly?'环比':'同比';
  return <>
    <div className={s.metrics} data-prd="REQ-QUERY-SUMMARY"><article><i>ϟ</i><div><span>综合能耗</span><strong>{number(data.total)} <small>tce</small></strong><p>{year}年{monthly ? `${month}月` : '度'} · {scope}</p></div></article><article><i>▥</i><div><span>同比变化</span>{change(validCurrent && comparable(previous,month) && previous.total>0?data.yearOnYear:null)}<p>较上年同期</p></div></article><article><i>↗</i><div><span>环比变化</span>{change(monthly && validCurrent && comparable(baseline,month-1) && baseline!.total>0?data.monthOnMonth??null:null)}<p>{monthly?'较上月':'年度统计不适用'}</p></div></article></div>
    <div className={s.charts}><section className={s.card} data-prd="REQ-QUERY-SUMMARY"><h3>综合能耗变化趋势 <small>tce</small></h3><p>{year}年1—{limit}月 · {scope}</p><svg viewBox="0 0 560 250" role="img" aria-label="本年度月度能耗柱图及上年同期折线"><defs><linearGradient id="queryGreen" x2="0" y2="1"><stop stopColor="#32b790"/><stop offset="1" stopColor="#a3e1cf"/></linearGradient></defs>{[0,1,2,3,4].map(i=><g key={i}><line x1="54" x2="550" y1={210-i*43} y2={210-i*43} stroke="#dee8e5" strokeDasharray="4 4"/><text x="48" y={214-i*43} textAnchor="end">{number(max*i/4)}</text></g>)}{points.map((p,i)=>{const x=65+i*480/limit;return <g key={i}>{p.value!==null?<><rect x={x} y={210-p.value/max*172} width={Math.min(28,320/limit)} height={p.value/max*172} rx="3" fill={monthly&&i===month-1?'#009b68':'url(#queryGreen)'}><title>{i+1}月：{number(p.value)} tce</title></rect><text x={x+12} y={202-p.value/max*172} textAnchor="middle">{Math.round(p.value).toLocaleString('zh-CN')}</text></>:<text x={x+12} y="200" textAnchor="middle">—</text>}<text x={x+12} y="232" textAnchor="middle">{i+1}月</text>{p.old!==null&&<circle cx={x+12} cy={210-p.old/max*172} r="3" fill="#308ac7"><title>上年{i+1}月：{number(p.old)} tce</title></circle>}{i>0&&p.old!==null&&points[i-1].old!==null&&<line x1={65+(i-1)*480/limit+12} x2={x+12} y1={210-points[i-1].old!/max*172} y2={210-p.old/max*172} stroke="#308ac7"/>}</g>;})}</svg><p className={s.key}>绿色柱：本年 蓝色线：上年同期 —：未填报</p></section>
    <section className={s.card} data-prd="REQ-QUERY-STRUCTURE"><h3>能源消费结构</h3><p>{scope} · {year}年{monthly?`${month}月`:''}</p><div className={s.structure}><div className={s.donut} style={{background:gradient?`conic-gradient(${gradient})`:'#edf2f1'}}><div><span>合计</span><b>{number(data.total)}</b><span>tce</span></div></div><div className={s.legend}>{data.structure.map(r=><div key={r.label}><i style={{background:r.color}}/><span>{r.label}</span><b>{r.share.toFixed(1)}%</b><span>{number(r.amount)} tce</span></div>)}</div></div></section>
    <section className={s.card}><h3>能耗增加 TOP3 <small>tce</small></h3><p>按{comparison}折标增量排序</p>{top.length?top.map((r,i)=><div className={s.rank} key={r.name}><b>{i+1}</b><span>{r.name}</span><div className={s.track}><i style={{width:`${r.delta/top[0].delta*100}%`}}/></div><em>+{number(r.delta)}</em></div>):<p className={s.empty}>{changes.length?'本期无能源消费增加项':'暂无可比较的能源消费数据'}</p>}</section></div>
    <div className={s.lower}><section className={s.card}><h3>用能单元分布 <small>tce</small></h3><p>{scope} · 直接下级用能单元，按综合能耗排序</p>{children.length?children.map(u=><div className={s.unit} key={u.name}><span>{u.name}</span><div className={s.track}><i style={{width:`${u.data.total/largest*100}%`}}/></div><b>{u.data.rows.length?number(u.data.total):'—'}</b><span>{u.data.rows.length&&data.total>0?`${(u.data.total/data.total*100).toFixed(1)}%`:'—'}</span></div>):<p className={s.empty}>当前用能单元无直接下级单元</p>}</section><section className={s.card}><h3>重点关注</h3>{focus.length?focus.map(r=><div className={s.focus} key={r.name}><i>↗</i><div><b>{r.name}消费{comparison}增加</b><p>本期折标量较{monthly?'上月':'上年同期'}增加。</p></div><strong>+{r.rate!.toFixed(1)}%</strong></div>):<p className={s.empty}>暂无可比较的正向变化</p>}</section></div>
  </>;
}
