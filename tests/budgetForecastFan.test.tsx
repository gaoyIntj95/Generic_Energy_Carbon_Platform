import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { diagnoseBudget } from '../server/balance-ai/budgetDiagnosis';
import type { BudgetInput, BudgetModelForecast } from '../src/modules/energy-efficiency/budgetAnalysis';
import { UnifiedBudgetOverview } from '../src/pages/newPrototype/UnifiedBudgetOverview';

function chart(horizon: number, quantiles?: BudgetModelForecast['monthlyQuantiles']) {
  const input: BudgetInput = {
    kind: 'energy', year: 2026, scope: '测试企业', closedMonths: 12-horizon,
    target: {value: 1500, version: 1}, actual: Array(12-horizon).fill(100), previous: Array(12).fill(100),
    comparable: true, excluded: [], energySeries: [], previousEnergySeries: [],
  };
  const forecast = quantiles && {
    model: '测试预测服务', runId: 'validated-test-run', yearEnd: (12-horizon)*100+quantiles.p50.reduce((a,b)=>a+b,0),
    method: '测试分月分位数', monthlyQuantiles: quantiles,
  };
  const diagnosis = diagnoseBudget(input, [], forecast);
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<UnifiedBudgetOverview sides={[{snapshot:{current:input,units:[]},diagnosis}]} onRetry={()=>{}}/>);
  return root.querySelector('[aria-label="能碳趋势与智能预测"]')!;
}

describe('真实分位数的预测端表达', () => {
  it('单月区间以历史末点连接上下界，形成三角形并标注 P50', () => {
    const root = chart(1,{p10:[80],p50:[105],p90:[130]});
    const fan = root.querySelector('[data-forecast-interval="energy"]')!;
    const vertices = fan.querySelector('polygon')!.getAttribute('points')!.split(' ');
    expect(vertices).toHaveLength(3);
    const markers = root.querySelectorAll('svg[aria-label="分月能耗与排放趋势"] circle');
    expect(vertices[0].split(',')[0]).toBe(markers[10].getAttribute('cx'));
    expect(vertices[1].split(',')[0]).toBe(markers[11].getAttribute('cx'));
    expect(vertices[2].split(',')[0]).toBe(markers[11].getAttribute('cx'));
    expect(fan.querySelectorAll('polyline')).toHaveLength(2);
    expect(root.querySelectorAll('text')).toContainEqual(expect.objectContaining({textContent:'P50'}));
    expect(root.textContent).toContain('P50预测');
  });

  it('多月上下界逐月保留真实宽度变化', () => {
    const root = chart(3,{p10:[70,90,80],p50:[100,100,100],p90:[130,110,120]});
    const fan = root.querySelector('[data-forecast-interval="energy"]')!;
    const vertices = fan.querySelector('polygon')!.getAttribute('points')!.split(' ');
    expect(vertices).toHaveLength(7);
    const upper = fan.querySelector('polyline')!.getAttribute('points')!.split(' ');
    expect(Number(upper[1].split(',')[1])).toBeLessThan(Number(upper[2].split(',')[1]));
    expect(Number(upper[3].split(',')[1])).toBeLessThan(Number(upper[2].split(',')[1]));
  });

  it.each([undefined,{p10:[80],p50:[100],p90:[]},{p10:[110],p50:[100],p90:[130]}])(
    '缺少或无效区间时展示点预测，避免把点预测标成 P50', quantiles => {
      const root = chart(1,quantiles);
      expect(root.querySelector('[data-forecast-interval]')).toBeNull();
      expect(root.textContent).not.toContain('P50');
      expect(root.textContent).toContain('点预测');
    },
  );
});
