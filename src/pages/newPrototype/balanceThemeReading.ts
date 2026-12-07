import type { BalanceTheme } from '../../modules/energy-efficiency/balanceAiContract';
import { displayMetric } from './balanceResultFocus';

export function pretty(text: string) {
  return text.replace(/[-+]?\d+\.\d{3,}%/g, n=>Number.parseFloat(n).toLocaleString('zh-CN',{maximumFractionDigits:2})+'%');
}

export function driver(t:BalanceTheme) {
  const d=t.decomposition;
  if (!d) {
    if(t.kind==='allocation') {
      const [available,distributed]=t.metrics;
      if(available?.value && distributed?.value!=null) return '分配给一级用能单元的量占厂内可分配量的 '+(100*distributed.value/available.value).toFixed(2)+'%。'+t.conclusion;
    }
    if(t.kind==='benchmark') return '本期实际值为 '+displayMetric(t.metrics[0].value,t.unit)+'，适用目标为 '+displayMetric(t.metrics[1].value,t.unit)+'。';
    if(t.basis==='valid-month-average' && t.metrics.length>=3) {
      const [value,mean,delta]=t.metrics;
      return value.label+'为 '+displayMetric(value.value,value.unit)+'，纳入计算的月份平均用量为 '+displayMetric(mean.value,mean.unit)+'，与该均值相比变化 '+displayMetric(delta.value,delta.unit)+'。';
    }
    return pretty(t.explanation || t.conclusion);
  }
  const {scale,intensity,net}=d;
  if(!scale && !intensity) return '与比较期相比，业务量和单位业务量的能耗均持平。';
  if(!scale || !intensity) return '按分解结果，综合能耗的变化全部来自'+(scale?'业务量':'单位业务量能耗')+'变化。';
  const scaleChange = (scale > 0 ? '增加 ' : '减少 ') + displayMetric(Math.abs(scale), 'tce');
  const intensityChange = (intensity > 0 ? '多用 ' : '少用 ') + displayMetric(Math.abs(intensity), 'tce');
  const totalChange = net ? '实际综合能耗净' + (net > 0 ? '增 ' : '减 ') + displayMetric(Math.abs(net), 'tce') : '实际综合能耗持平';
  return `按比较期的单位能耗估算，仅业务量变化会使能耗${scaleChange}。按本期业务量计算，单位能耗变化使本期比这个估算值${intensityChange}。两项合计，${totalChange}。`;
}

export function attribution(t:BalanceTheme) {
  const changes=t.energyChanges ?? [];
  const drivers=changes.filter(c=>c.standardCoalChange!==0);
  if(!drivers.length) return '';
  const flat=changes.filter(c=>c.current===c.previous).map(c=>c.name);
  return (drivers.length===1?'净变化来自'+drivers[0].name:drivers.map(c=>c.name+'贡献 '+displayMetric(c.standardCoalChange,'tce')).join('，'))+
    (flat.length?'，'+flat.join('、')+'实物用量持平':'')+'。';
}


export function overview(t:BalanceTheme) {
  const d=t.decomposition;
  if(!d || !d.net) return driver(t);
  if(d.scale<0 && d.intensity>0) return d.net>0?'业务规模缩小带来的降耗被单位能耗上升抵消。':'业务规模缩小带来降耗，强度上升抵消了部分降幅。';
  if(d.scale>0 && d.intensity<0) return d.net<0?'单位能耗改善，其降耗贡献超过业务增长带来的增量。':'单位能耗改善，抵消了部分业务增长带来的用能增量。';
  return driver(t);
}

export function comparisonPeriod(label:string) {
  return label.replace(/(\d{4}年)(\d+月)较\1(\d+月)/g,'$1$2较$3');
}

// Apply the same conditional wording to previously frozen path selections.
export function checkWording(text:string) {
  return text.replace(/优先用(\d+月)同产品班次复核(.+?)用量，分别比较生产与待机时段。/,
    '优先补取$1同产品班次记录，对比生产与待机时段的$2用量。')
    .replace('核对新增分表与外供单据','查明分表是否变更，并核对外供单据');
}

export function contributionReading(theme: BalanceTheme) {
  const d = theme.decomposition;
  if (!d) return pretty(theme.conclusion);
  if (!d.scale || !d.intensity) {
    return !d.scale && !d.intensity ? '业务量和单位能耗均持平。'
      : d.scale ? '综合能耗的变化来自业务量变化。' : '综合能耗的变化来自单位能耗变化。';
  }
  if (Math.sign(d.scale) === Math.sign(d.intensity)) {
    return d.net > 0 ? '业务量与单位能耗的变化共同推高了综合能耗。' : '业务量与单位能耗的变化共同降低了综合能耗。';
  }
  return d.scale < 0 ? '单位能耗上升抵消了' + (d.net < 0 ? '部分' : '') + '业务量下降带来的能耗减少。'
    : '单位能耗下降抵消了' + (d.net > 0 ? '部分' : '') + '业务量增长带来的用能增量。';
}
