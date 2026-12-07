import { expect, it } from 'vitest';
import { getBudgetTarget, listCarbonAccountingTasks, listCarbonSnapshots, resetPlatformMockStore, saveCarbonAccountingTask } from '../src/mocks/platformMockStore';
import { listEnergyUnits } from '../src/mocks/energyUnitMockStore';
import { assistantBudgetPair, buildBudgetInput, carbonBudgetDemoPair, carbonBudgetScopeOptions } from '../src/pages/newPrototype/budgetAiSnapshot';
import { calculateBudget, evaluateCarbonBudgetRate } from '../src/modules/energy-efficiency/budgetAnalysis';

it('95,000目标需核对范围，明确同范围的工程目标才评价执行率', () => {
  const {carbon,energy} = assistantBudgetPair(2026,new Date('2026-12-04'));
  expect(carbon.physical).toBe(energy.physical);
  expect(calculateBudget(carbon)).toMatchObject({target:95000,gap:null,forecastRate:null});
  const snapshots = listCarbonSnapshots();
  expect(carbonBudgetScopeOptions(2026).defaultScope).toBeUndefined();
  expect(carbonBudgetScopeOptions(2026, null, true).defaultScope?.sourceIds).toContain('v11-energy-coal');

  const b = calculateBudget(carbonBudgetDemoPair('normal').carbon);
  expect(b.forecastRate).toBeCloseTo(91.8408,3);
  expect(b.gap).toBeCloseTo(-28557.19,2);
  expect(b.used).toBeCloseTo(292097.88, 2);
  expect(b.yearEnd).toBeCloseTo(321442.81, 2);

  const over = calculateBudget(carbonBudgetDemoPair('over').carbon);
  expect(over.forecastRate).toBeCloseTo(107.1476, 3);
  expect(over.gap).toBeCloseTo(21442.81, 2);
  expect(over.forecastMonths).toEqual(b.forecastMonths);

  const missing = calculateBudget(carbonBudgetDemoPair('missing').carbon);
  expect(missing.yearEnd).toBeCloseTo(321442.81, 2);
  expect(missing.missingSourceNames).toEqual(['柴油燃烧（厂内车辆）']);
  expect(missing.gap).toBeNull();
  expect(missing.forecastRate).toBeNull();

  expect(getBudgetTarget('carbon', 2026)?.targetValue).toBe(95000);
  expect(getBudgetTarget('carbon', 2026)?.carbonScope).toBeUndefined();
  expect(listCarbonSnapshots()).toEqual(snapshots);
});

it('没有已确认核算清单时，仍可比较独立样本的同范围预测', () => {
  const tasks = listCarbonAccountingTasks();
  try {
    for (const task of tasks) if (task.status === 'confirmed') saveCarbonAccountingTask({ ...task, status: 'pending' });
    expect(listCarbonAccountingTasks().some(task => task.status === 'confirmed')).toBe(false);
    const { carbon } = assistantBudgetPair(2026, new Date('2026-12-05T12:00:00+08:00'), true);
    expect(calculateBudget(carbon).yearEnd).toBeCloseTo(321442.81, 2);
    expect(calculateBudget(carbon).gap).toBeCloseTo(-28557.19, 2);
  } finally {
    resetPlatformMockStore();
  }
});

it('非能源来源使用独立活动证据进入比较', () => {
  const { carbon } = carbonBudgetDemoPair('normal');
  carbon.physical = { rows: [], targetSources: ['process'] };
  if (carbon.kind !== 'carbon') throw new Error('Expected carbon input');
  carbon.monthly = undefined;
  carbon.target = { value: 100, version: 1 };
  carbon.inventory = [{ id: 'process', name: '工艺过程排放', category: 'process', basis: '独立活动量和因子样本',
    comparable: true, actual: Array<number>(11).fill(10), activityPlan: [20], factor: 2 }];
  expect(calculateBudget(carbon)).toMatchObject({ used: 110, yearEnd: 150, gap: 50, actualOver: 10, carbonScope: 'complete' });
});

it('十二个月的活动估算仍按估算与预算比较', () => {
  const { carbon } = carbonBudgetDemoPair('normal');
  if (carbon.kind !== 'carbon') throw new Error('Expected carbon input');
  carbon.closedMonths = 12;
  carbon.monthly = undefined;
  carbon.physical = { rows: [], targetSources: ['process'] };
  carbon.inventory = [{ id: 'process', name: '工艺过程排放', category: 'process', basis: '独立活动证据',
    comparable: true, actual: Array<number>(12).fill(10) }];
  expect(calculateBudget(carbon)).toMatchObject({ complete: false, yearEnd: 120, gap: -349880, carbonScope: 'complete' });
});

it('企业和一级单元分别取数，保留各自的累计和预测', () => {
  const now = new Date('2026-12-05T12:00:00+08:00');
  const unitMetrics = listEnergyUnits(2026).filter(unit => unit.parentEnergyUnitId === null).map(unit => {
    const input = buildBudgetInput('carbon', 2026, unit.energyUnitName, unit.energyUnitId, now, true);
    return calculateBudget(input);
  });
  expect(unitMetrics.every(unit => unit.used !== null && unit.yearEnd !== null)).toBe(true);
  expect(unitMetrics.reduce((sum, unit) => sum + unit.used!, 0)).toBeCloseTo(292227.10, 2);
  expect(unitMetrics.reduce((sum, unit) => sum + unit.yearEnd!, 0)).toBeCloseTo(321992.39, 2);
});

