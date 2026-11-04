import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Workbook, SpreadsheetFile } from '@oai/artifact-tool';

const out = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const root = 'D:/Project/Generic_Energy_Carbon_Platform';
async function seed(file, name) {
  const text = await fs.readFile(`${root}/src/mocks/${file}`, 'utf8');
  const expression = text.match(new RegExp(`const ${name}[^=]*= (\\[[\\s\\S]*?\\n\\]);`))[1];
  return Function(`return (${expression});`)();
}
const units = await seed('energyUnitMockStore.ts', 'seedEnergyUnits').catch(async () => {
  const text = await fs.readFile(`${root}/src/mocks/energyUnitMockStore.ts`, 'utf8');
  return Function('DEMO_ORGANIZATION_ID', `return (${text.match(/const seedEnergyUnits[^=]*= (\[[\s\S]*?\n\]);/)[1]});`)('org-demo-001');
});
const devices = await seed('dataManagementV11Store.ts', 'industrialDeviceDictionary');
const allTypes = await seed('dataManagementV11Store.ts', 'seedEnergyTypes');
const products = await seed('productMasterStore.ts', 'seedProducts');
const wanted = ['electricity','steam','coal','natural-gas','rdf','biomass','compressed-air','waste-heat','waste-pressure'];
const types = allTypes.filter(t => wanted.some(k => t.energyTypeId === `v11-energy-${k}`) || t.energyTypeId.startsWith('v11-output-'));
types.find(t => t.energyTypeId === 'v11-energy-rdf').standardCoalFactor = 0.55;
types.forEach(t => { t.remark = t.energyTypeId.includes('rdf') || t.energyTypeId.includes('biomass') ? '模拟企业实测折标系数，录入前按本表配置' : '沿用项目口径，全部为模拟配置'; });
const byUnit = new Map(units.map(u => [u.energyUnitId,u]));
const byType = new Map(types.map(t => [t.energyTypeId,t]));
const uName = id => id ? byUnit.get(id)?.energyUnitName ?? id : '全厂';
const tName = id => byType.get(id)?.energyTypeName ?? id;
const round = (v, n=3) => Number(v.toFixed(n));
const sum = a => round(a.reduce((s,v) => s+v,0));
const zero = () => Array(12).fill(0);
const reported = () => Array(12).fill(true);
const seasons = [.93,.80,1.02,1.01,1.04,1.06,1.09,1.07,1.03,1.02,1.04,1.10];
const years = [2021,2022,2023,2024,2025,2026];
const volume = [.78,.82,.86,.91,.955,1];
const intensity = [1.12,1.095,1.07,1.045,1.02,1];
const prices = [.89,.96,1.08,1.04,1.01,1];
const data = { metadata: { enterprise:'某制造企业', nature:'2021—2026 全部为模拟数据，包括 2026 年未来月份', years, precision:3,
  consumptionBoundary:'企业、一级、二级能源消费均为外购能源的分级计量；设备为所属单元的计量子集。内部转换产出单列，不再叠加到外购消费。',
  sources:['数据管理页面及项目字典','既有组织、设备、产品主数据；数量与价格重新模拟'],
  version:'2026-11-02' }, energyTypes:[], energyUnits:[], keyDevices:[], products:[], energyRecords:[], energyCosts:[], conversionOutputs:[], externalSupplies:[], deviceOutputs:[], operations:[] };
