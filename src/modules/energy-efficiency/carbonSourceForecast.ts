export interface SourceEvidence {
  id: string;
  name: string;
  basis: string;
  category: 'process' | 'other';
  notApplicable?: boolean;
  comparable?: boolean;
  actual?: number[];
  activityPlan?: number[];
  factor?: number;
  historicalEmission?: number;
  historicalOutput?: number;
  productionPlan?: number[];
  priorMonths?: number[];
  annualReference?: { year:number; confirmed:boolean; emission:number };
}
const valid = (n:unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const series = (v:number[] | undefined,n:number): v is number[] => Array.isArray(v) && v.length === n && v.every(valid);
const total = (a:number[]) => a.reduce((s,n)=>s+n,0);

export function forecastSource(e:SourceEvidence, end:number, year:number) {
  let status = '数据不足、未覆盖';
  let method = '缺少可靠且可比的预测依据';
  let value:number|null = null;
  let months:number[] = [];
  let actual:number[] = [];
  let intensity:number|null = null;
  if (e.notApplicable) {
    status = '经确认不涉及';
    method = '核算清单已确认不适用';
  } else if (e.comparable) {
    if (series(e.actual,end)) {
      if (series(e.activityPlan,12-end) && valid(e.factor)) {
        months = e.activityPlan.map(q => q * e.factor!);
        method = '计划活动量 × 同口径核算因子';
      } else if (e.category === 'process' && valid(e.historicalEmission) && valid(e.historicalOutput)
        && e.historicalOutput > 0 && series(e.productionPlan,12-end)) {
        intensity = e.historicalEmission / e.historicalOutput;
        months = e.productionPlan.map(q => q * intensity!);
        method = '历史单位产品排放 × 同产品计划产量';
      } else if (end > 0 && series(e.priorMonths,12) && total(e.priorMonths.slice(0,end)) > 0) {
        const ratio = total(e.actual) / total(e.priorMonths.slice(0,end));
        months = e.priorMonths.slice(end).map(q => q * ratio);
        method = '同来源月度同比规则';
      }
      if (months.length || end === 12) {
        actual = e.actual;
        value = total(actual) + total(months);
        status = '正常预测';
      }
    }
    const ref = e.annualReference;
    if (value === null && ref?.confirmed && Number.isInteger(ref.year) && ref.year < year && valid(ref.emission)
      && (!e.actual || e.actual.filter(valid).reduce((sum,n) => sum+n,0) <= ref.emission)) {
      value = ref.emission;
      status = '参考估算';
      method = ref.year + '年已确认全年值，仅计入年度汇总';
    }
  }
  return {id:e.id,name:e.name,basis:e.basis,status,method,value,actual,months,intensity,plan:e.productionPlan};
}
export type SourceResult = ReturnType<typeof forecastSource>;
export function sourceSummary(rows:SourceResult[]) {
  return rows.map(r => r.name + '：' + r.status + (r.value === null ? '' : ' ' + r.value.toLocaleString('zh-CN',{maximumFractionDigits:2}) + ' tCO₂e') + '（' + r.method + '）').join('。');
}
