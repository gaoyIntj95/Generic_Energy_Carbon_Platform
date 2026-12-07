// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { BalanceAiService } from '../server/balance-ai/service';
import { changePercent, type BudgetSnapshot } from '../src/modules/energy-efficiency/budgetAnalysis';

const snapshot: BudgetSnapshot = {current:{kind:'energy',year:2026,scope:'测试',closedMonths:11,previous:Array(12).fill(10),
  actual:[...Array(11).fill(10),null],target:{value:120,version:1},comparable:true,excluded:[],energySeries:[],previousEnergySeries:[]},units:[]};
afterEach(() => vi.unstubAllGlobals());

it('分品种实物量排产使用同源基准，独立用能模型保留两组真实分位数', async () => {
  if (snapshot.current.kind !== 'energy') throw new Error('expected an energy fixture');
  const sample: BudgetSnapshot = {
    current: { ...snapshot.current, production: { unit: 't', products: 1, actual: Array(12).fill(4), previous: Array(12).fill(4) },
      physical: { productionUnit: 't', rows: [{ id: 'coal', name: '原煤', unit: 't', energyRate: 1, carbonRate: 2, forecast: [10] }] } },
    units: [],
  };
  const modelRequest = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  }));
  let offline = false;
  const forecast = vi.fn(async (_url: string, init: RequestInit) => {
    if (offline) throw new TypeError('fetch failed');
    const input = JSON.parse(String(init.body));
    const p50 = input.plan[0] * 2;
    return Response.json({ model: 'amazon/chronos-2', revision: 'revision', run_id: String(p50), unit: input.unit, series: input.series,
      data_version: input.data_version, months: ['2026-12-01'], forecast: { p10: [p50 - 1], p50: [p50], p90: [p50 + 1] } });
  });
  vi.stubGlobal('fetch', forecast);
  const service = new BalanceAiService({ apiKey: 'test', model: 'test', baseUrl: 'http://localhost/v1' }, modelRequest as typeof fetch);
  try {
    const round = service.diagnoseBudget(sample);
    const opening = service.opening(round.analysisId).catch(() => undefined);
    expect(modelRequest).toHaveBeenCalled();
    const result = await service.simulateBudgetRequest(round.analysisId, 'production', [6], '', undefined, [5]);
    expect(result.scenarios[0]).toMatchObject({ yearEnd: 122, delta: 2, physicalUnit: 't' });
    expect(forecast).not.toHaveBeenCalled();
    const unchanged = await service.simulateBudgetRequest(round.analysisId,'production',[5],'',undefined,[5]);
    expect(unchanged.scenarios[0]).toMatchObject({yearEnd:120,delta:0});
    const tiny = await service.simulateBudgetRequest(round.analysisId,'production',[4.99999],'',undefined,[5]);
    expect(tiny.scenarios[0].delta).toBeLessThan(0);
    expect(changePercent(tiny.scenarios[0].delta,120)).toBe('变化不足0.01%');
    const saving = await service.simulateBudgetRequest(round.analysisId,'savings',[1],'','coal',undefined);
    expect(saving.scenarios.find(s=>s.kind==='savings')).toMatchObject({yearEnd:119,delta:-1});
    expect(service.readBudgetVersion(round.analysisId).diagnosis.budget.forecast).toBe(120);
    const independent = service.diagnoseBudget({current:{...sample.current,physical:undefined},units:[]});
    const prediction = await service.simulateBudgetRequest(independent.analysisId,'production',[6],'同一快照',undefined,[5]);
    expect(prediction.scenarios[0]).toMatchObject({reference:{yearEnd:120},quantiles:{original:{p10:[9],p50:[10],p90:[11]},adjusted:{p10:[11],p50:[12],p90:[13]}}});
    expect(forecast).toHaveBeenCalledTimes(2);
    offline = true;
    const fallback = await service.simulateBudgetRequest(round.analysisId, 'production', [6], '', undefined, [5]);
    expect(fallback.scenarios.find(s=>s.kind==='production')).toMatchObject({ yearEnd: 122, delta: 2 });
    expect(fallback.scenarios[0].reference).toBeUndefined();
    service.close();
    await opening;
  } finally { service.close(); }
});

it.each(['超时','服务离线','负值','非有限值','分位数顺序','月份错位'])('%s 保留原版本并明确采用同比降级', async fault => {
  let fail = false;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const p = JSON.parse(String(init.body));
    if (fail && fault === '超时') throw new DOMException('timeout','TimeoutError');
    if (fail && fault === '服务离线') throw new TypeError('fetch failed');
    return Response.json({model:'amazon/chronos-2',revision:'revision',run_id:'run',unit:p.unit,series:p.series,data_version:p.data_version,
      months:[fail && fault==='月份错位' ? '2027-01-01' : '2026-12-01'],forecast:{
        p10:[fail && fault==='负值' ? -1 : 7],p50:[fail && fault==='非有限值' ? null : 8],p90:[fail && fault==='分位数顺序' ? 6 : 9]}});
  });
  const service = new BalanceAiService();
  try {
    const first=await service.diagnoseBudgetWithChronos(snapshot);
    expect(first.diagnosis.budget.forecast).toBe(118);
    await expect(service.predictProduction(first.analysisId,[5],[6],'排产')).rejects.toThrow('历史产量');
    fail=true;
    const next=await service.retryBudgetWithChronos(first.analysisId);
    expect(next.diagnosis.forecastNotice).toContain('降级');
    expect(next.diagnosis.modelForecast).toBeUndefined();
    expect(next.diagnosis.budget.forecast).toBe(120);
    expect(service.readBudgetVersion(first.analysisId).diagnosis.budget.forecast).toBe(118);
  } finally {service.close();}
});