it('缺少实物量预测时不能以零完成全年预测', () => {
  const {energy} = assistantBudgetPair(2026,new Date('2026-12-04'));
  energy.physical!.rows[0].forecast = null;
  expect(calculateBudget(energy).forecast).toBeNull();
});

it('同范围目标调整只改变预算判断，年度参考仅计入全年且不作为超额下限', () => {
  const {carbon} = assistantBudgetPair(2026,new Date('2026-12-04'));
  carbon.physical!.rows = carbon.physical!.rows.filter(row => row.carbonRate !== null);
  const ids = carbon.physical!.rows.map(row => row.id);
  carbon.physical!.targetSources = ids;
  carbon.inventory = [];
  const surplus = calculateBudget({...carbon, target:{value:350000,version:2}});
  const over = calculateBudget({...carbon, target:{value:300000,version:3}});
  expect(surplus.gap).toBeLessThan(0);
  expect(over.gap).toBeGreaterThan(0);
  expect(over.yearEnd).toBe(surplus.yearEnd);
  expect(over.forecastMonths).toEqual(surplus.forecastMonths);
  expect(calculateBudget({...carbon,target:null}).carbonRate?.rate).toBeNull();

  carbon.physical!.targetSources = [...ids,'process'];
  carbon.inventory = [{id:'process',name:'过程排放',category:'process',basis:'可比的已确认年度数据',
    comparable:true,annualReference:{year:2025,confirmed:true,emission:700}}];
  const estimate = calculateBudget({...carbon,target:{value:300000,version:4}});
  expect(estimate.yearEnd).toBeCloseTo(over.yearEnd! + 700, 6);
  expect(estimate.forecastMonths).toEqual(over.forecastMonths);
  expect(estimate.used).toBe(over.used);
  expect(estimate.gap).toBeNull();
  expect(estimate.carbonRate?.lowerBoundOver).toBeNull();
});

it('区分正式超额、部分覆盖下限、参考比例和无有效目标', () => {
  expect(evaluateCarbonBudgetRate(120, 100, 'complete')).toEqual({rate:120, kind:'official', gap:20, lowerBoundOver:null});
  expect(evaluateCarbonBudgetRate(120, 100, 'unknown')).toEqual({rate:120, kind:'reference', gap:null, lowerBoundOver:null});
  expect(evaluateCarbonBudgetRate(120, 100, 'partial', true)).toEqual({rate:120, kind:'partial', gap:null, lowerBoundOver:20});
  expect(evaluateCarbonBudgetRate(80, 100, 'partial').lowerBoundOver).toBeNull();
  expect(evaluateCarbonBudgetRate(80, 0, 'complete').rate).toBeNull();
});

it('对部分覆盖验证非负性，排除范围外来源及重复来源', () => {
  const activity = {id:'power', name:'外购电力', actual:Array<number>(3).fill(10), previous:Array<number>(12).fill(10)};
  const power = {id:'power', name:'外购电力', unit:'kWh', energyRate:null, carbonRate:1, forecast:Array<number>(9).fill(10)};
  const input = {
    kind:'carbon' as const, year:2026, scope:'全企业', closedMonths:3, annual:null, unavailable:'',
    target:{value:100, version:1}, physical:{targetSources:['power','diesel'], nonNegativeSources:['diesel'], rows:[power]},
    monthly:{actual:activity.actual, previous:activity.previous, source:'测试活动清单', historySource:'同口径',
      coverage:'energy-related' as const, omissions:[], activitySources:[activity]},
  };
  expect(calculateBudget(input).carbonRate).toMatchObject({kind:'partial', rate:120, lowerBoundOver:20});
  expect(calculateBudget({...input, target:{value:150, version:1}}).carbonRate).toMatchObject({kind:'partial', rate:80, lowerBoundOver:null});
  const unknown = calculateBudget({...input, physical:{...input.physical, nonNegativeSources:[]}});
  expect(unknown.carbonRate).toMatchObject({kind:'reference', rate:120, lowerBoundOver:null});
  expect(unknown.sourceIssues).toContain('缺失来源的排放非负性待核对');
  const outside = calculateBudget({...input, physical:{...input.physical, rows:[power,{...power,id:'outside',name:'范围外来源'}]}});
  expect(outside).toMatchObject({yearEnd:120, estimatedGap:null, physicalRows:[power]});
  expect(outside.sourceIssues).toContain('范围外来源不属于预算范围');
  const duplicate = calculateBudget({...input, physical:{...input.physical, rows:[power,power]}});
  expect(duplicate).toMatchObject({yearEnd:null, estimatedGap:null, physicalRows:[]});
  expect(duplicate.sourceIssues).toContain('外购电力的来源记录重复');
});
