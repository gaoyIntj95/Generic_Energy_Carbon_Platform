import { createHash } from 'node:crypto';
import type { BudgetInput } from '../../src/modules/energy-efficiency/budgetAnalysis.ts';

export type ChronosForecast = {
  model: string;
  revision: string;
  run_id: string;
  series: string;
  unit: string;
  data_version: string;
  months: string[];
  forecast: { p10: number[]; p50: number[]; p90: number[] };
  inference_seconds: number;
  annual_interval?: { year: number; unit: string; aggregation: string; p10: number; p50: number; p90: number } | null;
  cached: boolean;
};

const endpoint = () => (process.env.CHRONOS_URL ?? 'http://127.0.0.1:8124').replace(/\/$/, '');

function monthStart(year: number, month: number) {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

type Series = { year: number; scope: string; closedMonths: number; previous: (number | null)[]; actual: (number | null)[]; production?: Extract<BudgetInput, {kind: 'energy'}>['production'] };
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export async function predictBudget(input: Series, series = '综合能耗', plan?: number[], unit = 'tce') {
  const end = input.closedMonths;
  const horizon = 12 - end;
  const target = [...input.previous, ...input.actual.slice(0, end)];
  if (end < 1 || horizon < 1 || input.previous.length !== 12 || target.length !== 12 + end || !target.every(valid))
    throw new Error('缺少连续的历史月度用能。');
  const production = plan && input.production && [...input.production.previous, ...input.production.actual.slice(0,end)];
  if (plan && (!production || !production.every(valid) || production.length !== target.length || plan.length !== horizon || !plan.every(v => valid(v) && v > 0)))
    throw new Error('请补齐历史产量及各月计划。');
  const months = target.map((_,i) => monthStart(i < 12 ? input.year-1 : input.year, i%12+1));
  const payload = { series, unit, months, target, horizon, ...(plan && {production, plan}) };
  const data_version = createHash('sha256').update(JSON.stringify([input.scope, payload.months, target, production ?? null])).digest('hex');
  const response = await fetch(endpoint() + '/api/v1/predict', { method:'POST', headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(60000), body:JSON.stringify({...payload,data_version}) });
  if (!response.ok) throw new Error('Chronos-2 预测服务不可用。');
  const result = await response.json() as ChronosForecast;
  const q = result.forecast;
  if (result.model !== 'amazon/chronos-2' || !result.revision || !result.run_id || result.unit !== unit || result.series !== series || result.data_version !== data_version
    || result.months?.length !== horizon || result.months.some((date,i)=>date !== monthStart(input.year,end+i+1))
    || !q || ![q.p10,q.p50,q.p90].every(a=>Array.isArray(a) && a.length===horizon && a.every(valid))
    || q.p50.some((v,i)=>v<q.p10[i] || v>q.p90[i])) throw new Error('模型返回的期间、口径或分位数无效。');
  return result;
}

export async function budgetModelForecast(input: BudgetInput): Promise<import('../../src/modules/energy-efficiency/budgetAnalysis.ts').BudgetModelForecast> {
  const end = input.closedMonths ?? 0;
  const period = (input.year - 1) + '年1月 至 ' + input.year + '年' + end + '月';
  if (input.kind === 'carbon') {
    const basis = input.monthly;
    if (!basis?.activitySources?.length || !basis.historySource || !basis.activitySources.every(s=>s.activity)) throw new Error('缺少可核对的分来源活动量和因子。');
    for (const key of ['actual','previous'] as const) {
      const n = key === 'actual' ? end : 12;
      for (let i=0;i<n;i++) {
        const total = basis.activitySources.reduce((sum,s)=>sum+(s[key][i] ?? NaN),0);
        if (!valid(total) || !valid(basis[key][i]) || Math.abs(total-basis[key][i]!)>1e-6) throw new Error('分来源覆盖范围与合计不一致。');
      }
    }
    const fixed = (basis.annualSupplement ?? []).reduce((sum,s)=>sum+s.value,0)/12;
    const points = Array<number>(12-end).fill(fixed);
    const runs: ChronosForecast[] = [];
    for (const source of basis.activitySources) {
      const activity = source.activity!;
      if (!Number.isFinite(activity.rate) || activity.rate<=0 || !activity.unit || !activity.factorVersion) throw new Error('活动量单位或因子版本无效。');
      for (const key of ['actual','previous'] as const) {
        const count = key==='actual' ? end : 12;
        if (source[key].length < count || activity[key].length < count || !activity[key].slice(0,count).every((v,i)=>valid(v) && valid(source[key][i]) && Math.abs(v*activity.rate-source[key][i]!)<1e-6)) throw new Error('活动量与排放台账不一致。');
      }
      const r = await predictBudget({...activity,year:input.year,scope:input.scope,closedMonths:end},source.id,undefined,activity.unit);
      runs.push(r);
      r.forecast.p50.forEach((v,i)=>{points[i]+=v*activity.rate;});
    }
    if (runs.some(r=>r.revision!==runs[0].revision)) throw new Error('各来源模型版本不一致。');
    const used = basis.actual.slice(0,end).reduce<number>((a,v)=>a+v!+fixed,0);
    return {model:'Chronos-2', version:runs[0].revision,runId:runs.map(r=>r.run_id).join('/'),points,
      yearEnd:used+points.reduce((a,b)=>a+b,0),method:'分来源活动量月度P50乘适用排放因子，再加年度分摊。',inputPeriod:period,variables:basis.activitySources.map(s=>s.name)};
  }
  if (!input.comparable) throw new Error('历史用能口径不可比。');
  const r = await predictBudget(input);
  const used = input.actual.slice(0,end).reduce<number>((s,v)=>s+v!,0);
  const yearEnd = used + r.forecast.p50.reduce((a,b)=>a+b,0);
  const one = end === 11;
  return {model:'Chronos-2',runId:r.run_id,version:r.revision,yearEnd,inputPeriod:period,variables:['历史月度用能'],
    method:'全年点预测为累计实绩加剩余各月P50。',monthlyQuantiles:r.forecast,
    ...(one && {statistic:'median',annualInterval:{year:input.year,unit:'tce',aggregation:'累计实绩加单月分位数',
      p10:used+r.forecast.p10[0],p50:yearEnd,p90:used+r.forecast.p90[0]}})};
}
