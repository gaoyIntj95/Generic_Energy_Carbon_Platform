import { expect,it } from 'vitest';
import { forecastSource, type SourceEvidence } from '../src/modules/energy-efficiency/carbonSourceForecast';
const row:SourceEvidence={id:'process',name:'过程',basis:'工程样本',category:'process',comparable:true,
  actual:Array(11).fill(10),activityPlan:[20],factor:2,historicalEmission:20,historicalOutput:100,productionPlan:[90],priorMonths:Array(12).fill(5)};
it('按活动公式、产品强度、可比月度序列顺序选一种方法',()=>{
  expect(forecastSource(row,11,2026).value).toBe(150);
  expect(forecastSource({...row,factor:undefined},11,2026).value).toBe(128);
  expect(forecastSource({...row,factor:undefined,historicalOutput:0},11,2026).value).toBe(120);
});
it('年度参考独占全年贡献；未确认、不可比或低于已有累计时缺项',()=>{
  const e:SourceEvidence={id:'f',name:'逸散',basis:'工程样本',category:'other',comparable:true,actual:[44],annualReference:{confirmed:true,year:2025,emission:183.12}};
  expect(forecastSource(e,11,2026)).toMatchObject({value:183.12,actual:[],months:[],status:'参考估算'});
  for(const patch of [{comparable:false},{actual:[190]},{annualReference:{confirmed:false,year:2025,emission:183.12}}])
    expect(forecastSource({...e,...patch},11,2026).value).toBeNull();
  expect(forecastSource({...e,notApplicable:true},11,2026).status).toBe('经确认不涉及');
});
