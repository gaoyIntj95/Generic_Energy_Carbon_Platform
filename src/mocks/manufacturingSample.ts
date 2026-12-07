import type { V11ConversionOutput, V11EnergyCost, V11EnergyRecord, V11ExternalSupplyRecord, V11OperationMetric } from './dataManagementV11Store';
import type { BenchmarkTarget } from './benchmarkTargetStore';
import type { BudgetTarget } from '../types/platformDomain';

export const manufacturingMode = import.meta.env?.MODE === 'manufacturing' || import.meta.env?.VITE_MANUFACTURING_SAMPLE === '1';
const years = [2025, 2026];
const shopA = 'eu-clinker-line-1', shopB = 'eu-cement-grinding-line';
const power = 'v11-energy-electricity', gas = 'v11-energy-natural-gas', steam = 'v11-energy-steam';
const sum = (values: number[]) => values.reduce((a,b) => a+b, 0);

export function manufacturingTargets(): BenchmarkTarget[] {
  return years.flatMap(year => [shopA, shopB].map((id,index) => {
    const value = index === 0 ? 0.055 : 0.05;
    return { targetId: ['sample',year,id].join('-'), year, objectType: 'unit' as const, objectId:id,
      energyUnitId:id, metricCode:'energy_per_product', value, monthlyTargets:Array(12).fill(value) };
  }));
}

export function manufacturingBudgets(organizationId: string): BudgetTarget[] {
  return years.flatMap(year => (['energy','carbon'] as const).map(kind => {
    const monthlyTargetValues = Array.from({length:12}, (_,i) =>
      (kind === 'energy' ? 850 : 3100) + (year-2025)*30 + i*5);
    return { budgetTargetId:['sample',year,kind].join('-'), budgetType:kind, organizationId, energyUnitId:null,
      year, monthlyTargetValues, targetValue:sum(monthlyTargetValues), warningThreshold:0.95,
      targetUnit:kind === 'energy' ? 'tce' : 'tCO₂e', description:'演示企业年度计划', version:1,
      versionState:'生效', forecastMethod:'recentAverage', adjustmentReason:'样本计划设定' };
  }));
}

export function manufacturingLedgers() {
  const records: V11EnergyRecord[] = [], costs: V11EnergyCost[] = [], operations: V11OperationMetric[] = [];
  const conversions: V11ConversionOutput[] = [], supplies: V11ExternalSupplyRecord[] = [];
  for (const year of years) {
    const count = year === 2025 ? 12 : 10;
    const reported = Array.from({length:12}, (_,i) => i < count);
    const months = (calculate: (i:number) => number) => reported.map((valid,i) => valid ? Math.round(calculate(i)) : 0);
    const demand = [100,98,102,104,106,100,104,108,110,112,113,114];
    const outputA = months(i => 6500 * (1+i/130) * (year===2025 ? 0.96 : 1));
    const outputB = months(i => 80 * demand[i] * (year===2025 ? 0.97 : 1));
    const elecA = months(i => 350000 + outputA[i]*305);
    const intensityB = [420,423,418,420,410,450,436,424,416,405,404,402];
    const elecB = months(i => outputB[i] * (year===2025 ? 430 : intensityB[i]));
    const steamA = months(i => 500 + outputA[i]*0.12);
    const external = months(i => i===0 ? 0 : 120);
    const loss = months(() => 12);
    const produced = months(i => steamA[i]+external[i]+loss[i]);
    const boilerGas = months(i => produced[i]/0.032);
    const auxiliary = months(i => 50000 + produced[i]*10);
    const gap = months(i => year===2026 && i>=6 && i<=8 ? (i-5)*170000 : 0);
    function energy(id:string|null, type:string, amounts:number[], level:V11EnergyRecord['scopeLevel']) {
      const energyRecordId = ['sample',year,id ?? 'enterprise',type].join('-');
      records.push({energyRecordId,year,scopeLevel:level,energyUnitId:id,energyRole:'能源消费',energyTypeId:type,
        entryMode:'monthly',annualAmount:0,monthlyAmounts:amounts,monthlyReportedMonths:reported});
      return energyRecordId;
    }
    const purchase = months(i => elecA[i]+elecB[i]+auxiliary[i]+gap[i]);
    energy(null,power,purchase,'企业');
    energy(null,gas,boilerGas,'企业');
    energy(shopA,power,elecA,'一级用能单元');
    energy(shopA,steam,steamA,'一级用能单元');
    energy(shopB,power,elecB,'一级用能单元');
    energy('eu-utilities',power,auxiliary,'一级用能单元');
    energy('eu-raw-material',power,elecA,'二级用能单元');
    energy('eu-raw-material',steam,steamA,'二级用能单元');
    energy('eu-production-processing',power,elecB,'二级用能单元');
    energy('eu-gas-boiler',power,auxiliary,'二级用能单元');
    const inputId = energy('eu-gas-boiler',gas,boilerGas,'二级用能单元');
    const conversionId = 'sample-boiler-'+year;
    conversions.push({year,conversionOutputId:conversionId,conversionEnergyUnitId:'eu-gas-boiler',inputMode:'linked',
      inputEnergyRecordId:inputId,inputEnergyTypeId:gas,inputUnit:'Nm³',monthlyInputAmounts:boilerGas,inputAmount:sum(boilerGas),
      recordType:'锅炉产汽/产热',outputEnergyTypeId:steam,outputEnergyName:'蒸汽',outputUnit:'GJ',outputAnalysisCategory:'热力',
      outputTargetEnergyUnitId:'eu-raw-material',outputAmount:sum(produced),monthlyOutputAmounts:produced,
      lossAmount:sum(loss),monthlyLossAmounts:loss,monthlyOutputReported:reported,monthlyLossReported:reported,
      monthlyInputReported:reported,externalAmount:sum(external),flowManaged:true,remark:'样本锅炉供车间A工艺用热及厂外用户'});
    supplies.push({year,conversionOutputId:conversionId,externalSupplyId:'sample-export-'+year,energyTypeId:steam,
      amount:sum(external),monthlyAmounts:external,monthlyReported:reported,unit:'GJ',receiver:'园区热用户',remark:'样本外供'});
    for (const [id,productId,values] of [[shopA,'product-a',outputA],[shopB,'product-b',outputB],
      [null,null,months(i=>outputA[i]+outputB[i])]] as const) {
      operations.push({operationMetricId:['sample-output',year,id ?? 'enterprise'].join('-'),year,energyUnitId:id,
        scopeLevel:id ? '一级用能单元' : '企业',metricCode:'product_output',metricCategory:'产量指标',metricName:'产品产量',
        metricUnit:'t',productId,entryMode:'monthly',aggregationMethod:'月度求和',monthlyValues:values,monthlyReportedMonths:reported,annualValue:0});
    }
    operations.push({operationMetricId:'sample-supply-'+year,year,energyUnitId:'eu-utilities',
      scopeLevel:'一级用能单元',metricCode:'energy_supply',metricCategory:'运行指标',metricName:'动力中心供能量',
      metricUnit:'GJ',productId:null,entryMode:'monthly',aggregationMethod:'月度求和',
      monthlyValues:months(i=>produced[i]-loss[i]),monthlyReportedMonths:reported,annualValue:0});
    for (const [type,amounts,price] of [[power,purchase,0.76],[gas,boilerGas,3.25]] as const) {
      costs.push({energyCostId:['sample-cost',year,type].join('-'),year,energyTypeId:type,
        monthlyCosts:amounts.map(amount=>amount*price/10000),monthlyReportedMonths:reported});
    }
  }
  return {records,costs,operations,conversions,supplies};
}