const checks = [];
function check(label, fn) { fn(); checks.push([label,'通过']); }
function makeEnergy(year, unit, type, values, deviceId, role='能源消费', sourceDeviceId) {
  const energyUnitId = unit ?? null;
  const item = { energyRecordId:`sim-${year}-${deviceId??unit??'enterprise'}-${type}-${role}`,year,scopeLevel:unit ? byUnit.get(unit).unitLevel==='level1'?'一级用能单元':'二级用能单元':'企业',scopeType:deviceId?'device':unit?'energyUnit':'enterprise',scopeId:deviceId??energyUnitId,energyUnitId,energyTypeId:`v11-energy-${type}`,energyRole:role,entryMode:'monthly',monthlyAmounts:values.map(v=>round(v)),monthlyReportedMonths:reported(),annualAmount:sum(values),...(sourceDeviceId?{sourceDeviceId}: {}) };
  data.energyRecords.push(item); return item;
}
const baseDevice = {60:260000,63:120000,64:44000,66:97000,70:190000,74:130000,78:75000,62:95000,79:105000,81:6500,82:80000,83:200,84:3.4};
const outputSpec = {
  60:['加工件产量','件',52000],63:['加工件产量','件',25000],64:['热处理件产量','t',900],66:['原料处理量','t',6000],70:['注塑件产量','件',85000],74:['喷涂面积','m²',32000],78:['循环水量','m³',380000],62:['供气量','Nm³',475000],79:['供气量','Nm³',525000],81:['发电量','kWh',0],82:['蒸汽产量','t',0],83:['发电量','kWh',0],84:['回收压缩空气量','Nm³',0],
};
for (const [yi,year] of years.entries()) {
  data.energyTypes.push(...types.map(t=>({...t,year})));
  data.energyUnits.push(...units.map(u=>({...u,year})));
  data.keyDevices.push(...devices.map(d=>({...d,year})));
  data.products.push(...products.map(p=>({...p,year})));
  const physical = base => seasons.map(s=>round(base*s*volume[yi]*intensity[yi]));
  const productive = base => seasons.map(s=>Math.round(base*s*volume[yi]));
  const direct = new Map();
  function add(unit,type,values) {
    const key = `${unit}|${type}`; const prev = direct.get(key)??zero();
    direct.set(key,prev.map((v,m)=>round(v+values[m])));
  }
  const deviceRecords = new Map();
  for (const device of devices) {
    const id = Number(device.deviceId.split('-').at(-1));
    if ([81,84].includes(id)) continue;
    const type = device.mainEnergyTypeId.replace('v11-energy-','');
    const record = makeEnergy(year,device.energyUnitId,type,physical(baseDevice[id]),device.deviceId);
    deviceRecords.set(id, record); add(device.energyUnitId,type,record.monthlyAmounts);
  }
  // 每个业务单元都具有独立计量；有设备的单元保留照明、辅助设备等用量。
  for (const unit of units) if (unit.unitType!=='能源转换子系统') add(unit.energyUnitId,'electricity',physical(unit.unitLevel==='level1'?22000:18000));
  add('eu-clinker-burning','rdf',physical(80));
  add('eu-clinker-burning','biomass',physical(120));
  add('eu-clinker-line-1','steam',physical(450));
  add('eu-cement-grinding-line','steam',physical(300));
  for (const unit of units.filter(u=>u.unitLevel==='level2')) {
    for (const [key,values] of [...direct]) if (key.startsWith(`${unit.energyUnitId}|`)) {
      const type=key.split('|')[1]; makeEnergy(year,unit.energyUnitId,type,values); add(unit.parentEnergyUnitId,type,values);
    }
  }
  const enterprise = new Map();
  for (const unit of units.filter(u=>u.unitLevel==='level1')) for (const [key,values] of direct) if (key.startsWith(`${unit.energyUnitId}|`)) {
    const type=key.split('|')[1]; makeEnergy(year,unit.energyUnitId,type,values);
    const prev=enterprise.get(type)??zero(); enterprise.set(type,prev.map((v,m)=>round(v+values[m])));
  }
  for (const [type,values] of enterprise) {
    makeEnergy(year,null,type,values);
    const rate = {electricity:.72,coal:850,'natural-gas':3.2,rdf:260,biomass:620,steam:90}[type];
    const monthlyPrices=seasons.map((_,m)=>round(rate*prices[yi]*(1+([0,1,10,11].includes(m)?.025:-.012)),5));
    const monthlyCosts=values.map((v,m)=>round(v*monthlyPrices[m]/10000));
    data.energyCosts.push({energyCostId:`cost-${year}-${type}`,year,energyTypeId:`v11-energy-${type}`,monthlyCosts,monthlyPrices,monthlyReportedMonths:reported(),annualCost:sum(monthlyCosts)});
  }
  const recoverHeat = makeEnergy(year,'eu-waste-heat-power','waste-heat',physical(6500),null,'回收能源','v11-device-74');
  const recoverUse = makeEnergy(year,'eu-waste-heat-utilization','waste-heat',physical(1400),null,'回收能源','v11-device-70');
  const recoverPressure = makeEnergy(year,'eu-pressure-recovery','waste-pressure',physical(3.4),null,'回收能源','v11-device-84');
  const findUnitRecord = unit => data.energyRecords.find(r=>r.year===year && r.energyUnitId===unit && r.scopeType==='energyUnit' && r.energyRole==='能源消费');
  const specs = [
    ['余热发电','eu-waste-heat-power',recoverHeat,'electricity','eu-production-processing',v=>v*.16/.0036,.10,.015],
    ['锅炉产汽/产热','eu-gas-boiler',findUnitRecord('eu-gas-boiler'),'steam','eu-clinker-line-1',v=>v*.035*.86,.06,.02],
    ['回收利用','eu-waste-heat-utilization',recoverUse,'steam','eu-production-processing',v=>v*.75,0,.02],
    ['其他转换','eu-captive-power',findUnitRecord('eu-captive-power'),'electricity','eu-clinker-line-1',v=>v*20.9*.30/.0036,0,.01],
    ['回收利用','eu-pressure-recovery',recoverPressure,'compressed-air','eu-utilities',v=>v*10000,0,.01],
    ['空压产气/压缩空气','eu-compressed-air',findUnitRecord('eu-compressed-air'),'compressed-air','eu-utilities',v=>v*5,0,.025],
  ];
  const outputsByUnit = new Map();
  for (const [recordType,unit,input,type,target,convert,exportRatio,lossRatio] of specs) {
    const monthlyOutputAmounts=input.monthlyAmounts.map(v=>round(convert(v)));
    const monthlyExternalAmounts=monthlyOutputAmounts.map(v=>round(v*exportRatio));
    const monthlyLossAmounts=monthlyOutputAmounts.map(v=>round(v*lossRatio));
    const monthlyInternalAmounts=monthlyOutputAmounts.map((v,m)=>round(v-monthlyExternalAmounts[m]-monthlyLossAmounts[m]));
    const conversionOutputId=`conversion-${year}-${unit}`;
    const outputType=byType.get(`v11-output-${type}`)??byType.get(`v11-energy-${type}`);
    const c={conversionOutputId,year,recordType,flowManaged:true,conversionEnergyUnitId:unit,inputMode:input.energyRole==='回收能源'?'recovery':'linked',inputEnergyRecordId:input.energyRecordId,inputEnergyTypeId:input.energyTypeId,inputAmount:input.annualAmount,inputUnit:byType.get(input.energyTypeId).measurementUnit,monthlyInputAmounts:[...input.monthlyAmounts],monthlyInputReported:reported(),outputEnergyTypeId:outputType.energyTypeId,outputEnergyName:outputType.energyTypeName,outputUnit:outputType.measurementUnit,outputAnalysisCategory:outputType.analysisCategory,monthlyOutputAmounts,monthlyExternalAmounts,monthlyLossAmounts,monthlyInternalAmounts,monthlyOutputReported:reported(),monthlyLossReported:reported(),outputAmount:sum(monthlyOutputAmounts),externalAmount:sum(monthlyExternalAmounts),internalAmount:sum(monthlyInternalAmounts),lossAmount:sum(monthlyLossAmounts),outputTargetEnergyUnitId:target,receiver:exportRatio?type==='electricity'?'恒远精密制造有限公司':'宏盛食品有限公司':'',remark:'模拟转换台账；损失为产出介质输配损失，已与转换效率区分。'};
    if (input.energyRole==='回收能源') Object.assign(c,{recoveryEnergyName:tName(input.energyTypeId),recoveryAmount:input.annualAmount,recoveryUnit:c.inputUnit,recoverySourceEnergyUnitId:unit==='eu-waste-heat-power'?'eu-production-processing':unit==='eu-waste-heat-utilization'?'eu-cement-grinding-line':'eu-utilities'});
    data.conversionOutputs.push(c); outputsByUnit.set(unit,c);
    if (exportRatio) data.externalSupplies.push({externalSupplyId:`supply-${year}-${unit}`,year,conversionOutputId,energyTypeId:outputType.energyTypeId,amount:c.externalAmount,unit:c.outputUnit,monthlyAmounts:[...monthlyExternalAmounts],monthlyReported:reported(),receiver:c.receiver,evidenceNames:[],remark:'模拟外供数据；无虚构凭证附件。'});
  }
  for (const device of devices) {
    const id=Number(device.deviceId.split('-').at(-1)); const [metricName,unit,base]=outputSpec[id];
    let monthlyValues=productive(base);
    if ([81,82,83,84].includes(id)) monthlyValues=outputsByUnit.get(device.energyUnitId).monthlyOutputAmounts.map(v=>round(id===82?v/2.75:v));
    if ([62,79].includes(id)) monthlyValues=deviceRecords.get(id).monthlyAmounts.map(v=>round(v*5));
    const metricCode=[62,79].includes(id)?'compressed-air-electricity':id===82?'boiler-standard-coal':[81,83,84].includes(id)?'device-output-energy':'custom-device-work';
    data.deviceOutputs.push({deviceId:device.deviceId,year,metricCode,metricName,value:sum(monthlyValues),annualValue:sum(monthlyValues),unit,entryMode:'monthly',monthlyValues,monthlyReportedMonths:reported(),source:'模拟设备月度产出台账'});
    if ([81,84].includes(id)) makeEnergy(year,device.energyUnitId,device.mainEnergyTypeId.replace('v11-energy-',''),id===81?recoverHeat.monthlyAmounts:recoverPressure.monthlyAmounts,device.deviceId);
  }
  const op=(id,unit,metricCategory,metricCode,metricName,metricUnit,values,productId=null,annual=null)=>data.operations.push({operationMetricId:`operation-${year}-${id}`,year,scopeLevel:unit?byUnit.get(unit).unitLevel==='level1'?'一级用能单元':'二级用能单元':'企业',energyUnitId:unit,productId,metricCategory,metricCode,metricName,metricUnit,entryMode:annual===null?'monthly':'annual',aggregationMethod:annual===null?'月度求和':'年度单值',monthlyValues:values,monthlyReportedMonths:annual===null?reported():[],annualValue:annual??sum(values)});
  op('product-a','eu-clinker-line-1','产量指标','product_output','产品产量','t',productive(850),'product-a');
  op('product-b-a','eu-clinker-line-1','产量指标','product_output','产品产量','t',productive(560),'product-b');
  op('product-b-b','eu-cement-grinding-line','产量指标','product_output','产品产量','t',productive(1100),'product-b');
  op('product-c',null,'产量指标','product_output','产品产量','件',productive(26000),'product-c');
  op('added',null,'经济指标','industrial_added_value','工业增加值','万元',[],null,round(18000*volume[yi]*(.90+yi*.02)));
  op('value',null,'经济指标','industrial_output_value','工业总产值','万元',[],null,round(85000*volume[yi]*(.90+yi*.02)));
  const utility=seasons.map((_,m)=>round([...outputsByUnit.values()].reduce((s,c)=>s+c.monthlyInternalAmounts[m]*(c.outputUnit==='kWh'?.0036:c.outputUnit==='Nm³'?.00117:1),0)));
  op('utility','eu-utilities','运行指标','energy_supply','动力中心供能量','GJ',utility);
  op('area','eu-office','运行指标','building_area','办公建筑面积','m²',[],null,18500);
  op('logistics','eu-public-support','运行指标','logistics_throughput','货物吞吐量','t',productive(13000));
  op('business','eu-public-support','运行指标','business_volume','运营量','项',productive(1800));
  op('processing','eu-raw-material','运行指标','business_volume','运营量','项',productive(2500));
}
const scopeOrder = r => r.scopeType==='enterprise'?0:r.scopeType==='device'?3:r.scopeLevel==='一级用能单元'?1:2;
data.energyRecords.sort((a,b)=>a.year-b.year||scopeOrder(a)-scopeOrder(b)||uName(a.energyUnitId).localeCompare(uName(b.energyUnitId),'zh-CN')||a.energyRole.localeCompare(b.energyRole,'zh-CN')||tName(a.energyTypeId).localeCompare(tName(b.energyTypeId),'zh-CN'));
check('六年八类台账覆盖完整',()=>{for(const year of years)for(const key of Object.keys(data).filter(k=>k!=='metadata'))assert(data[key].some(r=>r.year===year),`${year}/${key}`);});
check('业务主键及年度口径无重复',()=>{for(const [key,rows]of Object.entries(data)){if(!Array.isArray(rows))continue;const keys=rows.map(r=>key==='operations'?`${r.year}/${r.energyUnitId}/${r.metricCode}/${r.productId}`:key==='deviceOutputs'?`${r.year}/${r.deviceId}`:JSON.stringify([r.year,r.energyRecordId??r.energyCostId??r.conversionOutputId??r.externalSupplyId??r.deviceId??r.energyUnitId??r.energyTypeId??r.productId]));assert.equal(new Set(keys).size,keys.length,key);}});
check('月度记录均有12个月且为已填报非负有限值',()=>{for(const rows of Object.values(data))if(Array.isArray(rows))for(const r of rows)for(const field of ['monthlyAmounts','monthlyCosts','monthlyPrices','monthlyInputAmounts','monthlyOutputAmounts','monthlyExternalAmounts','monthlyLossAmounts','monthlyInternalAmounts','monthlyValues'])if(r[field]?.length){assert.equal(r[field].length,12);assert(r[field].every(v=>Number.isFinite(v)&&v>=0));}});
check('全部月度与年度合计一致',()=>{for(const [key,field,total]of [['energyRecords','monthlyAmounts','annualAmount'],['energyCosts','monthlyCosts','annualCost'],['deviceOutputs','monthlyValues','annualValue'],['externalSupplies','monthlyAmounts','amount'],['operations','monthlyValues','annualValue']])for(const r of data[key])if(r[field].length)assert.equal(sum(r[field]),r[total]);for(const r of data.conversionOutputs)for(const [field,total]of [['Input','inputAmount'],['Output','outputAmount'],['External','externalAmount'],['Internal','internalAmount'],['Loss','lossAmount']])assert.equal(sum(r[`monthly${field}Amounts`]),r[total]);});
check('同年度单元设备能源产品引用有效',()=>{for(const year of years){const us=new Set(data.energyUnits.filter(r=>r.year===year).map(r=>r.energyUnitId));const ts=new Set(data.energyTypes.filter(r=>r.year===year).map(r=>r.energyTypeId));const ds=new Set(data.keyDevices.filter(r=>r.year===year).map(r=>r.deviceId));for(const rows of [data.energyRecords,data.energyCosts,data.operations,data.deviceOutputs,data.conversionOutputs,data.externalSupplies])for(const r of rows.filter(r=>r.year===year)){if(r.energyUnitId)assert(us.has(r.energyUnitId));if(r.energyTypeId)assert(ts.has(r.energyTypeId));if(r.deviceId)assert(ds.has(r.deviceId));if(r.scopeType==='device')assert(ds.has(r.scopeId));if(r.productId)assert(products.some(p=>p.productId===r.productId));}}});
check('企业与一级能源消费逐月相等',()=>{for(const r of data.energyRecords.filter(r=>r.scopeType==='enterprise'))for(let m=0;m<12;m++){const total=sum(data.energyRecords.filter(x=>x.year===r.year&&x.energyTypeId===r.energyTypeId&&x.scopeType==='energyUnit'&&x.scopeLevel==='一级用能单元'&&x.energyRole==='能源消费').map(x=>x.monthlyAmounts[m]));assert(Math.abs(total-r.monthlyAmounts[m])<.0011);}});
check('二级汇总及设备子计量不超过所属单元',()=>{for(const r of data.energyRecords.filter(r=>r.scopeType==='energyUnit'&&r.energyRole==='能源消费'))for(let m=0;m<12;m++){const children=data.energyRecords.filter(x=>x.year===r.year&&x.energyTypeId===r.energyTypeId&&x.energyRole==='能源消费'&&x.scopeType==='energyUnit'&&byUnit.get(x.energyUnitId)?.parentEnergyUnitId===r.energyUnitId);assert(sum(children.map(x=>x.monthlyAmounts[m]))<=r.monthlyAmounts[m]+.0011);const meters=data.energyRecords.filter(x=>x.year===r.year&&x.energyTypeId===r.energyTypeId&&x.scopeType==='device'&&x.energyUnitId===r.energyUnitId);assert(sum(meters.map(x=>x.monthlyAmounts[m]))<=r.monthlyAmounts[m]+.0011);}});
check('转换引用同年度投入且未重复占用',()=>{const refs=[];for(const c of data.conversionOutputs){const r=data.energyRecords.find(r=>r.energyRecordId===c.inputEnergyRecordId);assert(r&&r.year===c.year&&r.energyUnitId===c.conversionEnergyUnitId);assert.deepEqual(c.monthlyInputAmounts,r.monthlyAmounts);refs.push(c.inputEnergyRecordId);}assert.equal(new Set(refs).size,refs.length);});
check('转换产出等于内部使用加外供加损失',()=>{for(const c of data.conversionOutputs){for(let m=0;m<12;m++)assert(Math.abs(c.monthlyOutputAmounts[m]-c.monthlyInternalAmounts[m]-c.monthlyExternalAmounts[m]-c.monthlyLossAmounts[m])<.00001);assert(Math.abs(c.outputAmount-c.internalAmount-c.externalAmount-c.lossAmount)<.00001);}});
check('外供与转换逐月逐年一致',()=>{for(const c of data.conversionOutputs){const ss=data.externalSupplies.filter(s=>s.conversionOutputId===c.conversionOutputId);assert.equal(sum(ss.map(s=>s.amount)),c.externalAmount);for(let m=0;m<12;m++)assert.equal(sum(ss.map(s=>s.monthlyAmounts[m])),c.monthlyExternalAmounts[m]);}});
check('产量归属与产品分配比例一致',()=>{for(const year of years){for(const unit of units.filter(u=>u.unitType==='生产单元'))assert.equal(products.flatMap(p=>p.energyAllocations).filter(a=>a.energyUnitId===unit.energyUnitId).reduce((s,a)=>s+a.share,0),100);for(const r of data.operations.filter(r=>r.year===year&&r.productId&&r.energyUnitId))assert(products.find(p=>p.productId===r.productId).linkedEnergyUnitIds.includes(r.energyUnitId));}});
const months=Array.from({length:12},(_,i)=>`${i+1}月`);
const tables=[];
const table=(name,headers,rows,note='',monthStart=null)=>tables.push({name,headers,rows,note,monthStart});
table('填报说明',['事项','内容'],[
 ['数据范围','2021—2026年，每年12个月，全部为模拟数据。2026年11—12月同样是模拟值。'],
 ['录入顺序','每年依次录入：能源品种、用能单元、产品与归属、重点设备、能源消费、能源成本、设备产出、转换回收、外供、运营数据。'],
 ['年度切换','主数据按年度独立维护；若系统支持复制年度，可先复制配置，再录入对应年度数值。'],
 ['外购消费边界','企业、一级、二级台账分别是同一批外购能源的分级计量；不能把跨层级记录相加。'],
 ['设备边界','设备用能是所属单元的子计量，仅用于设备分析；不再叠加进企业或单元合计。'],
 ['内部能源边界','自产电力、蒸汽、压缩空气列入转换回收表；已提供内部使用去向，不再重复录入外购消费。'],
 ['回收能源','能源消费表中角色为“回收能源”的记录是转换投入来源，按系统的回收能源入口录入，不计入外购能源。'],
 ['计量单位','电力kWh、天然气及压缩空气Nm³、蒸汽及余热GJ、固体燃料t、余压tce。1万元=10000元。'],
 ['成本口径','能源成本表为全厂外购能源总成本，单位万元，不是单价。单价表单位为元/实物单位，不含税模拟口径。'],
 ['月度与年度','月度表年度合计为1—12月之和；系统自动汇总时不另行年度补录。年度单值指标的月份保持空白。'],
 ['产量归属','产品A与产品B按一级单元拆分录入；产品C仅企业级录入。不要再补录A、B企业总量。'],
 ['产品分配','生产车间A：产品A60%、产品B40%；生产车间B：产品B100%。'],
 ['锅炉双单位','锅炉转换产出使用GJ；设备蒸汽产出使用t。模拟焓差2.75GJ/t，吨数按月换算后保留三位小数。'],
 ['损失口径','转换效率已体现在投入到产出数量中；损失列仅表示产出介质输配损失，不再重复计算转换损失。'],
 ['供能量折算','动力中心供能量按内部可供汇总：电力0.0036GJ/kWh，压缩空气模拟等效0.00117GJ/Nm³，蒸汽直接用GJ。'],
 ['模拟趋势','产量逐年增长，单位产出能耗逐年改善；月度体现春节低谷、夏季和年末波动，价格逐年及逐月变化。'],
 ['折标配置','RDF按模拟企业实测0.55tce/t、生物质按0.5tce/t配置。折标为0的待配置模板不能直接用于演示计算。'],
 ['凭证附件','接收方为模拟企业；未生成或引用真实凭证。若另一个系统强制附件，请使用你自己的测试文件。'],
 ['不适用记录','没有实际使用的能源品种只维护配置，不编造消费；热水、冷量产出品种保留配置，无本场景转换台账。'],
 ['表格操作','用表头筛选年度、层级、单元或设备；按月从左到右录数。年度合计列为校对参考。'],
 ['业务依据','依据项目数据管理页面、各页面树状结构及字典、运营数据字典；数量与价格是独立构造的模拟值。'],
]);
const yearSummary=years.map(year=>{const rs=data.energyRecords.filter(r=>r.year===year&&r.scopeType==='enterprise');return [year,...['electricity','coal','natural-gas','steam','rdf','biomass'].map(k=>rs.find(r=>r.energyTypeId===`v11-energy-${k}`)?.annualAmount??0),sum(data.energyCosts.filter(r=>r.year===year).map(r=>r.annualCost)),data.energyRecords.filter(r=>r.year===year).length,data.deviceOutputs.filter(r=>r.year===year).length,data.conversionOutputs.filter(r=>r.year===year).length,data.operations.filter(r=>r.year===year).length];});
table('年度总览',['年度','外购电力kWh','原煤t','天然气Nm³','外购蒸汽GJ','RDF t','生物质t','能源成本万元','能源记录数','设备产出数','转换记录数','运营记录数'],yearSummary,'只汇总企业外购消费，不叠加各级计量。数量保留3位小数。');
table('能源品种',['年度','能源分析类别','能源品种','计量单位','折标系数','折标单位','配置说明'],data.energyTypes.map(t=>[t.year,t.analysisCategory,t.energyTypeName,t.measurementUnit,t.standardCoalFactor,t.standardCoalFactorUnit,t.remark]),'优先维护实际使用的能源及转换产出品种。');
table('用能单元',['年度','单元名称','层级','上级单元','单元类型','同级顺序','转换关系'],data.energyUnits.map(u=>[u.year,u.energyUnitName,u.unitLevel==='level1'?'一级用能单元':'二级用能单元',uName(u.parentEnergyUnitId),u.unitType,u.displayOrder,(u.energyRelations??[]).map(r=>`${tName(r.inputEnergyTypeId)} → ${tName(r.outputEnergyTypeId)}`).join('；')]),'同年度先创建一级，再创建二级用能单元。');
table('产品与归属',['年度','产品','产品类别','计量单位','关联单元','分配方式','能源分配比例'],data.products.map(p=>[p.year,p.productName,p.productCategory,p.unit,p.linkedEnergyUnitIds.map(uName).join('、')||'企业级',p.allocationMode==='ratio'?'按比例':'独占',p.energyAllocations.map(a=>`${uName(a.energyUnitId)} ${a.share}%`).join('；')||'不分配单元能耗']), '维护产品归属后，再填运营数据中的产品产量。');
table('重点设备',['年度','设备名称','设备类型','所属单元','主要能源','产出口径','说明'],data.keyDevices.map(d=>[d.year,d.deviceName,d.deviceType,uName(d.energyUnitId),tName(d.mainEnergyTypeId),d.outputBasis,d.remark]));
const monthly=(name,heads,rs,prefix,field,note)=>table(name,[...heads,'年度合计',...months],rs.map(r=>[...prefix(r),sum(r[field]),...r[field]]),note,heads.length+1);
monthly('能源消费',['年度','层级','用能单元','设备','能源角色','能源品种','单位'],data.energyRecords,r=>[r.year,r.scopeType==='device'?'设备':r.scopeLevel,uName(r.energyUnitId),r.scopeType==='device'?devices.find(d=>d.deviceId===r.scopeId).deviceName:'',r.energyRole,tName(r.energyTypeId),byType.get(r.energyTypeId).measurementUnit],'monthlyAmounts','外购消费分层录入；回收来源单列。禁止把企业、单元、设备相加。');
monthly('能源成本',['年度','能源品种','金额单位'],data.energyCosts,r=>[r.year,tName(r.energyTypeId),'万元'],'monthlyCosts','输入每月全厂能源成本。年度合计仅供核对，不录成单价。');
table('成本模拟单价',['年度','能源品种','单价单位',...months],data.energyCosts.map(r=>[r.year,tName(r.energyTypeId),`元/${byType.get(r.energyTypeId).measurementUnit}`,...r.monthlyPrices]),'辅助核对表，无需在仅维护总成本的页面录入。数量×单价÷10000=成本万元，保留3位小数。');
monthly('设备产出',['年度','设备名称','所属单元','产出口径','单位'],data.deviceOutputs,r=>[r.year,devices.find(d=>d.deviceId===r.deviceId).deviceName,uName(devices.find(d=>d.deviceId===r.deviceId).energyUnitId),r.metricName,r.unit],'monthlyValues','每台设备每年一条，12个月完整。锅炉蒸汽t与转换GJ按2.75GJ/t换算。');
const conversionLines=[];
for(const c of data.conversionOutputs)for(const [label,field,unit]of [['投入','monthlyInputAmounts',c.inputUnit],['产出','monthlyOutputAmounts',c.outputUnit],['内部使用','monthlyInternalAmounts',c.outputUnit],['外供','monthlyExternalAmounts',c.outputUnit],['输配损失','monthlyLossAmounts',c.outputUnit]])conversionLines.push({...c,label,values:c[field],unit});
monthly('转换回收',['年度','转换系统','业务类型','填报项','能源品种','单位','内部去向'],conversionLines,r=>[r.year,uName(r.conversionEnergyUnitId),r.recordType,r.label,r.label==='投入'?tName(r.inputEnergyTypeId):r.outputEnergyName,r.unit,uName(r.outputTargetEnergyUnitId)],'values','每个系统五行：先关联同年投入，再录产出及损失，外供在外供台账录入，内部使用为核对值。');
table('转换关联',['年度','转换系统','投入来源层级','投入能源','回收来源单元','来源设备','产出能源','内部去向'],data.conversionOutputs.map(c=>{const r=data.energyRecords.find(r=>r.energyRecordId===c.inputEnergyRecordId);return[c.year,uName(c.conversionEnergyUnitId),`${r.scopeLevel}·${uName(r.energyUnitId)}`,tName(r.energyTypeId),c.recoverySourceEnergyUnitId?uName(c.recoverySourceEnergyUnitId):'',r.sourceDeviceId?devices.find(d=>d.deviceId===r.sourceDeviceId).deviceName:'',c.outputEnergyName,uName(c.outputTargetEnergyUnitId)];}),'按年度、转换系统、能源品种定位投入，不选择设备子计量数据。');
monthly('能源外供',['年度','供能来源','能源品种','单位','接收方'],data.externalSupplies,r=>[r.year,uName(data.conversionOutputs.find(c=>c.conversionOutputId===r.conversionOutputId).conversionEnergyUnitId),tName(r.energyTypeId),r.unit,r.receiver],'monthlyAmounts','选择同年度转换产出作为来源；不要再作为直接外购能源外供重复录入。');
table('运营数据',['年度','层级','归属单元','指标类别','指标名称','关联产品','单位','填报方式','年度值',...months],data.operations.map(r=>[r.year,r.scopeLevel,uName(r.energyUnitId),r.metricCategory,r.metricName,products.find(p=>p.productId===r.productId)?.productName??'',r.metricUnit,r.entryMode==='annual'?'年度单值':'月度求和',r.annualValue,...(r.monthlyValues.length?r.monthlyValues:Array(12).fill(null))]),'经济指标、办公面积只录年度值。产量不跨企业和单元重复录入。',9);
table('数据校验',['校验项','结果'],checks,'校验覆盖六年、全部月度数量、年度合计、关联、上下级计量和转换外供平衡。');

await fs.writeFile(`${out}/模拟数据.json`,JSON.stringify(data,null,2));
await fs.writeFile(`${out}/校验结果.json`,JSON.stringify({checks,counts:Object.fromEntries(Object.entries(data).filter(([,v])=>Array.isArray(v)).map(([k,v])=>[k,v.length]))},null,2));
const wb=Workbook.create();
const letters=n=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
for(const t of tables){
  const s=wb.worksheets.add(t.name);s.showGridLines=false;
  const last=letters(t.headers.length-1),end=t.rows.length+5;
  s.getRange(`A1:${last}${end}`).format.font.name='Arial';
  s.getRange(`A1:${last}${end}`).format.font.size=10;
  s.getRange(`A1:${last}${end}`).format.rowHeight=23;
  s.getRange('A2').values=[[t.name==='填报说明'?'数据管理 2021—2026 年模拟填报数据':t.name]];
  s.getRange('A2').format.font.size=15;s.getRange('A2').format.font.bold=true;
  s.getRange('A3').values=[[t.note]];s.getRange('A3').format.font.color='#64748B';
  s.getRange(`A5:${last}5`).values=[t.headers];
  s.getRange(`A5:${last}5`).format.fill='#223C59';s.getRange(`A5:${last}5`).format.font.color='#FFFFFF';s.getRange(`A5:${last}5`).format.font.bold=true;
  s.getRange(`A5:${last}5`).format.horizontalAlignment='center';s.getRange(`A5:${last}5`).format.rowHeight=30;
  s.getRange(`A6:${last}${end}`).values=t.rows;
  for(let c=0;c<t.headers.length;c++)s.getRange(`${letters(c)}5:${letters(c)}${end}`).format.columnWidth=c===0?10:22;
  if(t.monthStart!==null){
    const start=t.monthStart,annualCol=start-1;
    s.getRange(`${letters(annualCol)}6:${letters(t.headers.length-1)}${end}`).setNumberFormat('#,##0.000');
    for(let c=start;c<t.headers.length;c++)s.getRange(`${letters(c)}5:${letters(c)}${end}`).format.columnWidth=15;
    s.getRange(`${letters(annualCol)}6:${letters(annualCol)}${end}`).formulas=t.rows.map((_,i)=>[`=SUM(${letters(start)}${i+6}:${letters(start+11)}${i+6})`]);
    s.getRange(`${letters(annualCol)}6:${letters(annualCol)}${end}`).format.fill='#EAF0F6';
  }
  if(t.name==='运营数据')for(let i=0;i<t.rows.length;i++)if(t.rows[i][7]==='年度单值')s.getRange(`I${i+6}`).values=[[t.rows[i][8]]];
  if(t.name==='能源品种')s.getRange(`E6:E${end}`).setNumberFormat('0.00000');
  if(t.name==='年度总览')s.getRange('B6:H11').setNumberFormat('#,##0.000');
  if(t.name==='成本模拟单价')s.getRange(`D6:O${end}`).setNumberFormat('0.00000');
  if(t.name==='填报说明'){s.getRange(`B5:B${end}`).format.columnWidth=115;s.getRange(`A5:A${end}`).format.columnWidth=22;s.getRange(`B6:B${end}`).format.wrapText=true;s.getRange(`A6:B${end}`).format.rowHeight=40;}
  if(t.name==='数据校验')s.getRange(`A5:A${end}`).format.columnWidth=62;
  if(t.rows.length>20){s.freezePanes.freezeRows(5);s.freezePanes.freezeColumns(Math.min(t.monthStart??2,4));}
  if(t.name!=='填报说明')s.tables.add(`A5:${last}${end}`,true,`Data${tables.indexOf(t)+1}`);
}
wb.recalculate();
console.log((await wb.inspect({kind:'table',range:'年度总览!A5:L11',include:'values,formulas',tableMaxRows:8,tableMaxCols:12,maxChars:2500})).ndjson);
const errors=await wb.inspect({kind:'match',searchTerm:'#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!',options:{useRegex:true,maxResults:20},maxChars:1500});
console.log('Formula error scan',errors.ndjson);
for(const t of tables){
  const blob=await wb.render({sheetName:t.name,range:`A1:${letters(Math.min(t.headers.length-1,8))}${Math.min(t.rows.length+5,13)}`,scale:1.3,format:'png'});
  await fs.writeFile(`${out}/preview-${t.name}.png`,new Uint8Array(await blob.arrayBuffer()));
}
const xlsx=await SpreadsheetFile.exportXlsx(wb);await xlsx.save(`${out}/数据管理_2021-2026_模拟填报报表.xlsx`);
// 同一套数据的离线阅读版本，适合一边筛选一边手工录入。
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>数据管理 2021—2026 模拟填报报表</title><style>body{font:14px Arial,"Microsoft YaHei",sans-serif;color:#20344b;background:#f4f6f9;margin:0}header{padding:20px 28px;background:#223c59;color:white;position:sticky;top:0;z-index:5}h1{font-size:22px;margin:0 0 12px}select,input{padding:8px;margin-right:12px;border:1px solid #ccd4df;border-radius:5px}nav{display:flex;gap:8px;flex-wrap:wrap;padding:16px 24px}nav button{padding:8px 12px;border:1px solid #cbd5e1;background:white;border-radius:5px;cursor:pointer}nav button.active{background:#223c59;color:white}section{display:none;margin:0 24px 24px;background:white;padding:18px;border-radius:8px}section.active{display:block}.scroll{overflow:auto;max-height:70vh}table{border-collapse:separate;border-spacing:0;white-space:nowrap;font-variant-numeric:tabular-nums}th{background:#e9eef5;position:sticky;top:0;z-index:2}th,td{padding:10px 14px;border-bottom:1px solid #e5eaf0;text-align:right}th:first-child,td:first-child{position:sticky;left:0;background:#edf2f7;text-align:left}tr:nth-child(even) td{background:#f8fafc}td{min-width:75px}#s0 td{white-space:normal;min-width:160px;text-align:left;max-width:900px}p{color:#62748b;line-height:1.7}h2{font-size:19px}small{margin-left:14px}</style><header><h1>数据管理 2021—2026 年模拟填报报表</h1><select id="year"><option value="">全部年度</option>${years.map(y=>`<option>${y}</option>`).join('')}</select><input id="search" placeholder="筛选单元、设备、能源或指标"><small>全部为模拟数据，2026 年含完整未来月份。空白为不适用，0 为已填报零值。</small></header><nav>${tables.map((t,i)=>`<button data-i="${i}" class="${i===0?'active':''}">${esc(t.name)}</button>`).join('')}</nav>${tables.map((t,i)=>`<section id="s${i}" class="${i===0?'active':''}"><h2>${esc(t.name)}</h2><p>${esc(t.note)}</p><div class="scroll"><table><thead><tr>${t.headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(r=>`<tr ${typeof r[0]==='number'&&years.includes(r[0])?`data-year="${r[0]}"`:''}>${r.map(v=>`<td>${esc(typeof v==='number'&&!Number.isInteger(v)?v.toLocaleString('en-US',{maximumFractionDigits:5}):v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`).join('')}<script>document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{document.querySelectorAll('section,nav button').forEach(x=>x.classList.remove('active'));b.classList.add('active');document.getElementById('s'+b.dataset.i).classList.add('active');filter()});function filter(){const y=document.getElementById('year').value,q=document.getElementById('search').value.toLowerCase();document.querySelectorAll('tbody tr').forEach(r=>r.hidden=!!((y&&r.dataset.year&&r.dataset.year!==y)||(q&&!r.textContent.toLowerCase().includes(q))))}document.getElementById('year').onchange=filter;document.getElementById('search').oninput=filter;</script></html>`;
await fs.writeFile(`${out}/数据管理_2021-2026_模拟填报报表.html`,html);
console.log(JSON.stringify({sheets:tables.length,checks:checks.length,records:Object.fromEntries(Object.entries(data).filter(([,v])=>Array.isArray(v)).map(([k,v])=>[k,v.length])),out}));
